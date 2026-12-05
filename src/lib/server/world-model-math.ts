import "server-only";
import { createHash } from "node:crypto";
import { HEDERA_NETWORKS, UNICHAIN_PROTOCOL_CONTRACTS, USDT0_CONTRACTS } from "@/lib/networks";
import { parseExactBaseUnits } from "@/lib/server/contracts";
import { StoreError } from "@/lib/server/db";
import { canonicalJson } from "@/lib/server/store";
import type { BaseUnits, NetworkId } from "@/types/finance";
import type { AssetIdentity, QuantileSummary, WilsonInterval } from "@/types/world-model";

// Exact financial arithmetic & statistical estimators for the AXIOM 4.0 Financial World Model.
// Authoritative token quantities NEVER pass through floating-point numbers.

const ZERO = BigInt(0);
const BPS_DENOM = BigInt(10_000);

const KNOWN_ASSETS: Record<string, { symbol: string; decimals: number }> = {
  "hedera-testnet::HBAR": { symbol: "HBAR", decimals: 8 },
  [`hedera-testnet::${HEDERA_NETWORKS.testnet.usdcAsset.identifier}`]: { symbol: "USDC", decimals: 6 },
  "hedera-mainnet::HBAR": { symbol: "HBAR", decimals: 8 },
  [`hedera-mainnet::${HEDERA_NETWORKS.mainnet.usdcAsset.identifier}`]: { symbol: "USDC", decimals: 6 },
  [`hedera-mainnet::${USDT0_CONTRACTS.mainnet.hedera.tokenId}`]: { symbol: "USDT0", decimals: 6 },
  "unichain-sepolia::ETH": { symbol: "ETH", decimals: 18 },
  [`unichain-sepolia::${UNICHAIN_PROTOCOL_CONTRACTS["unichain-sepolia"].weth}`]: { symbol: "WETH", decimals: 18 },
  [`unichain-sepolia::${UNICHAIN_PROTOCOL_CONTRACTS["unichain-sepolia"].usdc}`]: { symbol: "USDC", decimals: 6 },
  "unichain-mainnet::ETH": { symbol: "ETH", decimals: 18 },
  [`unichain-mainnet::${UNICHAIN_PROTOCOL_CONTRACTS["unichain-mainnet"].weth}`]: { symbol: "WETH", decimals: 18 },
  [`unichain-mainnet::${UNICHAIN_PROTOCOL_CONTRACTS["unichain-mainnet"].usdc}`]: { symbol: "USDC", decimals: 6 },
  [`unichain-mainnet::${UNICHAIN_PROTOCOL_CONTRACTS["unichain-mainnet"].usdt0}`]: { symbol: "USDT0", decimals: 6 },
};

/** Resolves a verified AssetIdentity by (network, assetId) — rejects bare ambiguous symbols. */
export function resolveAssetIdentity(
  network: NetworkId,
  assetId: string,
  fallbackMeta?: { symbol: string; decimals: number }
): AssetIdentity {
  const cleanId = assetId.startsWith("0x") ? assetId.toLowerCase() : assetId.trim();
  if (!cleanId) throw new StoreError("invalid", "Asset identifier is required.");
  const key = `${network}::${cleanId}` as const;
  const known = KNOWN_ASSETS[key] ?? fallbackMeta;
  if (!known) {
    throw new StoreError("invalid", `Unrecognized asset ${cleanId} on ${network}; bare symbols are not permitted.`);
  }
  return { key, network, assetId: cleanId, symbol: known.symbol, decimals: known.decimals };
}

export function exactAdd(a: BaseUnits, b: BaseUnits): BaseUnits {
  return (BigInt(parseExactBaseUnits(a, "a", true)) + BigInt(parseExactBaseUnits(b, "b", true))).toString();
}

export function exactSubFloorZero(a: BaseUnits, b: BaseUnits): BaseUnits {
  const diff = BigInt(parseExactBaseUnits(a, "a", true)) - BigInt(parseExactBaseUnits(b, "b", true));
  return (diff > ZERO ? diff : ZERO).toString();
}

/** Propagates missing observations cleanly: null + x === null (never treats missing balances as zero). */
export function nullableAdd(a: BaseUnits | null, b: BaseUnits | null): BaseUnits | null {
  if (a === null || b === null) return null;
  return exactAdd(a, b);
}

export function nullableSubFloorZero(a: BaseUnits | null, b: BaseUnits): BaseUnits | null {
  if (a === null) return null;
  return exactSubFloorZero(a, b);
}

export function applyBpsFloor(amount: BaseUnits, bps: number): BaseUnits {
  if (!Number.isInteger(bps) || bps < 0 || bps > 10_000) {
    throw new StoreError("invalid", "Basis points must be an integer in [0, 10000].");
  }
  return ((BigInt(parseExactBaseUnits(amount, "amount", true)) * BigInt(bps)) / BPS_DENOM).toString();
}

