import "server-only";
import { createHash } from "node:crypto";
import { AccountId, type Client, ContractExecuteTransaction, ContractId, Hbar, PrecheckStatusError, PublicKey, ReceiptStatusError, Transaction, TransactionId } from "@hiero-ledger/sdk";
import { HEDERA_NETWORKS } from "@/lib/networks";
import { readServerConfig } from "@/lib/server/config";
import { objectiveRevision } from "@/lib/server/agent";
import { ALL_MEMBERS, APPROVERS, StoreError, WRITERS, requireRole, requireUuid, toRecord, transaction, type Database, type Tx } from "@/lib/server/db";
import {
  AGENT_TOOLS, agentSigner, evmAddress, hashscan, hederaNet, mirror, mirrorTransactionId, newTransactionId, queryClient,
  type Capability, type HederaNet,
} from "@/lib/server/hedera";
import { anchorAuditRecord, verifyAnchorAgainstMirror } from "@/lib/server/hcs";
import { SAUCERSWAP, liquidity, quoteSwap, requote, type SwapQuote } from "@/lib/server/saucerswap";
import { appendAuditInTx, canonicalJson, mirrorAccountKey, reserveInTx } from "@/lib/server/store";
import { refreshWorkspaceBalances } from "@/lib/server/treasury";
import { rescaleDecimalsFloor, resolveAssetIdentity } from "@/lib/server/world-model-math";
import type { FinancialPolicyRecord, NetworkId, ObjectiveRecord, WalletRecord } from "@/types/finance";

// Authorized SaucerSwap execution. Preparation, authorization, signing and settlement verification are separate
// steps; nothing is submitted unless a deterministic policy check passes against current records.

type Row = Record<string, unknown>;
type Mode = "agent" | "wallet";
const ZERO = BigInt(0);
const LIVE = ["created", "investigating", "planning", "verifying", "awaiting_authorization", "executing", "recovering"];
/** Bounded test funds: the dedicated agent account never sends more than 5 HBAR per swap. */
export const AGENT_MAX_TINYBARS = BigInt(500_000_000);
const AUTHORIZATION_TTL_MS = 110_000;
const RECEIPT_TIMEOUT_MS = 25_000;
const UNSEEN_AFTER_MS = 4 * 60_000;
/** Wall clock for the consensus-window check (replaceable in tests without touching the global clock). */
export const clock = { now: () => Date.now() };

export interface Check { check: string; passed: boolean; detail: string }
export interface SwapIntent {
  v: 1; workspaceId: string; objectiveId: string; objectiveRevision: string; strategyId: string; walletId: string; network: NetworkId; mode: Mode;
  router: string; method: string; calldata: string; payableTinybars: string; gasLimit: string; maxTransactionFee: string; transactionId: string;
  sender: string; recipient: string; inputAsset: "HBAR"; outputAsset: string; amountIn: string; minOut: string; expectedOut: string; deadline: number;
  policyId: string; policyVersion: number; maxAmountUsdc: string;
}

const intentHash = (i: SwapIntent) => createHash("sha256").update(canonicalJson(i)).digest("hex");
const settlementAsset = (net: HederaNet) => HEDERA_NETWORKS[net].usdcAsset.identifier;
const min = (...v: bigint[]) => v.reduce((a, b) => (b < a ? b : a));
const value = (q: SwapQuote, tinybars: bigint) => (tinybars * BigInt(q.spotValueOut)) / BigInt(q.maxAmountIn);

/** Capabilities and current SaucerSwap liquidity for the workspace's own Hedera network. */
export async function workspaceHedera(db: Database, userId: string, workspaceId: string) {
  const { settlement_network: network } = await transaction(db, userId, (tx) => requireRole(tx, userId, workspaceId, ALL_MEMBERS));
  const net = hederaNet(network);
  const [capabilities, pool] = await Promise.all([hederaCapabilities(network), liquidity(net, settlementAsset(net)).catch(() => null)]);
  return { network, capabilities, liquidity: pool && { ...pool, protocol: "saucerswap-v1", router: SAUCERSWAP[net].router, route: ["HBAR", settlementAsset(net)] } };
}

/** Hedera and SaucerSwap capabilities with live status; metadata alone never makes a capability available. */
export async function hederaCapabilities(network: NetworkId): Promise<Capability[]> {
  const net = hederaNet(network);
  const [nodes, pool] = await Promise.allSettled([mirror(net, "/api/v1/network/nodes?limit=1"), liquidity(net, settlementAsset(net))]);
  const mirrorUp = nodes.status === "fulfilled";
  const poolUp = pool.status === "fulfilled" && pool.value.available;
  const signer = net === "testnet" ? agentSigner() : null;
  const read = mirrorUp ? "available" : "unavailable";
  const networks: NetworkId[] = ["hedera-testnet", "hedera-mainnet"];
  const assets = ["HBAR", settlementAsset(net)];
  const base = { networks, assets, credentials: [], signing: "none" as const, mutation: false };
  return [
    { ...base, id: "hedera.account.inspect", inputs: ["accountId"], verification: `Agent Kit ${AGENT_TOOLS[0]} / Mirror Node`, limitations: "Read only.", status: read, detail: "Account, key and EVM alias." },
    { ...base, id: "hedera.treasury.balances", inputs: ["accountId"], verification: "Mirror Node integer balances (authoritative); Agent Kit balance tools", limitations: "Point-in-time observation.", status: read, detail: "HBAR and HTS balances." },
    { ...base, id: "hedera.token.metadata", inputs: ["tokenId"], verification: "Agent Kit get_token_info_query_tool", limitations: "Read only.", status: read, detail: "Decimals, treasury, keys." },
    { ...base, id: "hedera.token.associations_allowances", inputs: ["accountId", "tokenId", "spender"], verification: "Mirror Node token relationships and allowances", limitations: "Association and allowance changes are not exposed.", status: read, detail: "Receive readiness and spender limits." },
    { ...base, id: "saucerswap.v1.liquidity", inputs: ["outputAsset"], verification: "V1 factory getPair and pair getReserves via Mirror Node eth_call", limitations: "HBAR to settlement asset only; V2 pools are not used.", status: poolUp ? "available" : mirrorUp ? "unavailable" : "unverified", detail: poolUp ? "WHBAR pool has reserves." : "No reserves observed." },
    { ...base, id: "saucerswap.v1.quote", inputs: ["amountIn | amountOut", "slippageBps"], verification: "Router getAmountsOut / getAmountsIn plus simulation", limitations: "Quotes expire after 60 s; amounts can move before execution.", status: poolUp ? "available" : "unavailable", detail: "Exact input and exact output." },
    { ...base, id: "saucerswap.v1.swap_hbar_for_settlement_asset", inputs: ["authorizationId"], credentials: ["HEDERA_OPERATOR_ID", "HEDERA_OPERATOR_KEY"], signing: "wallet_or_testnet_agent", mutation: true,
      verification: "Consensus receipt, then Mirror Node transaction record and contract result", limitations: "Requires AXIOM authorization of the exact intent; mainnet execution is disabled in this phase.",
      status: net === "mainnet" ? "unsupported" : !poolUp ? "unavailable" : signer ? "configured" : "unverified",
      detail: net === "mainnet" ? "Mainnet execution disabled." : signer ? `Dedicated testnet agent ${signer.accountId}.` : "Wallet signing only; not live-verified." },
    { ...base, id: "hedera.transaction.verify", inputs: ["transactionId"], verification: "Mirror Node transactions and contracts/results; Agent Kit get_transaction_record_query_tool", limitations: "Mirror Node indexing lags consensus by seconds.", status: read, detail: "Independent settlement evidence." },
  ];
}

