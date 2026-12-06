import "server-only";
import { AccountId, Client, PrivateKey, TokenId, TransactionId } from "@hiero-ledger/sdk";
import { AgentMode, HederaAgentAPI, ToolDiscovery } from "@hashgraph/hedera-agent-kit";
import {
  coreAccountQueryPlugin,
  coreEVMQueryPlugin,
  coreMiscQueriesPlugin,
  coreTokenQueryPlugin,
  coreTransactionQueryPlugin,
} from "@hashgraph/hedera-agent-kit/plugins";
import { HEDERA_NETWORKS } from "@/lib/networks";
import { readServerConfig } from "@/lib/server/config";
import { StoreError } from "@/lib/server/db";
import type { NetworkId } from "@/types/finance";

// Server-side Hedera access. Reads go through the Mirror Node; the only signer is the dedicated testnet agent account.

export type HederaNet = "testnet" | "mainnet";
type Json = Record<string, unknown>;

/** Strict network mapping: anything that is not a Hedera network is rejected, never defaulted. */
export function hederaNet(network: NetworkId | string): HederaNet {
  if (network === "hedera-testnet") return "testnet";
  if (network === "hedera-mainnet") return "mainnet";
  throw new StoreError("invalid", "Not a Hedera network.");
}

export const mirrorBase = (net: HederaNet) => {
  const cfg = readServerConfig().hedera;
  return (net === cfg.network ? cfg.mirrorUrl : HEDERA_NETWORKS[net].rpcOrMirrorUrl).replace(/\/$/, "");
};
export const hashscan = (net: HederaNet, transactionId: string) => `${HEDERA_NETWORKS[net].explorerUrl}/transaction/${mirrorTransactionId(transactionId)}`;
/** Long-zero EVM address of an account, token or contract ID (shard 0, realm 0 only). */
export const evmAddress = (entityId: string) => `0x${TokenId.fromString(entityId).toEvmAddress().replace(/^0x/, "").toLowerCase()}`;
/** SDK form 0.0.x@seconds.nanos to Mirror Node form 0.0.x-seconds-nanos. */
export const mirrorTransactionId = (id: string) => id.replace("@", "-").replace(/\.(\d+)$/, "-$1");

const inflightMirrorReads = new Map<string, Promise<unknown>>();

/** Mirror Node JSON with every integer kept as an exact decimal string (amounts can exceed 2^53). */
export async function mirror<T = Json>(net: HederaNet, path: string, init?: RequestInit): Promise<T | null> {
  const base = mirrorBase(net);
  const method = (init?.method ?? "GET").toUpperCase();
  const isReadOnlyCoalesce =
    (method === "GET" || (method === "POST" && path.startsWith("/api/v1/contracts/call"))) && !init?.signal;
  const bodyKey = typeof init?.body === "string" ? init.body : "";
  const inflightKey = isReadOnlyCoalesce ? `${base}${path}:${method}:${bodyKey}` : null;
  if (inflightKey) {
    const existing = inflightMirrorReads.get(inflightKey) as Promise<T | null> | undefined;
    if (existing) return existing;
  }

  const run = async (): Promise<T | null> => {
    const res = await fetch(`${base}${path}`, {
      cache: init?.cache ?? "no-store",
      ...init,
      headers: {
        accept: "application/json",
        "content-type": "application/json",
        "cache-control": "no-cache, no-store, max-age=0",
        pragma: "no-cache",
        ...(init?.headers ?? {}),
      },
      signal: init?.signal ?? AbortSignal.timeout(9_000),
    }).catch(() => null);
    if (!res) throw new StoreError("unavailable", "Hedera Mirror Node is unreachable.");
    if (res.status === 404) return null;
    const text = await res.text();
    const exact = (_k: string, v: unknown, ctx?: { source?: string }) => (typeof v === "number" && Number.isInteger(v) && ctx?.source ? ctx.source : v);
    const body = JSON.parse(text, exact as (k: string, v: unknown) => unknown) as T & { _status?: { messages?: { message?: string; detail?: string }[] } };
    if (res.status === 400 && path.startsWith("/api/v1/contracts/call")) {
      const m = body._status?.messages?.[0];
      throw new StoreError("invalid", `Contract call reverted: ${(m?.detail || m?.message || "unknown reason").slice(0, 160)}`);
    }
    if (!res.ok) throw new StoreError("unavailable", `Hedera Mirror Node returned HTTP ${res.status}.`);
    return body;
  };

  if (!inflightKey) return run();
  const promise = run().finally(() => {
    inflightMirrorReads.delete(inflightKey);
  });
  inflightMirrorReads.set(inflightKey, promise);
  return promise;
}

/** Read-only EVM call (or gas estimate / simulation) through the Mirror Node; never a transaction. */
export async function contractCall(net: HederaNet, call: { to: string; data: string; from?: string; value?: bigint; estimate?: boolean }) {
  const body = { to: call.to, data: call.data, block: "latest", ...(call.from ? { from: call.from } : {}), estimate: Boolean(call.estimate),
    ...(call.value ? { value: Number(call.value) } : {}) };
  if (call.value && call.value > BigInt(Number.MAX_SAFE_INTEGER)) throw new StoreError("invalid", "Payable amount is too large.");
  const res = await mirror<{ result: string }>(net, "/api/v1/contracts/call", { method: "POST", body: JSON.stringify(body) });
  if (!res?.result) throw new StoreError("unavailable", "Contract call returned no result.");
  return res.result as `0x${string}`;
}