export function applyBpsCeil(amount: BaseUnits, bps: number): BaseUnits {
  if (!Number.isInteger(bps) || bps < 0 || bps > 50_000) {
    throw new StoreError("invalid", "Basis points out of range.");
  }
  const num = BigInt(parseExactBaseUnits(amount, "amount", true)) * BigInt(bps);
  return ((num + BPS_DENOM - BigInt(1)) / BPS_DENOM).toString();
}

/** Converts integer base units across decimals cleanly with explicit floor rounding. */
export function rescaleDecimalsFloor(amount: BaseUnits, fromDecimals: number, toDecimals: number): BaseUnits {
  const val = BigInt(parseExactBaseUnits(amount, "amount", true));
  if (fromDecimals === toDecimals) return val.toString();
  if (toDecimals > fromDecimals) {
    return (val * BigInt(10) ** BigInt(toDecimals - fromDecimals)).toString();
  }
  return (val / BigInt(10) ** BigInt(fromDecimals - toDecimals)).toString();
}

export function worldRevisionHash(payload: unknown): string {
  return createHash("sha256").update(canonicalJson(payload)).digest("hex");
}

/**
 * Exact Wilson score interval for binomial proportion p = successes / trials.
 * Never fabricates a point estimate when trials === 0 (returns [0, 1] with pointEstimate: null).
 */
export function computeWilsonInterval(
  successes: number,
  trials: number,
  confidenceLevel: 0.9 | 0.95 | 0.99 = 0.95
): WilsonInterval {
  if (!Number.isInteger(successes) || !Number.isInteger(trials) || trials < 0 || successes < 0 || successes > trials) {
    throw new StoreError("invalid", "Invalid binomial counts for Wilson interval.");
  }
  if (trials === 0) {
    return { successes: 0, trials: 0, pointEstimate: null, lower: 0, upper: 1, confidenceLevel };
  }
  const z = confidenceLevel === 0.99 ? 2.5758293035489004 : confidenceLevel === 0.9 ? 1.6448536269514722 : 1.959963984540054;
  const z2 = z * z;
  const pHat = successes / trials;
  const denom = 1 + z2 / trials;
  const center = (pHat + z2 / (2 * trials)) / denom;
  const halfWidth = (z * Math.sqrt((pHat * (1 - pHat)) / trials + z2 / (4 * trials * trials))) / denom;
  return {
    successes,
    trials,
    pointEstimate: pHat,
    lower: Math.max(0, Math.min(1, center - halfWidth)),
    upper: Math.max(0, Math.min(1, center + halfWidth)),
    confidenceLevel,
  };
}

/** Deterministic type-7 linear-interpolated empirical quantiles; returns null if samples is empty. */
export function computeEmpiricalQuantiles(samples: number[], unit: string): QuantileSummary | null {
  const finite = samples.filter((v) => Number.isFinite(v)).sort((a, b) => a - b);
  if (finite.length === 0) return null;
  const q = (p: number) => {
    if (finite.length === 1) return finite[0];
    const idx = p * (finite.length - 1);
    const lo = Math.floor(idx);
    const hi = Math.ceil(idx);
    const w = idx - lo;
    return finite[lo] * (1 - w) + finite[hi] * w;
  };
  return {
    sampleSize: finite.length,
    min: finite[0],
    p10: q(0.1),
    p25: q(0.25),
    p50: q(0.5),
    p75: q(0.75),
    p90: q(0.9),
    max: finite[finite.length - 1],
    unit,
  };
}

/** Robust Median Absolute Deviation (MAD) outlier detector; requires >= 5 observations to flag anomalies. */
export function detectMadOutliers(values: number[], thresholdModifiedZ = 3.5): boolean[] {
  if (values.length < 5) return values.map(() => false);
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  const median = sorted.length % 2 === 0 ? (sorted[mid - 1] + sorted[mid]) / 2 : sorted[mid];
  const absDevs = values.map((v) => Math.abs(v - median)).sort((a, b) => a - b);
  const mad = absDevs.length % 2 === 0 ? (absDevs[mid - 1] + absDevs[mid]) / 2 : absDevs[mid];
  if (mad === 0) {
    return values.map((v) => v !== median);
  }
  return values.map((v) => (0.67448975 * Math.abs(v - median)) / mad > thresholdModifiedZ);
}

/** Exponential recency weights w_i = 2^(-ageHours / halfLifeHours), normalized to sum to 1. */
export function computeRecencyWeights(observedTimestampsMs: number[], nowMs: number, halfLifeHours = 72): number[] {
  if (observedTimestampsMs.length === 0) return [];
  const raw = observedTimestampsMs.map((ts) => {
    const ageHours = Math.max(0, (nowMs - ts) / 3_600_000);
    return Math.pow(2, -ageHours / halfLifeHours);
  });
  const sum = raw.reduce((a, b) => a + b, 0);
  return sum > 0 ? raw.map((w) => w / sum) : raw.map(() => 1 / raw.length);
}
