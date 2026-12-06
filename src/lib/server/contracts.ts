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
  [0x00000000, 0x00ffffff], // 0.0.0.0/8 ("This" network)
  [0x0a000000, 0x0affffff], // 10.0.0.0/8 RFC1918
  [0x64400000, 0x647fffff], // 100.64.0.0/10 CGNAT
  [0x7f000000, 0x7fffffff], // 127.0.0.0/8 loopback
  [0xa9fe0000, 0xa9feffff], // 169.254.0.0/16 link-local / cloud metadata
  [0xac100000, 0xac1fffff], // 172.16.0.0/12 RFC1918
  [0xc0000000, 0xc00000ff], // 192.0.0.0/24 IETF protocol assignments
  [0xc0000200, 0xc00002ff], // 192.0.2.0/24 TEST-NET-1
  [0xc0a80000, 0xc0a8ffff], // 192.168.0.0/16 RFC1918
  [0xc6120000, 0xc613ffff], // 198.18.0.0/15 benchmarking
  [0xc6336400, 0xc63364ff], // 198.51.100.0/24 TEST-NET-2
  [0xcb007100, 0xcb0071ff], // 203.0.113.0/24 TEST-NET-3
  [0xe0000000, 0xefffffff], // 224.0.0.0/4 multicast
  [0xf0000000, 0xffffffff], // 240.0.0.0/4 reserved / broadcast
];

function isPrivateOrReservedV4Int(num: number): boolean {
  const u = num >>> 0;
  return PRIVATE_V4_RANGES.some(([lo, hi]) => u >= lo && u <= hi);
}

function parseIpv4ToInt(ip: string): number | null {
  if (isIP(ip) !== 4) return null;
  return ip.split(".").reduce((acc, oct) => (acc << 8) | Number(oct), 0) >>> 0;
}

function parseIpv6ToBigInt(rawIp: string): bigint | null {
  const lower = rawIp.trim().toLowerCase();
  if (isIP(lower) !== 6) return null;

  let normalized = lower;
  if (normalized.includes(".")) {
    const lastColon = normalized.lastIndexOf(":");
    if (lastColon < 0) return null;
    const v4Part = normalized.slice(lastColon + 1);
    const v4Int = parseIpv4ToInt(v4Part);
    if (v4Int === null) return null;
    const hi = ((v4Int >>> 16) & 0xffff).toString(16);
    const lo = (v4Int & 0xffff).toString(16);
    normalized = `${normalized.slice(0, lastColon)}:${hi}:${lo}`;
  }

  const parts = normalized.split("::");
  if (parts.length > 2) return null;

  let groups: string[];
  if (parts.length === 2) {
    const left = parts[0] ? parts[0].split(":") : [];
    const right = parts[1] ? parts[1].split(":") : [];
    const missing = 8 - (left.length + right.length);
    if (missing < 1) return null;
    groups = [...left, ...Array<string>(missing).fill("0"), ...right];
  } else {
    groups = normalized.split(":");
    if (groups.length !== 8) return null;
  }

  let acc = BigInt(0);
  for (const g of groups) {
    if (!/^[0-9a-f]{1,4}$/.test(g)) return null;
    acc = (acc << BigInt(16)) | BigInt(parseInt(g, 16));
  }
  return acc;
}

export function isPrivateOrReservedIp(ip: string): boolean {
  const trimmed = ip.trim();
  const v4 = parseIpv4ToInt(trimmed);
  if (v4 !== null) {
    return isPrivateOrReservedV4Int(v4);
  }
  const v6 = parseIpv6ToBigInt(trimmed);
  if (v6 !== null) {
    if (v6 === BigInt(0) || v6 === BigInt(1)) return true; // ::/128, ::1/128
    const top96 = v6 >> BigInt(32);
    // ::ffff:0:0/96 (IPv4-mapped IPv6, e.g. ::ffff:7f00:1 / ::ffff:127.0.0.1)
    if (top96 === BigInt(0xffff)) {
      return isPrivateOrReservedV4Int(Number(v6 & BigInt(0xffffffff)));
    }
    // ::ffff:0:0:0/96 (IPv4-translated SIIT)
    if (top96 === BigInt("0xffff00000000")) {
      return isPrivateOrReservedV4Int(Number(v6 & BigInt(0xffffffff)));
    }
    // ::/96 (deprecated IPv4-compatible IPv6)
    if (top96 === BigInt(0)) {
      return isPrivateOrReservedV4Int(Number(v6 & BigInt(0xffffffff)));
    }
    // 64:ff9b::/96 (RFC 6052 NAT64 well-known prefix embeds IPv4 in low 32 bits)
    if (top96 === BigInt("0x0064ff9b0000000000000000")) {
      return isPrivateOrReservedV4Int(Number(v6 & BigInt(0xffffffff)));
    }
    // 64:ff9b:1::/48 (RFC 8215 NAT64 local-use prefix)
    if ((v6 >> BigInt(80)) === BigInt("0x0064ff9b0001")) return true;
    // fc00::/7 (Unique Local Addresses fc00:: - fdff:...)
    if ((v6 >> BigInt(121)) === BigInt(0x7e)) return true;
    // fe80::/10 (Link-Local fe80:: - febf:...)
    if ((v6 >> BigInt(118)) === BigInt(0x3fa)) return true;
    // fec0::/10 (Deprecated Site-Local fec0:: - feff:...)
    if ((v6 >> BigInt(118)) === BigInt(0x3fb)) return true;
    // ff00::/8 (Multicast)
    if ((v6 >> BigInt(120)) === BigInt(0xff)) return true;
    // 100::/64 (Discard-Only)
    if ((v6 >> BigInt(64)) === BigInt("0x0100000000000000")) return true;
    // 2001:db8::/32 (Documentation) and 2001::/32 (Teredo)
    const top32 = v6 >> BigInt(96);
    if (top32 === BigInt(0x20010db8) || top32 === BigInt(0x20010000)) return true;
    // 2002::/16 (6to4 embedding IPv4 in bits 80..111)
    if ((v6 >> BigInt(112)) === BigInt(0x2002)) {
      return isPrivateOrReservedV4Int(Number((v6 >> BigInt(80)) & BigInt(0xffffffff)));
    }
    return false;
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
  const host = url.hostname.toLowerCase().replace(/^\[|\]$/g, "").replace(/\.+$/, "");
  if (
    !host ||
    host === "localhost" ||
    host.endsWith(".localhost") ||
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