interface Context { environment: string; objective: ObjectiveRecord; wallet: WalletRecord; policy: FinancialPolicyRecord; available: bigint | null; dailyUsed: bigint }

async function loadContext(tx: Tx, userId: string, workspaceId: string, objectiveId: string, walletId: string, roles = WRITERS): Promise<Context> {
  const { environment } = await requireRole(tx, userId, workspaceId, roles);
  const objective = (await tx.query<Row>("select * from objectives where workspace_id = $1 and id = $2", [workspaceId, requireUuid(objectiveId, "objective")])).rows[0];
  const wallet = (await tx.query<Row>("select * from wallets where workspace_id = $1 and id = $2 and disabled_at is null", [workspaceId, requireUuid(walletId, "wallet")])).rows[0];
  const policy = (await tx.query<Row>("select * from financial_policies where workspace_id = $1 order by version desc limit 1", [workspaceId])).rows[0];
  if (!objective || !wallet || !policy) throw new StoreError("not_found", "Objective, wallet or policy not found in this workspace.");
  // Unreserved HBAR: the latest fresh observation minus capital already held against it.
  const { rows } = await tx.query<{ available: string | null }>(
    `with snap as (select amount, observed_at from asset_snapshots where wallet_id = $1 and asset_id = 'HBAR' and observed_at > now() - interval '5 minutes'
       order by observed_at desc limit 1)
     select snap.amount - coalesce((select sum(a.amount) from capital_allocations a where a.wallet_id = $1 and a.asset_id = 'HBAR'
       and (a.state in ('reserved', 'committed', 'in_flight') or (a.state = 'finalized' and a.updated_at >= snap.observed_at))), 0) as available from snap`, [walletId]);
  const daily = await tx.query<{ used: string }>(
    `select (
       coalesce((
         select sum(max_amount_usdc) from authorizations
         where workspace_id = $1 and revoked_at is null and created_at > now() - interval '24 hours'
       ), 0)
       + coalesce((
         select sum(xp.amount) from x402_payments xp
         where xp.workspace_id = $1
           and xp.status in ('settling', 'settled', 'uncertain')
           and xp.amount is not null
           and (xp.updated_at > now() - interval '24 hours' or xp.created_at > now() - interval '24 hours')
           and (
             xp.authorization_id is null
             or not exists (
               select 1 from authorizations a
               where a.id = xp.authorization_id and a.workspace_id = $1 and a.revoked_at is null and a.created_at > now() - interval '24 hours'
             )
           )
       ), 0)
     )::text as used`,
    [workspaceId]
  );
  let dailyUsed = BigInt(daily.rows[0].used);
  const { rows: xchainRows } = await tx.query<{
    source_network: string;
    destination_network: string;
    source_token: string;
    destination_token: string;
    amount_in: string;
    min_amount_out: string;
    quote_payload: unknown;
  }>(
    `select t.source_network, t.destination_network, t.source_token, t.destination_token,
            t.amount_in::text as amount_in, t.min_amount_out::text as min_amount_out, t.quote_payload
     from cross_chain_transfers t
     where t.workspace_id = $1
       and t.status not in ('failed', 'cancelled')
       and (t.updated_at > now() - interval '24 hours' or t.created_at > now() - interval '24 hours')
       and not exists (
         select 1 from executions x join authorizations a on a.id = x.authorization_id
         where x.id = t.execution_id and a.workspace_id = $1 and a.revoked_at is null and a.created_at > now() - interval '24 hours'
       )
       and not exists (
         select 1 from execution_plan_operations o join authorizations a on a.id = o.authorization_id
         where (o.id = t.operation_id or o.cross_chain_transfer_id = t.id)
           and o.workspace_id = $1 and a.workspace_id = $1 and a.revoked_at is null and a.created_at > now() - interval '24 hours'
       )
       and not exists (
         select 1 from execution_plan_operations o join authorizations a on a.plan_id = o.plan_id
         where (o.id = t.operation_id or o.cross_chain_transfer_id = t.id)
           and o.workspace_id = $1 and a.workspace_id = $1 and a.revoked_at is null and a.created_at > now() - interval '24 hours'
       )`,
    [workspaceId]
  );
  for (const row of xchainRows) {
    const qp = row.quote_payload && typeof row.quote_payload === "object" && !Array.isArray(row.quote_payload)
      ? (row.quote_payload as Row)
      : null;
    const rawUsdc = qp?.amountUsdc ?? qp?.usdcValue;
    if (typeof rawUsdc === "string" || typeof rawUsdc === "number") {
      const s = String(rawUsdc).trim();
      if (/^\d+$/.test(s)) {
        dailyUsed += BigInt(s);
        continue;
      }
    }
    let resolved = false;
    for (const [net, tok, amt] of [
      [row.source_network, row.source_token, row.amount_in],
      [row.destination_network, row.destination_token, row.min_amount_out],
    ] as const) {
      try {
        const asset = resolveAssetIdentity(net as NetworkId, tok);
        if (["USDC", "USDT", "USDT0"].includes(asset.symbol.toUpperCase())) {
          dailyUsed += BigInt(rescaleDecimalsFloor(amt, asset.decimals, 6));
          resolved = true;
          break;
        }
      } catch {
        // Ignore unknown asset identity and check next fallback.
      }
    }
    if (!resolved && ["USDC", "USDT", "USDT0"].includes(row.source_token.trim().toUpperCase())) {
      dailyUsed += BigInt(rescaleDecimalsFloor(row.amount_in, 6, 6));
    }
  }
  return { environment, objective: toRecord(objective), wallet: toRecord(wallet), policy: toRecord(policy), available: rows[0]?.available ? BigInt(rows[0].available) : null,
    dailyUsed };
}

