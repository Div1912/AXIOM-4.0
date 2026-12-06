import "server-only";
import { randomUUID } from "node:crypto";
import { decodeFunctionResult, encodeFunctionData, parseAbi } from "viem";
import { HEDERA_NETWORKS } from "@/lib/networks";
import { StoreError } from "@/lib/server/db";
import { contractCall, evmAddress, inspectTokenAccess, mirror, type HederaNet } from "@/lib/server/hedera";

// SaucerSwap V1 (Uniswap V2 design) on verified official deployments:
// https://docs.saucerswap.finance/developerx/contract-deployments. Quotes are on-chain router calls via the Mirror Node.

export const SAUCERSWAP = {
  testnet: { factory: "0.0.9959", router: "0.0.19264", whbar: "0.0.15058" },
  mainnet: { factory: "0.0.1062784", router: "0.0.3045981", whbar: "0.0.1456986" },
} as const;
// Verified on testnet: router getAmountsOut equals the constant-product output with a 0.30% fee.
export const FEE_BPS = BigInt(30);
export const QUOTE_TTL_MS = 60_000;
const BPS = BigInt(10_000);

const ABI = parseAbi([
  "function getPair(address,address) view returns (address)",
  "function getReserves() view returns (uint112,uint112,uint32)",
  "function token0() view returns (address)",
  "function getAmountsOut(uint256,address[]) view returns (uint256[])",
  "function getAmountsIn(uint256,address[]) view returns (uint256[])",
  "function swapExactETHForTokens(uint256,address[],address,uint256) payable returns (uint256[])",
  "function swapETHForExactTokens(uint256,address[],address,uint256) payable returns (uint256[])",
]);
type Fn = "getPair" | "getReserves" | "token0" | "getAmountsOut" | "getAmountsIn";
const read = async (net: HederaNet, to: string, functionName: Fn, args: readonly unknown[] = []): Promise<unknown> =>
  decodeFunctionResult({ abi: ABI, functionName, data: await contractCall(net, { to, data: encodeFunctionData({ abi: ABI, functionName, args } as never) }) });

/** Only the configured settlement asset is a supported swap output; assets are identified by ID, never symbol. */
export function supportedOutput(net: HederaNet, tokenId: string) {
  if (tokenId !== HEDERA_NETWORKS[net].usdcAsset.identifier) throw new StoreError("invalid", "Only the configured settlement asset can be acquired.");
  return { tokenId, decimals: HEDERA_NETWORKS[net].usdcAsset.decimals };
}

const inflightLiquidity = new Map<string, Promise<Awaited<ReturnType<typeof fetchLiquidity>>>>();

async function fetchLiquidity(net: HederaNet, tokenOut: string) {
  supportedOutput(net, tokenOut);
  const { factory, whbar } = SAUCERSWAP[net];
  const pair = (await read(net, evmAddress(factory), "getPair", [evmAddress(whbar), evmAddress(tokenOut)])) as string;
  if (/^0x0{40}$/.test(pair)) return { available: false as const, pool: null, reserveIn: "0", reserveOut: "0", feeBps: Number(FEE_BPS) };
  const [[r0, r1], token0] = await Promise.all([read(net, pair, "getReserves"), read(net, pair, "token0")]) as [[bigint, bigint, number], string];
  const whbarFirst = token0.toLowerCase() === evmAddress(whbar);
  const [reserveIn, reserveOut] = whbarFirst ? [r0, r1] : [r1, r0];
  return { available: reserveIn > BigInt(0) && reserveOut > BigInt(0), pool: pair.toLowerCase(), reserveIn: String(reserveIn), reserveOut: String(reserveOut),
    feeBps: Number(FEE_BPS) };
}

/** HBAR to token pool state (WHBAR is the router's HBAR representation). A pool without reserves is not liquidity. */
export async function liquidity(net: HederaNet, tokenOut: string) {
  supportedOutput(net, tokenOut);
  const key = `${net}:${tokenOut}`;
  const existing = inflightLiquidity.get(key);
  if (existing) return existing;
  const promise = fetchLiquidity(net, tokenOut).finally(() => {
    inflightLiquidity.delete(key);
  });
  inflightLiquidity.set(key, promise);
  return promise;
}

