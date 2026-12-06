import "server-only";
import { HEDERA_NETWORKS, UNICHAIN_NETWORKS, isValidHederaAccountId } from "@/lib/networks";
import type { FinancialEnvironment } from "@/types/finance";

export type IntegrationStatus = "configured" | "available" | "unavailable" | "unverified";
export interface IntegrationCheck {
  status: IntegrationStatus;
  detail: string;
}

type Env = Record<string, string | undefined>;

const ENVIRONMENTS: FinancialEnvironment[] = ["demo", "testnet", "mainnet"];
const HEDERA_JSON_RPC = { testnet: "https://testnet.hashio.io/api", mainnet: "https://mainnet.hashio.io/api" };
const HEDERA_EVM_CHAIN_ID = { testnet: 296, mainnet: 295 };

const isHttpUrl = (v: string) => /^https?:\/\//.test(v) && URL.canParse(v);
// ssl* URL parameters override the verified TLS settings in pg, so they are rejected.
const isDatabaseUrl = (v: string) => /^postgres(ql)?:\/\//.test(v) && URL.canParse(v) && !/[?&]ssl/i.test(v);

/** Reads server configuration without throwing; invalid values are reported by variable name only. */
export function readServerConfig(env: Env = process.env) {
  const issues: string[] = [];
  const get = (name: string) => {
    const raw = env[name]?.trim();
    if (!raw) return undefined;
    if ((raw.startsWith('"') && raw.endsWith('"')) || (raw.startsWith("'") && raw.endsWith("'"))) {
      return raw.slice(1, -1).trim() || undefined;
    }
    return raw;
  };
  const url = (name: string, valid = isHttpUrl, rule = "an http(s) URL") => {
    const v = get(name);
    if (v && !valid(v)) issues.push(`${name} must be ${rule}`);
    return v && valid(v) ? v : undefined;
  };
  const entityId = (name: string) => {
    const v = get(name);
    if (v && !isValidHederaAccountId(v)) issues.push(`${name} must use shard.realm.num format`);
    return v && isValidHederaAccountId(v) ? v : undefined;
  };

  const rawEnv = get("AXIOM_ENVIRONMENT");
  if (rawEnv && !ENVIRONMENTS.includes(rawEnv as FinancialEnvironment)) {
    issues.push("AXIOM_ENVIRONMENT must be demo, testnet or mainnet");
  }
  // Invalid or missing values fall back to testnet, never to mainnet.
  const environment = ENVIRONMENTS.includes(rawEnv as FinancialEnvironment)
    ? (rawEnv as FinancialEnvironment)
    : "testnet";
  const network = environment === "mainnet" ? "mainnet" : "testnet";
  const unichain = UNICHAIN_NETWORKS[network === "mainnet" ? "unichain-mainnet" : "unichain-sepolia"];

  const caCert = get("DATABASE_CA_CERT")?.replace(/\\n/g, "\n");
  if (caCert && !caCert.includes("BEGIN CERTIFICATE")) issues.push("DATABASE_CA_CERT must be a PEM certificate");

  return {
    environment,
    database: {
      url: url("DATABASE_URL", isDatabaseUrl, "a postgres:// URL without ssl parameters"),
      caCert: caCert?.includes("BEGIN CERTIFICATE") ? caCert : undefined,
    },
    // Supabase Auth: the project URL and publishable key are public by design; no privileged key is ever read.
    auth: { url: url("NEXT_PUBLIC_SUPABASE_URL"), publishableKey: get("NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY") },
    hedera: {
      network,
      mirrorUrl: HEDERA_NETWORKS[network].rpcOrMirrorUrl.replace(/\/$/, ""),
      jsonRpcUrl: url("HEDERA_JSON_RPC_URL") ?? HEDERA_JSON_RPC[network],
      evmChainId: HEDERA_EVM_CHAIN_ID[network],
      operatorId: entityId("HEDERA_OPERATOR_ID"),
      operatorKey: get("HEDERA_OPERATOR_KEY"),
      // Dedicated, bounded testnet agent account. Mainnet delegated execution is not supported in this phase.
      agentExecution: get("HEDERA_AGENT_EXECUTION") === "testnet" && network === "testnet",
      hcsTopicId: entityId("HCS_TOPIC_ID") ?? (network === "testnet" ? "0.0.11756615" : undefined),
    },
    unichain: {
      network: unichain.id,
      rpcUrl: url("UNICHAIN_RPC_URL") ?? unichain.rpcOrMirrorUrl,
      chainId: unichain.numericChainId as number,
    },
    uniswap: { apiKey: get("UNISWAP_API_KEY") },
    ens: { rpcUrl: url("ENS_RPC_URL") },
    x402: { facilitatorUrl: url("X402_FACILITATOR_URL") },
    // Shared secret for the internal orchestration sweep; at least 32 characters.
    cron: { secret: (get("CRON_SECRET")?.length ?? 0) >= 32 ? get("CRON_SECRET") : undefined },
    // Dedicated secret for wallet-signed HTTP-only session cookies; at least 32 characters when set explicitly.
    session: { secret: (get("AXIOM_SESSION_SECRET")?.length ?? 0) >= 32 ? get("AXIOM_SESSION_SECRET") : undefined },
    agent: {
      provider: "groq" as const,
      apiKey: get("GROQ_API_KEY"),
      model: get("AXIOM_AGENT_MODEL") ?? "openai/gpt-oss-120b",
    },
    issues,
  };
}

export type ServerConfig = ReturnType<typeof readServerConfig>;