/** Deterministic policy verification; an LLM recommendation can never change its outcome. */
export function verifySwap(c: Context, q: SwapQuote, mode?: Mode): Check[] {
  const net = hederaNet(c.objective.network);
  const p = c.policy;
  const o = c.objective;
  const constraints = o.constraints as { allowedFundingSources?: string[]; allowedFundingAssets?: string[] };
  const maxSlip = Math.min(p.maxSlippageBps ?? 10_000, o.maxSlippageBps);
  const spend = BigInt(q.maxAmountIn) + BigInt(q.maxNetworkFee);
  const usdc = BigInt(q.spotValueOut);
  const fee = value(q, BigInt(q.maxNetworkFee));
  const signer = mode === "agent" ? agentSigner() : null;
  const checks: [string, boolean, string][] = [
    ["network", c.environment !== "demo" && q.network === o.network && c.wallet.network === o.network, "Workspace, wallet, objective and quote share one Hedera network."],
    ["mainnet_disabled", net === "testnet", "Mainnet execution is disabled in this phase."],
    ["operations", p.allowedOperations.includes("quote-discovery") && p.allowedOperations.includes("local-swap"), "Policy permits quote discovery and local swaps."],
    ["approved_network", p.allowedNetworks.includes("hedera"), "Policy approves Hedera."],
    ["emergency_pause", !p.permissions.executionPaused, "Execution is not paused."],
    ["funding_constraints", Boolean(constraints.allowedFundingSources?.includes("hedera_local") && constraints.allowedFundingAssets?.includes("HBAR")), "Objective allows Hedera-local HBAR funding."],
    ["assets", q.inputAsset === "HBAR" && q.outputAsset === settlementAsset(net) && o.assetId === q.outputAsset, "HBAR into the configured settlement asset."],
    ["router", q.router === SAUCERSWAP[net].router && q.route[0] === SAUCERSWAP[net].whbar, "Approved SaucerSwap V1 router and WHBAR route."],
    ["wallet", ["settlement", "funding"].includes(c.wallet.role) && Boolean(c.wallet.ownershipVerifiedAt) && c.wallet.address === q.sender, "Sender is a verified workspace wallet."],
    ["recipient", q.recipient === o.destinationAccountId && q.association.satisfied, "Output goes to the objective destination, which can receive it."],
    ["slippage", q.slippageBps <= maxSlip && q.priceImpactBps <= maxSlip, `Slippage and price impact within ${maxSlip} bps.`],
    ["max_loss", q.maxLossBps <= maxSlip + q.protocolFeeBps, `Worst-case loss vs. spot within ${maxSlip + q.protocolFeeBps} bps.`],
    ["quote_valid", Date.parse(q.expiresAt) > Date.now() && q.simulation.status === "succeeded", "Quote is unexpired and its simulation succeeded."],
    ["balance", c.available !== null && c.available >= spend, c.available === null ? "No balance observation within 5 minutes." : "Unreserved HBAR covers input and maximum fee."],
    ["per_operation", usdc <= BigInt(p.maxPerOperationUsdc), "Within the per-operation limit."],
    ["daily", c.dailyUsed + usdc <= BigInt(p.maxDailySpendUsdc), "Within the 24-hour spending limit."],
    ["capital", usdc <= BigInt(o.maxCapitalExpenditureUsdc), "Within the objective's capital limit."],
    ["network_fee", fee <= min(BigInt(o.maxExecutionCostUsdc), BigInt(p.maxExecutionCostUsdc ?? o.maxExecutionCostUsdc)), "Maximum network fee within the execution cost limit."],
    ["deadline", LIVE.includes(o.status) && Date.parse(o.deadline) > Date.now(), "Objective is open and before its deadline."],
  ];
  if (mode === "agent") {
    checks.push(["agent_signer", Boolean(signer) && signer!.accountId === c.wallet.address && BigInt(q.maxAmountIn) <= AGENT_MAX_TINYBARS,
      "Dedicated testnet agent signs only for its own account, within 5 HBAR."]);
  }
  return checks.map(([check, passed, detail]) => ({ check, passed, detail }));
}
const failed = (checks: Check[]) => checks.filter((c) => !c.passed).map((c) => c.check);

