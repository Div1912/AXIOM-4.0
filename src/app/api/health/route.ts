import { connection } from "next/server";
import { createPublicClient, http } from "viem";
import { ok, route } from "@/lib/server/api";
import { getDb, POOL_TIMEOUT, SCHEMA_VERSION } from "@/lib/server/db";
import { readServerConfig, type IntegrationCheck } from "@/lib/server/config";
import { DEFAULT_ENS_RPC_URL } from "@/lib/server/ens";
import { schedulerStatus } from "@/lib/server/monitoring";
import { DEFAULT_X402_FACILITATOR_URL } from "@/lib/server/x402";

const TIMEOUT_MS = 3000;
const check = (status: IntegrationCheck["status"], detail: string): IntegrationCheck => ({ status, detail });
const missing = (name: string) => check("unavailable", `${name} is not configured.`);

async function probe(label: string, fn: () => Promise<string | null>): Promise<IntegrationCheck> {
  try {
    const problem = await fn();
    return problem ? check("unavailable", `${label}: ${problem}`) : check("available", `${label} responded.`);
  } catch {
    return check("unavailable", `${label} is unreachable.`);
  }
}

const DB_FAILURES: Record<string, string> = {
  "42P01": "has no migrations applied",
  "42501": "runtime role lacks required grants",
  "28P01": "rejected the runtime credentials",
  "28000": "rejected the runtime credentials",
  SELF_SIGNED_CERT_IN_CHAIN: "TLS verification failed (check DATABASE_CA_CERT)",
  ERR_TLS_CERT_ALTNAME_INVALID: "TLS hostname verification failed",
};

const evmChain = (label: string, rpcUrl: string, expected: number) =>
  probe(label, async () => {
    const client = createPublicClient({ transport: http(rpcUrl, { timeout: TIMEOUT_MS, retryCount: 0 }) });
    const chainId = await client.getChainId();
    return chainId === expected ? null : `unexpected chain ID ${chainId}`;
  });

const mirror = (label: string, url: string, headers?: HeadersInit) =>
  probe(label, async () => {
    const res = await fetch(url, { headers, signal: AbortSignal.timeout(TIMEOUT_MS), cache: "no-store" });
    return res.ok ? null : `HTTP ${res.status}`;
  });

export const GET = route(async () => {
  await connection();
  const config = readServerConfig();
  const { hedera, unichain } = config;
  const live = config.environment !== "demo";
  const demo = check("unverified", "Demo environment: live integrations are not queried.");

  const db = getDb();
  const { auth } = config;
  const ensRpcTarget = config.ens.rpcUrl ?? DEFAULT_ENS_RPC_URL;
  const x402Target = config.x402.facilitatorUrl ?? DEFAULT_X402_FACILITATOR_URL;
  const [scheduler, database, authentication, hederaMirror, hederaRpc, unichainRpc, ens, x402, hcs] = await Promise.all([
    // Public: status and a generic detail only; counts and timestamps stay behind workspace authentication.
    schedulerStatus(db).then(({ status, detail }) => ({ status, detail })),
    db
      ? db
          .query<{ latest: string | null }>("select max(version) as latest from schema_migrations")
          .then(({ rows }) =>
            (rows[0]?.latest ?? "") >= SCHEMA_VERSION
              ? check("available", `PostgreSQL responded; schema ${rows[0].latest}.`)
              : check("unavailable", `PostgreSQL schema is behind ${SCHEMA_VERSION}; run npm run db:migrate.`)
          )
          .catch((err) => check("unavailable", `PostgreSQL ${DB_FAILURES[err?.code] ?? (POOL_TIMEOUT.test(String(err?.message)) ? "is busy (all pooled connections in use)" : "is unreachable")}.`))
      : missing("DATABASE_URL"),
    auth.url && auth.publishableKey
      ? mirror("Supabase Auth", `${auth.url}/auth/v1/health`, { apikey: auth.publishableKey })
      : missing("NEXT_PUBLIC_SUPABASE_URL and NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY"),
    live ? mirror(`Hedera ${hedera.network} Mirror Node`, `${hedera.mirrorUrl}/api/v1/network/nodes?limit=1`) : demo,
    live ? evmChain(`Hedera ${hedera.network} JSON-RPC`, hedera.jsonRpcUrl, hedera.evmChainId) : demo,
    live ? evmChain(`${unichain.network} RPC`, unichain.rpcUrl, unichain.chainId) : demo,
    live
      ? evmChain(config.ens.rpcUrl ? "ENS Ethereum RPC" : "ENS Ethereum RPC (public fallback)", ensRpcTarget, 1)
      : demo,
    live ? mirror("x402 facilitator", `${x402Target}/supported`) : demo,
    !hedera.hcsTopicId
      ? missing("HCS_TOPIC_ID")
      : !live
        ? demo
        : mirror(`HCS topic ${hedera.hcsTopicId}`, `${hedera.mirrorUrl}/api/v1/topics/${hedera.hcsTopicId}`).then((c) =>
            c.status === "available" && !(hedera.operatorId && hedera.operatorKey)
              ? check("configured", "Topic exists; publishing requires HEDERA_OPERATOR_ID and HEDERA_OPERATOR_KEY.")
              : c
          ),
  ]);

  const uniswap = !live
    ? demo
    : config.uniswap.apiKey
      ? check("configured", "Uniswap Trading API key set; Unichain V3 QuoterV2 and V4 StateView active.")
      : unichainRpc.status === "available"
        ? check("available", "Unichain on-chain V3 QuoterV2 and V4 StateView active; UNISWAP_API_KEY optional.")
        : unichainRpc;

  const crossChainUsdt0 = !live
    ? demo
    : config.environment === "testnet"
      ? check("unavailable", "USDT0 LayerZero OFT has no official testnet deployment; mainnet only.")
      : unichainRpc.status === "available" && hederaMirror.status === "available"
        ? check("available", "Unichain -> LayerZero USDT0 OFT -> Hedera SaucerSwap V2 active.")
        : check("unavailable", "Requires Unichain and Hedera mainnet reachability.");

  const agentIdentity = !live
    ? demo
    : ens.status === "available"
      ? check("available", "HCS-14 UAID/DID and Draft EIP-8004 live registry inspection active.")
      : check("configured", "HCS-14 UAID/DID active; Ethereum RPC unreachable for ERC-8004 read.");

  return ok({
    status: "ok",
    environment: config.environment,
    checkedAt: new Date().toISOString(),
    integrations: {
      database,
      authentication,
      agentProvider: config.agent.apiKey
        ? check("configured", `Anthropic (${config.agent.model}); credentials not exercised.`)
        : missing("ANTHROPIC_API_KEY"),
      hederaMirror,
      hederaRpc,
      unichainRpc,
      uniswap,
      crossChainUsdt0,
      ens,
      x402,
      hcs,
      agentIdentity,
      worldModel: check("available", "Financial World Model state, liquidity, uncertainty, evidence, temporal, and adaptive calibration active."),
      executionEngine: check(
        config.environment === "mainnet"
          ? "unavailable"
          : config.hedera.operatorId && config.hedera.operatorKey
            ? "available"
            : "configured",
        config.environment === "mainnet"
          ? "Mainnet execution fails closed by Phase 08 safety policy; read-only verification active."
          : config.hedera.operatorId && config.hedera.operatorKey
            ? "Phase 08 multi-step execution coordinator, safety gates, reconciliation, and recovery active."
            : "Phase 08 coordinator, wallet verification, reconciliation, and recovery active; agent signer keys unconfigured."
      ),
      scheduler,
    },
    configIssues: config.issues,
  });
});
