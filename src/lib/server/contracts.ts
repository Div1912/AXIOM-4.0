import "server-only";
import { createHash } from "node:crypto";
import { lookup } from "node:dns/promises";
import { isIP } from "node:net";
import { StoreError, type Database } from "@/lib/server/db";
import type { Capability } from "@/lib/server/hedera";
import type {
  CrossChainRouteQuote,
  EnsResolvedProvider,
  HcsAnchorReceipt,
  SignedEvidenceEnvelope,
  UniswapQuoteResult,
} from "@/types/finance";
import type { UnichainEnvironment } from "@/types/onboarding";

// Frozen cross-module service contracts and security validators for Web3 phases 05.03-05.08.

export const MAX_PROVIDER_RESPONSE_BYTES = 131_072; // 128 KiB hard ceiling on external intelligence payloads

const ZERO = BigInt(0);

/** Ensures amount strings represent non-negative or positive exact decimal integers (zero floats). */
export function parseExactBaseUnits(raw: unknown, label = "amount", allowZero = false): string {
  if (typeof raw !== "string" && typeof raw !== "number" && typeof raw !== "bigint") {
    throw new StoreError("invalid", `${label} must be an integer base-unit string.`);
  }
  const s = String(raw).trim();
  if (!/^\d+$/.test(s)) {
    throw new StoreError("invalid", `${label} must be an integer base-unit string.`);
  }
  const n = BigInt(s);
  if (!allowZero && n <= ZERO) {
    throw new StoreError("invalid", `${label} must be greater than zero.`);
  }
  return n.toString();
}

export const sha256Hex = (input: string | Buffer) => createHash("sha256").update(input).digest("hex");

const PRIVATE_V4_RANGES: [number, number][] = [
  [0x00000000, 0x00ffffff], // 0.0.0.0/8
  [0x0a000000, 0x0affffff], // 10.0.0.0/8
  [0x64400000, 0x647fffff], // 100.64.0.0/10 CGNAT
  [0x7f000000, 0x7fffffff], // 127.0.0.0/8 loopback
  [0xa9fe0000, 0xa9feffff], // 169.254.0.0/16 link-local / cloud metadata
  [0xac100000, 0xac1fffff], // 172.16.0.0/12
  [0xc0a80000, 0xc0a8ffff], // 192.168.0.0/16
];

export function isPrivateOrReservedIp(ip: string): boolean {
  const clean = ip.replace(/^::ffff:/i, "");
  if (isIP(clean) === 4) {
    const num = clean.split(".").reduce((acc, oct) => (acc << 8) | Number(oct), 0) >>> 0;
    return PRIVATE_V4_RANGES.some(([lo, hi]) => num >= lo && num <= hi);
  }
  if (isIP(ip) === 6) {
    const low = ip.toLowerCase();
    return low === "::1" || low === "::" || low.startsWith("fc") || low.startsWith("fd") || low.startsWith("fe80:");
  }
  return true;
}

/** Strict HTTPS + SSRF validation for provider endpoints and facilitator URLs (no IP literals or internal hosts). */
export async function assertExternalHttpsUrl(rawUrl: string, skipDns = false): Promise<URL> {
  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    throw new StoreError("invalid", "URL is malformed.");
  }
  if (url.protocol !== "https:") {
    throw new StoreError("invalid", "Only HTTPS URLs are permitted.");
  }
  if (url.username || url.password) {
    throw new StoreError("invalid", "URLs containing credentials are forbidden.");
  }
  const host = url.hostname.toLowerCase().replace(/^\[|\]$/g, "");
  if (
    host === "localhost" ||
    host.endsWith(".local") ||
    host.endsWith(".internal") ||
    host.endsWith(".arpa") ||
    isIP(host) !== 0 ||
    /^\d+$/.test(host) ||
    /^0x[0-9a-f]+$/i.test(host)
  ) {
    throw new StoreError("forbidden", "Direct IP or internal hostnames are blocked by SSRF protection.");
  }
  if (!skipDns) {
    const addrs = await lookup(host, { all: true }).catch(() => null);
    if (!addrs?.length) {
      throw new StoreError("unavailable", "External hostname could not be resolved.");
    }
    if (addrs.some((a) => isPrivateOrReservedIp(a.address))) {
      throw new StoreError("forbidden", "Destination resolves to a private or reserved network address.");
    }
  }
  return url;
}

/** Contract exposed by Agent 01 (Uniswap & Unichain) for Agent 02 (Cross-Chain) and Execution UI. */
export interface UniswapServiceContract {
  unichainCapabilities(env: UnichainEnvironment): Promise<Capability[]>;
  quoteUnichainSwap(input: {
    environment: UnichainEnvironment;
    tokenIn: string;
    tokenOut: string;
    amountIn?: string;
    amountOut?: string;
    slippageBps: number;
    sender: string;
    recipient?: string;
  }): Promise<UniswapQuoteResult>;
}

/** Contract exposed by Agent 02 (Cross-Chain) for Intelligence/Execution. */
export interface CrossChainServiceContract {
  crossChainCapabilities(environment: "demo" | "testnet" | "mainnet"): Promise<Capability[]>;
  quoteCrossChainFunding(
    db: Database,
    userId: string,
    workspaceId: string,
    input: { objectiveId: string; amountUsdt0?: string; slippageBps?: number }
  ): Promise<CrossChainRouteQuote>;
}

/** Contract exposed by Agent 03 (ENS Trust) for Agent 04 (x402). */
export interface EnsTrustServiceContract {
  resolveProviderEns(ensName: string): Promise<EnsResolvedProvider>;
  getAuthorizedProviderPaymentDestination(
    db: Database,
    userId: string,
    workspaceId: string,
    providerId: string
  ): Promise<{
    providerId: string;
    ensName: string;
    endpoint: string;
    payTo: `0x${string}`;
    maxPriceUsdc: string;
    paymentNetwork: string | null;
    ensStatus: string;
  }>;
  verifySignedEvidence(
    envelope: SignedEvidenceEnvelope,
    expectedSigner: string
  ): Promise<{ valid: boolean; reason: string; contentHash: string }>;
}

/** Contract exposed by Agent 05 (HCS Audit) for Agent 06 (Agent Identity) and Audit UI. */
export interface HcsAuditServiceContract {
  hcsCapabilities(environment: "demo" | "testnet" | "mainnet"): Promise<Capability[]>;
  anchorAuditRecord(
    db: Database,
    userId: string,
    workspaceId: string,
    auditRecordId: string
  ): Promise<HcsAnchorReceipt>;
  submitCustomHcsMessage(
    network: "testnet" | "mainnet",
    topicId: string,
    payload: Record<string, unknown>
  ): Promise<HcsAnchorReceipt>;
}