/** Retrieves an executable quote for an objective and persists it as an unexecuted strategy (an estimate). */
export async function quoteObjectiveSwap(db: Database, userId: string, workspaceId: string,
  input: { objectiveId: string; walletId: string; amountIn?: string; amountOut?: string; slippageBps: number }) {
  await refreshWorkspaceBalances(db, userId, workspaceId);
  const ctx = await transaction(db, userId, (tx) => loadContext(tx, userId, workspaceId, input.objectiveId, input.walletId));
  const net = hederaNet(ctx.objective.network);
  const { quote, calldata, deadline } = await quoteSwap(net, { tokenOut: ctx.objective.assetId, amountIn: input.amountIn, amountOut: input.amountOut,
    slippageBps: input.slippageBps, sender: ctx.wallet.address, recipient: ctx.objective.destinationAccountId });
  const checks = verifySwap(ctx, quote);
  const passed = failed(checks).length === 0;
  return transaction(db, userId, async (tx) => {
    await requireRole(tx, userId, workspaceId, WRITERS);
    const op = { kind: "local-swap", network: ctx.objective.network, assetId: "HBAR", amount: quote.maxAmountIn, walletId: ctx.wallet.id, quote, calldata, deadline,
      objectiveRevision: objectiveRevision(ctx.objective) };
    const { rows } = await tx.query<{ id: string }>(
      `insert into strategies (workspace_id, objective_id, category, allocations, operations, estimated_settlement, estimated_cost_usdc,
         estimated_delivery_seconds, verification, verified_at) values ($1, $2, 'hedera_local', $3, $4, $5, $6, 5, $7, now()) returning id`,
      [workspaceId, ctx.objective.id, JSON.stringify([{ network: ctx.objective.network, assetId: "HBAR", amount: quote.maxAmountIn, walletId: ctx.wallet.id }]),
        JSON.stringify([op]), quote.minOut, String(value(quote, BigInt(quote.maxNetworkFee))), passed ? "passed" : "failed"]);
    await event(tx, workspaceId, ctx.objective.id, "construct", "swap_quoted", "strategy", rows[0].id,
      { message: passed ? "Executable quote ready for authorization." : "Quote failed policy checks.", failed: failed(checks) });
    return { strategyId: rows[0].id, quote, checks, eligible: passed };
  });
}

const event = (tx: Tx, workspaceId: string, objectiveId: string | null, stage: string, type: string, entityType: string, entityId: string, detail: Row) =>
  tx.query("insert into agent_events (workspace_id, objective_id, stage, event_type, entity_type, entity_id, detail) values ($1, $2, $3, $4, $5, $6, $7)",
    [workspaceId, objectiveId, stage, type, entityType, entityId, JSON.stringify(detail)]);

async function loadStrategy(tx: Tx, workspaceId: string, strategyId: string, lock = false) {
  const row = (await tx.query<Row>(`select * from strategies where workspace_id = $1 and id = $2 and category = 'hedera_local' ${lock ? "for update" : ""}`,
    [workspaceId, requireUuid(strategyId, "strategy")])).rows[0];
  const op = (row?.operations as Row[] | undefined)?.[0] as { quote: SwapQuote; calldata: string; deadline: number; walletId: string; objectiveRevision: string } | undefined;
  if (!row || !op?.quote) throw new StoreError("not_found", "Swap quote not found.");
  return { objectiveId: row.objective_id as string, verification: row.verification as string, ...op };
}

function buildTransaction(i: SwapIntent) {
  return new ContractExecuteTransaction()
    .setTransactionId(TransactionId.fromString(i.transactionId))
    .setContractId(ContractId.fromString(i.router))
    .setGas(Number(i.gasLimit))
    .setPayableAmount(Hbar.fromTinybars(i.payableTinybars))
    .setFunctionParameters(Buffer.from(i.calldata.slice(2), "hex"))
    .setMaxTransactionFee(Hbar.fromTinybars(i.maxTransactionFee));
}

/**
 * Approvers authorize the exact intent. In one transaction this records the authorization (bound by intent hash),
 * the execution and its operation with a pre-generated transaction ID, and reserves the HBAR it can spend.
 */
export async function authorizeSwap(db: Database, userId: string, workspaceId: string, strategyId: string, mode: Mode) {
  if (mode !== "agent" && mode !== "wallet") throw new StoreError("invalid", "Execution mode must be agent or wallet.");
  await refreshWorkspaceBalances(db, userId, workspaceId);
  const result = await transaction(db, userId, async (tx) => {
    await requireRole(tx, userId, workspaceId, APPROVERS);
    await tx.query("select id from workspaces where id = $1 for update", [workspaceId]);
    await releaseExpired(tx, workspaceId);
    const s = await loadStrategy(tx, workspaceId, strategyId, true);
    const ctx = await loadContext(tx, userId, workspaceId, s.objectiveId, s.walletId, APPROVERS);
    // One live or settled execution per quote: repeated requests can never authorize a second swap.
    const prior = await tx.query("select 1 from executions where strategy_id = $1 and status in ('pending', 'executing', 'recovering', 'settled')", [strategyId]);
    if (prior.rows[0]) throw new StoreError("conflict", "This quote already has an active or settled execution.");
    const q = s.quote;
    const checks = verifySwap(ctx, q, mode);
    if (objectiveRevision(ctx.objective) !== s.objectiveRevision) checks.push({ check: "objective_revision", passed: false, detail: "Objective changed after the quote." });
    if (failed(checks).length || s.verification !== "passed") throw new StoreError("conflict", `Policy verification failed: ${failed(checks).join(", ") || "quote"}.`);
    const transactionId = newTransactionId(ctx.wallet.address);
    const intent: SwapIntent = {
      v: 1, workspaceId, objectiveId: ctx.objective.id, objectiveRevision: s.objectiveRevision, strategyId, walletId: ctx.wallet.id, network: ctx.objective.network, mode,
      router: q.router, method: q.mode === "exact_input" ? "swapExactETHForTokens" : "swapETHForExactTokens", calldata: s.calldata, payableTinybars: q.maxAmountIn,
      gasLimit: q.gasLimit, maxTransactionFee: q.maxNetworkFee, transactionId, sender: ctx.wallet.address, recipient: q.recipient, inputAsset: "HBAR",
      outputAsset: q.outputAsset, amountIn: q.amountIn, minOut: q.minOut, expectedOut: q.expectedOut, deadline: s.deadline, policyId: ctx.policy.id,
      policyVersion: ctx.policy.version, maxAmountUsdc: q.spotValueOut,
    };
    const hash = intentHash(intent);
    const expiresAt = new Date(Math.min(Date.now() + AUTHORIZATION_TTL_MS, s.deadline * 1000));
    const auth = (await tx.query<{ id: string }>(
      `insert into authorizations (workspace_id, policy_id, objective_id, strategy_id, approved_operations, max_amount_usdc, authorized_by, reference, expires_at)
       values ($1, $2, $3, $4, '{local-swap}', $5, $6, $7, $8) returning id`,
      [workspaceId, ctx.policy.id, ctx.objective.id, strategyId, q.spotValueOut, userId, `intent:${hash}`, expiresAt])).rows[0];
    const execution = (await tx.query<{ id: string }>(
      `insert into executions (workspace_id, objective_id, strategy_id, authorization_id, idempotency_key) values ($1, $2, $3, $4, $5) returning id`,
      [workspaceId, ctx.objective.id, strategyId, auth.id, `swap:${auth.id}`])).rows[0];
    const allocation = await reserveInTx(tx, workspaceId, { walletId: ctx.wallet.id, assetId: "HBAR",
      amount: String(BigInt(q.maxAmountIn) + BigInt(q.maxNetworkFee)), objectiveId: ctx.objective.id });
    await tx.query("update capital_allocations set state = 'committed', execution_id = $2, updated_at = now() where id = $1", [allocation.id, execution.id]);
    await tx.query(
      `insert into execution_operations (workspace_id, execution_id, wallet_id, network, sequence, kind, asset_id, amount, idempotency_key, transaction_id)
       values ($1, $2, $3, $4, 0, 'local-swap', 'HBAR', $5, $6, $7)`,
      [workspaceId, execution.id, ctx.wallet.id, ctx.objective.network, q.maxAmountIn, `swap:${auth.id}:0`, transactionId]);
    await appendAuditInTx(tx, workspaceId, { recordType: "financial_authorization", objectiveId: ctx.objective.id,
      payload: { authorizationId: auth.id, executionId: execution.id, intent, intentHash: hash, checks } });
    await event(tx, workspaceId, ctx.objective.id, "execute", "swap_authorized", "authorization", auth.id, { message: "Swap authorized.", mode, transactionId });
    return { authorizationId: auth.id, executionId: execution.id, intentHash: hash, expiresAt: expiresAt.toISOString(), intent };
  });
  // Wallet mode: the exact unsigned bytes the connected wallet must sign; AXIOM later checks the signed copy against the intent.
  // One node only: wallet signers sign a single node's body, so every body in the list must be that body.
  const unsignedTransaction = mode === "wallet" ? walletBytes(result.intent) : null;
  return { ...result, unsignedTransaction };
}