export interface SwapQuote {
  id: string;
  network: `hedera-${HederaNet}`;
  protocol: "saucerswap-v1";
  router: string;
  mode: "exact_input" | "exact_output";
  inputAsset: "HBAR";
  outputAsset: string;
  outputDecimals: number;
  amountIn: string;
  maxAmountIn: string;
  expectedOut: string;
  minOut: string;
  route: string[];
  pools: string[];
  protocolFeeBps: number;
  protocolFee: string;
  priceImpactBps: number;
  maxLossBps: number;
  spotValueOut: string;
  slippageBps: number;
  estimatedGas: string;
  gasLimit: string;
  gasPriceTinybars: string;
  estimatedNetworkFee: string;
  maxNetworkFee: string;
  sender: string;
  recipient: string;
  association: { required: boolean; satisfied: boolean; detail: string };
  allowance: { required: false; detail: string };
  simulation: { status: "succeeded" | "failed"; detail: string };
  quotedAt: string;
  expiresAt: string;
  provenance: string;
  verification: "on_chain_quote";
}

const ceilDiv = (a: bigint, b: bigint) => (a + b - BigInt(1)) / b;

/** Executable quote from the router itself, with slippage bounds, price impact, gas estimate and a simulation. */
export async function quoteSwap(net: HederaNet, q: { tokenOut: string; amountIn?: string; amountOut?: string; slippageBps: number; sender: string; recipient: string }) {
  const { decimals } = supportedOutput(net, q.tokenOut);
  if (!Number.isInteger(q.slippageBps) || q.slippageBps < 0 || q.slippageBps > 1000) throw new StoreError("invalid", "Slippage must be 0–1000 bps.");
  if ((q.amountIn === undefined) === (q.amountOut === undefined)) throw new StoreError("invalid", "Provide exactly one of amountIn or amountOut.");
  const exact = BigInt(/^\d+$/.test(q.amountIn ?? q.amountOut ?? "") ? (q.amountIn ?? q.amountOut)! : "0");
  if (exact <= BigInt(0)) throw new StoreError("invalid", "Amounts must be positive integer base units.");
  const { router, whbar } = SAUCERSWAP[net];
  const path = [evmAddress(whbar), evmAddress(q.tokenOut)];
  const slip = BigInt(q.slippageBps);
  const mode = q.amountIn ? "exact_input" : "exact_output";
  const [pool, amounts, access, fees] = await Promise.all([
    liquidity(net, q.tokenOut),
    read(net, evmAddress(router), mode === "exact_input" ? "getAmountsOut" : "getAmountsIn", [exact, path]) as Promise<bigint[]>,
    inspectTokenAccess(net, q.recipient, q.tokenOut),
    mirror<{ fees: { gas: string; transaction_type: string }[] }>(net, "/api/v1/network/fees"),
  ]);
  if (!pool.available) throw new StoreError("conflict", "No SaucerSwap V1 liquidity for this pair.");
  const [amountIn, expectedOut] = [amounts[0], amounts[amounts.length - 1]];
  // Guaranteed on-chain constraints: exact input enforces minOut; exact output caps the payable HBAR (dust is refunded).
  const minOut = mode === "exact_input" ? (expectedOut * (BPS - slip)) / BPS : expectedOut;
  const maxAmountIn = mode === "exact_input" ? amountIn : ceilDiv(amountIn * (BPS + slip), BPS);
  if (minOut <= BigInt(0)) throw new StoreError("conflict", "Insufficient liquidity: the minimum output rounds to zero.");
  const [rIn, rOut] = [BigInt(pool.reserveIn), BigInt(pool.reserveOut)];
  const spotValueOut = (maxAmountIn * rOut) / rIn;
  const noFeeOut = (amountIn * rOut) / (rIn + amountIn);
  const bps = (num: bigint, den: bigint) => (den > BigInt(0) ? Number(((den - num) * BPS) / den) : 10_000);

  if (!access.exists) throw new StoreError("invalid", "Recipient account does not exist.");
  // The recipient's EVM address as the network resolves it: an account with an EVM alias cannot receive the router's
  // token transfer at its long-zero address (verified on testnet), so the Mirror Node address is used.
  const to = (access.evmAddress ?? evmAddress(q.recipient)).toLowerCase();
  const deadline = BigInt(Math.floor(Date.now() / 1000) + 170);
  const args = mode === "exact_input" ? [minOut, path, to, deadline] : [expectedOut, path, to, deadline];
  const data = encodeFunctionData({ abi: ABI, functionName: mode === "exact_input" ? "swapExactETHForTokens" : "swapETHForExactTokens", args } as never);
  const association = { required: !access.associated, satisfied: access.associated || access.autoAssociation,
    detail: access.associated ? "Recipient is associated." : access.autoAssociation ? "Recipient auto-associates on receipt." : "Recipient must associate the output token first." };
  let estimatedGas = BigInt(0);
  let simulation: SwapQuote["simulation"];
  try {
    const call = { to: evmAddress(router), from: evmAddress(q.sender), value: maxAmountIn, data };
    estimatedGas = BigInt(await contractCall(net, { ...call, estimate: true }));
    await contractCall(net, call);
    simulation = { status: "succeeded", detail: "Simulated via Mirror Node eth_call; not a transaction." };
  } catch (err) {
    simulation = { status: "failed", detail: err instanceof StoreError ? err.message : "Simulation unavailable." };
  }
  const gasPrice = BigInt(fees?.fees.find((f) => f.transaction_type === "ContractCall")?.gas ?? "0");
  if (gasPrice <= BigInt(0)) throw new StoreError("unavailable", "Network gas price unavailable.");
  // Hedera charges at least 80% of the gas limit; the cap below is enforced by the network as the maximum fee.
  const gasLimit = estimatedGas > BigInt(0) ? (estimatedGas * BigInt(5)) / BigInt(4) : BigInt(300_000);
  const quotedAt = new Date();
  const quote: SwapQuote = {
    id: randomUUID(), network: `hedera-${net}`, protocol: "saucerswap-v1", router, mode, inputAsset: "HBAR", outputAsset: q.tokenOut,
    outputDecimals: decimals, amountIn: String(amountIn), maxAmountIn: String(maxAmountIn), expectedOut: String(expectedOut), minOut: String(minOut),
    route: [whbar, q.tokenOut], pools: [pool.pool!], protocolFeeBps: Number(FEE_BPS), protocolFee: String(ceilDiv(amountIn * FEE_BPS, BPS)),
    priceImpactBps: bps(noFeeOut, (amountIn * rOut) / rIn), maxLossBps: bps(minOut, spotValueOut), spotValueOut: String(spotValueOut),
    slippageBps: q.slippageBps, estimatedGas: String(estimatedGas), gasLimit: String(gasLimit), gasPriceTinybars: String(gasPrice),
    estimatedNetworkFee: String(gasLimit * gasPrice), maxNetworkFee: String(gasLimit * gasPrice * BigInt(2)),
    sender: q.sender, recipient: q.recipient, association, allowance: { required: false, detail: "HBAR input is sent as the payable amount; no allowance." },
    simulation, quotedAt: quotedAt.toISOString(), expiresAt: new Date(quotedAt.getTime() + QUOTE_TTL_MS).toISOString(),
    provenance: `SaucerSwap V1 router ${router} ${mode === "exact_input" ? "getAmountsOut" : "getAmountsIn"} via Mirror Node, latest block`,
    verification: "on_chain_quote",
  };
  return { quote, calldata: data, deadline: Number(deadline) };
}

/** Re-reads the router just before submission; a quote that no longer meets its bound is never submitted. */
export async function requote(net: HederaNet, quote: SwapQuote) {
  const path = quote.route.map(evmAddress);
  if (quote.mode === "exact_input") {
    const out = (await read(net, evmAddress(quote.router), "getAmountsOut", [BigInt(quote.amountIn), path])) as bigint[];
    return { ok: out[out.length - 1] >= BigInt(quote.minOut), current: String(out[out.length - 1]) };
  }
  const need = (await read(net, evmAddress(quote.router), "getAmountsIn", [BigInt(quote.expectedOut), path])) as bigint[];
  return { ok: need[0] <= BigInt(quote.maxAmountIn), current: String(need[0]) };
}