// Lazily created clients. The query client has no operator; it can submit already-signed transactions only.
const clients = new Map<string, Client>();
export const queryClient = (net: HederaNet) => clients.get(net) ?? clients.set(net, Client.forName(net, { scheduleNetworkUpdate: false })).get(net)!;

/** The dedicated testnet agent account, available only when explicitly enabled; mainnet is never eligible. */
export function agentSigner(): { accountId: string; key: PrivateKey; client: Client } | null {
  const cfg = readServerConfig().hedera;
  if (!cfg.agentExecution || !cfg.operatorId || !cfg.operatorKey || cfg.network !== "testnet") return null;
  const cached = clients.get("agent");
  if (cached) return { accountId: cfg.operatorId, key: agentKey(cfg.operatorKey), client: cached };
  const key = agentKey(cfg.operatorKey);
  const client = Client.forTestnet({ scheduleNetworkUpdate: false }).setOperator(AccountId.fromString(cfg.operatorId), key);
  clients.set("agent", client);
  return { accountId: cfg.operatorId, key, client };
}
const agentKey = (der: string) => {
  try {
    return PrivateKey.fromStringDer(der);
  } catch {
    throw new StoreError("unavailable", "HEDERA_OPERATOR_KEY must be a DER-encoded private key.");
  }
};
export const newTransactionId = (payer: string) => TransactionId.generate(AccountId.fromString(payer)).toString();

// Hedera Agent Kit: official read-only query tools only. No mutation tool is registered, and RETURN_BYTES mode
// guarantees the kit itself never signs. Financial mutations go only through AXIOM's authorization-bound service.
const READ_PLUGINS = [coreAccountQueryPlugin, coreTokenQueryPlugin, coreTransactionQueryPlugin, coreEVMQueryPlugin, coreMiscQueriesPlugin];
export const AGENT_TOOLS = ["get_account_query_tool", "get_hbar_balance_query_tool", "get_account_token_balances_query_tool", "get_token_info_query_tool",
  "get_transaction_record_query_tool", "get_contract_info_query_tool", "get_exchange_rate_tool"] as const;
const kits = new Map<HederaNet, HederaAgentAPI>();
export function hederaToolkit(net: HederaNet) {
  const existing = kits.get(net);
  if (existing) return existing;
  const configuration = { plugins: READ_PLUGINS, tools: [...AGENT_TOOLS], context: { mode: AgentMode.RETURN_BYTES } };
  const tools = new ToolDiscovery(READ_PLUGINS).getAllTools(configuration.context, configuration);
  const kit = new HederaAgentAPI(queryClient(net), configuration.context, tools);
  kits.set(net, kit);
  return kit;
}
export async function runTool(net: HederaNet, method: (typeof AGENT_TOOLS)[number], args: Json) {
  const out = JSON.parse(await hederaToolkit(net).run(method, args)) as { raw?: Json & { status?: string; error?: string } };
  if (out.raw?.status && out.raw.status !== "SUCCESS") throw new StoreError("unavailable", `Agent Kit ${method} failed.`);
  return out.raw ?? {};
}

/** Token association and allowance state for one account, from the Mirror Node (authoritative integers). */
export async function inspectTokenAccess(net: HederaNet, accountId: string, tokenId: string, spender?: string) {
  const [account, relation, allowance] = await Promise.all([
    mirror<{ max_automatic_token_associations?: string; evm_address?: string; key?: { _type: string; key: string } }>(net, `/api/v1/accounts/${accountId}`),
    mirror<{ tokens: { balance: string }[] }>(net, `/api/v1/accounts/${accountId}/tokens?token.id=${tokenId}`),
    spender ? mirror<{ allowances: { amount: string }[] }>(net, `/api/v1/accounts/${accountId}/allowances/tokens?token.id=${tokenId}&spender.id=${spender}`) : null,
  ]);
  if (!account) return { exists: false, associated: false, autoAssociation: false, allowance: "0", evmAddress: null, key: null };
  return {
    exists: true,
    associated: Boolean(relation?.tokens.length),
    // -1 means unlimited automatic associations (the token is associated on first receipt).
    autoAssociation: account.max_automatic_token_associations === "-1",
    allowance: allowance?.allowances[0]?.amount ?? "0",
    evmAddress: account.evm_address ?? null,
    key: account.key ?? null,
  };
}

export type CapabilityStatus = "configured" | "available" | "unavailable" | "unauthorized" | "unsupported" | "unverified";
export interface Capability {
  id: string;
  networks: NetworkId[];
  inputs: string[];
  assets: string[];
  credentials: string[];
  signing: "none" | "wallet" | "wallet_or_testnet_agent";
  mutation: boolean;
  verification: string;
  limitations: string;
  status: CapabilityStatus;
  detail: string;
}