function walletBytes(intent: SwapIntent) {
  const client = queryClient(hederaNet(intent.network));
  const node = Object.values(client.network)[0];
  return Buffer.from(buildTransaction(intent).setNodeAccountIds([node instanceof AccountId ? node : AccountId.fromString(String(node))]).freezeWith(client).toBytes())
    .toString("base64");
}

/** Pending authorizations that expired unsubmitted are cancelled and their capital released. */
async function releaseExpired(tx: Tx, workspaceId: string) {
  const { rows } = await tx.query<{ id: string }>(
    `update executions x set status = 'cancelled', finished_at = now(), updated_at = now() from authorizations a
     where x.workspace_id = $1 and x.status = 'pending' and a.id = x.authorization_id and (a.expires_at <= now() or a.revoked_at is not null) returning x.id`, [workspaceId]);
  if (rows.length) {
    await tx.query("update capital_allocations set state = 'released', updated_at = now() where execution_id = any($1) and state in ('reserved', 'committed')", [rows.map((r) => r.id)]);
  }
}

async function loadExecution(tx: Tx, workspaceId: string, by: { authorizationId?: string; executionId?: string }, lock = false) {
  const x = (await tx.query<Row>(
    `select x.*, a.expires_at, a.revoked_at, a.reference, a.policy_id, a.authorized_by, o.id as operation_id, o.status as operation_status, o.transaction_id, o.submitted_at,
       o.fee_amount, o.confirmed_at
     from executions x join authorizations a on a.id = x.authorization_id join execution_operations o on o.execution_id = x.id and o.sequence = 0
     where x.workspace_id = $1 and ${by.authorizationId ? "x.authorization_id" : "x.id"} = $2 ${lock ? "for update of x" : ""}`,
    [workspaceId, requireUuid((by.authorizationId ?? by.executionId)!, by.authorizationId ? "authorization" : "execution")])).rows[0];
  if (!x) throw new StoreError("not_found", "Execution not found.");
  const audit = (await tx.query<{ payload: { intent: SwapIntent } }>(
    "select payload from audit_records where workspace_id = $1 and record_type = 'financial_authorization' and payload->>'authorizationId' = $2",
    [workspaceId, x.authorization_id])).rows[0];
  const intent = audit?.payload.intent;
  // The authorization reference is the hash of the intent; any change to the stored intent breaks the binding.
  if (!intent || `intent:${intentHash(intent)}` !== x.reference) throw new StoreError("conflict", "Authorization does not match the prepared intent.");
  return { x, intent };
}

/** Checks that wallet-signed bytes are the authorized transaction and carry a valid payer signature. */
export async function verifySignedTransaction(intent: SwapIntent, signedBase64: string) {
  let tx: Transaction;
  try {
    tx = Transaction.fromBytes(Buffer.from(signedBase64, "base64"));
  } catch {
    throw new StoreError("invalid", "Signed transaction could not be decoded.");
  }
  const c = tx as ContractExecuteTransaction;
  const same = tx instanceof ContractExecuteTransaction && c.transactionId?.toString() === intent.transactionId && c.contractId?.toString() === intent.router &&
    String(c.gas) === intent.gasLimit && c.payableAmount?.toTinybars().toString() === intent.payableTinybars &&
    Buffer.from(c.functionParameters ?? []).toString("hex") === intent.calldata.slice(2) &&
    (c.maxTransactionFee?.toTinybars().toString() ?? "") === intent.maxTransactionFee;
  if (!same) throw new StoreError("conflict", "Signed transaction does not match the authorized intent.");
  const key = await mirrorAccountKey(intent.network, intent.sender);
  if (!key || !["ED25519", "ECDSA_SECP256K1"].includes(key._type)) throw new StoreError("invalid", "Sender key cannot be verified.");
  const publicKey = key._type === "ED25519" ? PublicKey.fromStringED25519(key.key) : PublicKey.fromStringECDSA(key.key);
  if (!publicKey.verifyTransaction(tx)) throw new StoreError("invalid", "Transaction is not signed by the sender account key.");
  return tx;
}

/**
 * Submits an authorized swap exactly once. The conditional pending→executing update makes concurrent or repeated
 * calls (API retries, agent tasks, the scheduler) observe the existing execution instead of submitting again.
 */
export async function executeSwap(db: Database, userId: string, workspaceId: string, executionId: string, signedTransaction?: string) {
  const claim = await transaction(db, userId, async (tx) => {
    await requireRole(tx, userId, workspaceId, WRITERS);
    const { x, intent } = await loadExecution(tx, workspaceId, { executionId }, true);
    if (x.status !== "pending") return { intent, executionId: x.id as string, already: true as const };
    const writerApproverCount = (
      await tx.query<{ cnt: number }>(
        `select count(distinct user_id)::int as cnt
         from workspace_members
         where workspace_id = $1 and role in ('owner', 'approver', 'operator')`,
        [workspaceId]
      )
    ).rows[0]?.cnt ?? 0;
    if (writerApproverCount > 1 && String(x.authorized_by) === userId) {
      throw new StoreError(
        "forbidden",
        "Separation of duties: authorizer cannot execute their own swap authorization in a multi-member workspace."
      );
    }
    const stop = async (reason: string) => {
      await cancelBeforeSubmission(tx, workspaceId, x.id as string, intent, reason);
      return { intent, executionId: x.id as string, already: true as const };
    };
    if (x.revoked_at) return stop("Authorization was revoked.");
    if ((x.expires_at as Date) <= new Date()) return stop("Authorization expired before submission.");
    const policy = (await tx.query<Row>("select id, permissions from financial_policies where workspace_id = $1 order by version desc limit 1", [workspaceId])).rows[0];
    if (policy.id !== intent.policyId) return stop("Financial policy changed after authorization.");
    if ((policy.permissions as Row).executionPaused) return stop("Emergency pause is active.");
    const objective = toRecord<ObjectiveRecord>((await tx.query<Row>("select * from objectives where id = $1", [intent.objectiveId])).rows[0]);
    if (objectiveRevision(objective) !== intent.objectiveRevision || !LIVE.includes(objective.status)) return stop("Objective changed or closed after authorization.");
    if (intent.mode === "agent" && (!agentSigner() || agentSigner()!.accountId !== intent.sender)) return stop("Dedicated testnet agent is not configured for this account.");
    if (intent.mode === "wallet" && !signedTransaction) throw new StoreError("invalid", "Wallet mode requires the signed transaction.");
    await tx.query("update executions set status = 'executing', started_at = now(), updated_at = now() where id = $1", [x.id]);
    return { intent, executionId: x.id as string, already: false as const };
  });
  if (claim.already) return getExecution(db, userId, workspaceId, claim.executionId);
  const { intent } = claim;
  const net = hederaNet(intent.network);

  const abort = (reason: string) => transaction(db, userId, (tx) => cancelBeforeSubmission(tx, workspaceId, executionId, intent, reason));
  // Re-quoted against the hash-bound intent, never the mutable strategy row.
  const bound = { mode: intent.method === "swapExactETHForTokens" ? "exact_input" : "exact_output", router: intent.router, route: [SAUCERSWAP[net].whbar, intent.outputAsset],
    amountIn: intent.amountIn, maxAmountIn: intent.payableTinybars, expectedOut: intent.expectedOut, minOut: intent.minOut } as SwapQuote;
  const fresh = await requote(net, bound).catch(() => null);
  if (!fresh?.ok) {
    await abort(fresh ? "Price moved beyond the authorized bound; nothing was submitted." : "Quote could not be refreshed; nothing was submitted.");
    return getExecution(db, userId, workspaceId, executionId);
  }
  let signed: Transaction;
  let client: Client;
  try {
    if (intent.mode === "agent") {
      const signer = agentSigner()!;
      client = signer.client;
      signed = await buildTransaction(intent).freezeWith(client).sign(signer.key);
    } else {
      client = queryClient(net);
      signed = await verifySignedTransaction(intent, signedTransaction!);
    }
  } catch (err) {
    await abort(err instanceof StoreError ? err.message : "Transaction could not be prepared; nothing was submitted.");
    return getExecution(db, userId, workspaceId, executionId);
  }

  // Persisted as submitted before the network call: a crash afterwards is reconciled, never resubmitted.
  await transaction(db, userId, async (tx) => {
    await tx.query("update execution_operations set status = 'submitted', submitted_at = now(), updated_at = now() where execution_id = $1 and sequence = 0", [executionId]);
    await tx.query("update capital_allocations set state = 'in_flight', updated_at = now() where execution_id = $1 and state = 'committed'", [executionId]);
    await event(tx, workspaceId, intent.objectiveId, "execute", "swap_submitted", "execution", executionId, { message: "Swap submitted.", transactionId: intent.transactionId });
  });
  try {
    const response = await signed.execute(client);
    let timer: ReturnType<typeof setTimeout> | undefined;
    const receipt = await Promise.race([response.getReceipt(client), new Promise<null>((r) => (timer = setTimeout(() => r(null), RECEIPT_TIMEOUT_MS)))])
      .finally(() => clearTimeout(timer));
    if (!receipt) await markRecovering(db, userId, workspaceId, executionId, "Receipt not received in time; reconciliation required.");
  } catch (err) {
    if (err instanceof PrecheckStatusError && String(err.status) !== "DUPLICATE_TRANSACTION") {
      // Rejected at precheck: the network did not accept the transaction, so no funds moved and no fee was charged.
      await transaction(db, userId, (tx) => closeFailed(tx, workspaceId, executionId, intent, `Rejected by the network: ${err.status}.`));
      return getExecution(db, userId, workspaceId, executionId);
    }
    if (!(err instanceof ReceiptStatusError)) await markRecovering(db, userId, workspaceId, executionId, "Outcome unknown; reconciliation required.");
  }
  // The receipt alone is not settlement evidence; the Mirror Node record decides the outcome.
  for (let i = 0; i < 8; i++) {
    const done = await reconcile(db, userId, workspaceId, executionId).catch(() => false);
    if (done) break;
    await new Promise((r) => setTimeout(r, 2_500));
  }
  return getExecution(db, userId, workspaceId, executionId);
}

async function cancelBeforeSubmission(tx: Tx, workspaceId: string, executionId: string, intent: SwapIntent, reason: string) {
  await tx.query("update executions set status = 'cancelled', finished_at = now(), updated_at = now() where id = $1 and status in ('pending', 'executing')", [executionId]);
  await tx.query("update capital_allocations set state = 'released', updated_at = now() where execution_id = $1 and state in ('reserved', 'committed')", [executionId]);
  await event(tx, workspaceId, intent.objectiveId, "execute", "swap_cancelled", "execution", executionId, { message: reason, submitted: false });
}

async function closeFailed(tx: Tx, workspaceId: string, executionId: string, intent: SwapIntent, reason: string, evidence?: Row) {
  await tx.query("update execution_operations set status = 'failed', updated_at = now() where execution_id = $1 and sequence = 0", [executionId]);
  await tx.query("update executions set status = 'failed', finished_at = now(), updated_at = now() where id = $1", [executionId]);
  // Safe to release: the outcome is known (rejected, reverted or expired unexecuted), so no HBAR left for the swap.
  await tx.query("update capital_allocations set state = 'released', updated_at = now() where execution_id = $1 and state in ('committed', 'in_flight')", [executionId]);
  await appendAuditInTx(tx, workspaceId, { recordType: "execution_result", objectiveId: intent.objectiveId,
    payload: { executionId, transactionId: intent.transactionId, outcome: "failed", reason, evidence: evidence ?? null } });
  await event(tx, workspaceId, intent.objectiveId, "execute", "swap_failed", "execution", executionId, { message: reason, transactionId: intent.transactionId });
}

const markRecovering = (db: Database, userId: string, workspaceId: string, executionId: string, message: string) =>
  transaction(db, userId, async (tx) => {
    await tx.query("update executions set status = 'recovering', updated_at = now() where id = $1 and status = 'executing'", [executionId]);
    await tx.query(`insert into agent_events (workspace_id, stage, event_type, entity_type, entity_id, detail) values ($1, 'recover', 'swap_reconciliation_required', 'execution', $2, $3)`,
      [workspaceId, executionId, JSON.stringify({ message })]);
  });

type MirrorTx = { result: string; name: string; entity_id: string | null; nonce: string; consensus_timestamp: string; charged_tx_fee: string;
  transfers: { account: string; amount: string }[]; token_transfers?: { token_id: string; account: string; amount: string }[] };

/** Independent settlement evidence from the Mirror Node record and contract result for this exact transaction. */
export async function settlementEvidence(intent: SwapIntent) {
  const net = hederaNet(intent.network);
  const id = mirrorTransactionId(intent.transactionId);
  const txs = (await mirror<{ transactions: MirrorTx[] }>(net, `/api/v1/transactions/${id}`))?.transactions ?? [];
  const parent = txs.find((t) => t.nonce === "0");
  if (!parent) return null;
  const contract = await mirror<{ contract_id: string; from: string; to: string; amount: string; gas_used: string; result: string }>(net, `/api/v1/contracts/results/${id}`);
  const account = await mirror<{ evm_address?: string }>(net, `/api/v1/accounts/${intent.sender}`);
  const fee = BigInt(parent.charged_tx_fee);
  const senderDelta = txs.flatMap((t) => t.transfers).filter((t) => t.account === intent.sender).reduce((s, t) => s + BigInt(t.amount), ZERO);
  const received = txs.flatMap((t) => t.token_transfers ?? []).filter((t) => t.token_id === intent.outputAsset && t.account === intent.recipient)
    .reduce((s, t) => s + BigInt(t.amount), ZERO);
  const spent = -senderDelta - fee;
  const senders = [evmAddress(intent.sender), account?.evm_address?.toLowerCase()].filter(Boolean);
  const success = parent.result === "SUCCESS";
  const checks: Check[] = [
    { check: "consensus", passed: success, detail: `Consensus result ${parent.result}.` },
    { check: "contract", passed: parent.entity_id === intent.router && contract?.contract_id === intent.router, detail: "Called the authorized router." },
    { check: "sender", passed: Boolean(contract && senders.includes(contract.from.toLowerCase())), detail: "Sent by the authorized account." },
    { check: "input", passed: !success || (spent > ZERO && spent <= BigInt(intent.payableTinybars)), detail: "HBAR spent within the authorized maximum." },
    { check: "output", passed: !success || received >= BigInt(intent.minOut), detail: "Recipient received at least the minimum output." },
    { check: "fee", passed: fee <= BigInt(intent.maxTransactionFee), detail: "Fee within the authorized maximum." },
  ];
  return { success, verified: checks.every((c) => c.passed), consensusTimestamp: parent.consensus_timestamp, fee: String(fee), spent: String(success ? spent : ZERO),
    received: String(received), gasUsed: contract?.gas_used ?? null, checks, explorerUrl: hashscan(net, intent.transactionId) };
}

/** Resolves a submitted operation from Mirror Node evidence. Returns true once the outcome is final. Never resubmits. */
export async function reconcile(db: Database, userId: string, workspaceId: string, executionId: string) {
  const { x, intent } = await transaction(db, userId, async (tx) => {
    await requireRole(tx, userId, workspaceId, WRITERS);
    return loadExecution(tx, workspaceId, { executionId });
  });
  if (!["executing", "recovering"].includes(x.status as string) || x.operation_status !== "submitted") return ["settled", "failed", "cancelled"].includes(x.status as string);
  const evidence = await settlementEvidence(intent);
  if (!evidence) {
    // validStart + 120 s validity: once well past it with no record, the transaction can never reach consensus.
    const validStart = Number(intent.transactionId.split("@")[1]) * 1000;
    if (clock.now() - validStart < UNSEEN_AFTER_MS) return false;
    await transaction(db, userId, (tx) => closeFailed(tx, workspaceId, executionId, intent, "Transaction never reached consensus; nothing settled."));
    return true;
  }
  let settlementAuditId: string | null = null;
  await transaction(db, userId, async (tx) => {
    const current = (await tx.query<{ status: string }>("select status from executions where id = $1 for update", [executionId])).rows[0];
    if (!["executing", "recovering"].includes(current.status)) return;
    if (!evidence.success) {
      await tx.query("update execution_operations set fee_asset_id = 'HBAR', fee_amount = $2 where execution_id = $1 and sequence = 0", [executionId, evidence.fee]);
      return closeFailed(tx, workspaceId, executionId, intent, "Swap reverted on-chain; only the network fee was charged.", evidence);
    }
    if (!evidence.verified) {
      if (current.status === "recovering") return;
      await tx.query("update executions set status = 'recovering', updated_at = now() where id = $1", [executionId]);
      await appendAuditInTx(tx, workspaceId, { recordType: "execution_result", objectiveId: intent.objectiveId,
        payload: { executionId, transactionId: intent.transactionId, outcome: "reconciliation_required", evidence } });
      return;
    }
    await tx.query(`update execution_operations set status = 'confirmed', confirmed_at = to_timestamp($2::numeric), fee_asset_id = 'HBAR', fee_amount = $3, updated_at = now()
      where execution_id = $1 and sequence = 0`, [executionId, evidence.consensusTimestamp, evidence.fee]);
    await tx.query("update executions set status = 'settled', finished_at = now(), updated_at = now() where id = $1", [executionId]);
    await tx.query("update capital_allocations set state = 'finalized', amount = $2, updated_at = now() where execution_id = $1 and state = 'in_flight'",
      [executionId, String(BigInt(evidence.spent) + BigInt(evidence.fee))]);
    const detail = { transactionId: intent.transactionId, consensusTimestamp: evidence.consensusTimestamp, explorerUrl: evidence.explorerUrl, router: intent.router,
      sender: intent.sender, recipient: intent.recipient, hbarSpent: evidence.spent, minOut: intent.minOut, gasUsed: evidence.gasUsed };
    const observe = (kind: string, assetId: string | null, estimated: string | null, observed: string | null, seconds?: number) => tx.query(
      `insert into financial_observations (workspace_id, kind, execution_id, network, asset_id, estimated_amount, observed_amount, estimated_seconds, observed_seconds,
         detail, observed_at, source, verification) values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, to_timestamp($11::numeric), 'mirror_node', 'verified')`,
      [workspaceId, kind, executionId, intent.network, assetId, estimated, observed, seconds === undefined ? null : 5, seconds ?? null, JSON.stringify(detail), evidence.consensusTimestamp]);
    await observe("settlement_outcome", intent.outputAsset, intent.expectedOut, evidence.received);
    await observe("execution_cost", "HBAR", intent.maxTransactionFee, evidence.fee);
    const submitted = x.submitted_at ? (x.submitted_at as Date).getTime() : Date.now();
    await observe("delivery_time", null, null, null, Math.max(0, Math.round(Number(evidence.consensusTimestamp) - submitted / 1000)));
    const auditRow = await appendAuditInTx(tx, workspaceId, { recordType: "execution_result", objectiveId: intent.objectiveId,
      payload: { executionId, transactionId: intent.transactionId, outcome: "settled", evidence } });
    settlementAuditId = auditRow.id;
    await event(tx, workspaceId, intent.objectiveId, "execute", "swap_settled", "execution", executionId,
      { message: "Swap settled and independently verified.", transactionId: intent.transactionId, received: evidence.received });
  });
  if (settlementAuditId && intent.network === "hedera-testnet") {
    const hederaCfg = readServerConfig().hedera;
    if (hederaCfg.operatorId && hederaCfg.operatorKey) {
      const anchored = await anchorAuditRecord(db, userId, workspaceId, settlementAuditId).catch(() => null);
      if (anchored) {
        await verifyAnchorAgainstMirror(db, userId, workspaceId, settlementAuditId).catch(() => undefined);
      }
    }
  }
  await refreshWorkspaceBalances(db, userId, workspaceId).catch(() => undefined);
  return true;
}

const LIFECYCLE = (status: string, op: string, expired: boolean) =>
  status === "pending" ? (expired ? "expired" : "authorized")
    : status === "executing" ? (op === "pending" ? "submitting" : "pending_confirmation")
      : status === "recovering" ? "reconciliation_required"
        : status === "settled" ? "confirmed"
          : status === "cancelled" ? (op === "pending" ? "cancelled_before_submission" : "cancelled") : "failed";

/** Execution status with verified outcome; submitted operations are reconciled (bounded) when read. */
export async function getExecution(db: Database, userId: string, workspaceId: string, executionId: string) {
  const load = () => transaction(db, userId, async (tx) => {
    const { role } = await requireRole(tx, userId, workspaceId, ALL_MEMBERS);
    if (WRITERS.includes(role)) await releaseExpired(tx, workspaceId);
    const { x, intent } = await loadExecution(tx, workspaceId, { executionId });
    const outcome = (await tx.query<Row>("select kind, asset_id, estimated_amount, observed_amount, observed_seconds, detail from financial_observations where execution_id = $1", [executionId])).rows;
    const last = (await tx.query<Row>("select event_type, detail from agent_events where entity_id = $1 order by occurred_at desc limit 1", [executionId])).rows[0];
    return { x, intent, outcome, last };
  });
  let { x, intent, outcome, last } = await load();
  if (["executing", "recovering"].includes(x.status as string) && x.operation_status === "submitted") {
    if (await reconcile(db, userId, workspaceId, executionId).catch(() => false)) ({ x, intent, outcome, last } = await load());
  }
  const net = hederaNet(intent.network);
  const settled = outcome.find((o) => o.kind === "settlement_outcome");
  return {
    executionId, authorizationId: x.authorization_id, objectiveId: intent.objectiveId, mode: intent.mode, network: intent.network,
    lifecycle: LIFECYCLE(x.status as string, x.operation_status as string, (x.expires_at as Date) <= new Date()),
    transactionId: intent.transactionId, explorerUrl: x.operation_status === "pending" ? null : hashscan(net, intent.transactionId),
    amountIn: intent.amountIn, maxAmountIn: intent.payableTinybars, minOut: intent.minOut, expectedOut: intent.expectedOut, outputAsset: intent.outputAsset,
    received: (settled?.observed_amount as string | undefined) ?? null, fee: (x.fee_amount as string | null) ?? null, expiresAt: (x.expires_at as Date).toISOString(),
    message: (last?.detail as Row | undefined)?.message ?? null,
  };
}
