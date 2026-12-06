import "server-only";
import { createHash } from "node:crypto";
import { parseExactBaseUnits } from "@/lib/server/contracts";
import {
  ALL_MEMBERS,
  StoreError,
  WRITERS,
  requireRole,
  requireUuid,
  transaction,
  type Database,
  type Tx,
} from "@/lib/server/db";
import {
  computeEmpiricalQuantiles,
  computeRecencyWeights,
  computeWilsonInterval,
  detectMadOutliers,
  resolveAssetIdentity,
} from "@/lib/server/world-model-math";
import type { BaseUnits, FinancialEnvironment, IsoTimestamp, NetworkId } from "@/types/finance";
import type {
  AdaptiveModelSnapshot,
  CalibratedEstimateRecord,
  CalibrationCohortSpec,
  CalibrationMetricKind,
  QuantileSummary,
  WilsonInterval,
} from "@/types/world-model";

export const MIN_CALIBRATION_SAMPLES = 8;
export const MIN_HELDOUT_TOTAL_SAMPLES = 12;

const DEFAULT_RECENCY_HALF_LIFE_HOURS = 72;
const MAX_CLOCK_SKEW_MS = 60_000;
const MAD_OUTLIER_THRESHOLD = 3.5;
const DEGRADATION_TOLERANCE_FACTOR = 1.05;
const ZERO_BI = BigInt(0);
const WEIGHT_SCALE_NUM = 1_000_000;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

type Row = Record<string, unknown>;

type QuarantineReasonCode =
  | "unreconciled_execution"
  | "environment_mismatch"
  | "timestamp_inversion"
  | "statistical_anomaly"
  | "missing_provenance"
  | "simulation_record";

const ALL_METRIC_KINDS: readonly CalibrationMetricKind[] = [
  "quote_to_fill_bps",
  "network_fee",
  "protocol_fee",
  "settlement_seconds",
  "provider_prediction_error",
  "failure_rate",
];

const METRIC_KIND_SET = new Set<CalibrationMetricKind>(ALL_METRIC_KINDS);
const VALID_ENVIRONMENTS = new Set<FinancialEnvironment>(["demo", "testnet", "mainnet"]);
const VALID_NETWORKS = new Set<NetworkId>([
  "hedera-testnet",
  "hedera-mainnet",
  "unichain-sepolia",
  "unichain-mainnet",
]);
const VALID_SIZE_BUCKETS = new Set<CalibrationCohortSpec["sizeBucket"]>(["small", "medium", "large"]);
const FAILED_OUTCOME_STATUSES = new Set(["failed", "reverted", "mismatch", "cancelled", "error", "timeout"]);
const SETTLED_OUTCOME_STATUSES = new Set(["settled", "confirmed", "success", "completed"]);

interface KnownAssetMeta {
  symbol: string;
  decimals: number;
}

interface ExecutionContext {
  executionId: string;
  status: string;
  strategyCategory: string | null;
  operationKind: string | null;
  network: NetworkId | null;
  assetId: string | null;
  amount: bigint | null;
  hasConfirmedOperation: boolean;
  hasVerifiedTerminalOperation: boolean;
  confirmedOperationNetworkMismatch: boolean;
  settlementAssetKey: string | null;
}

interface ExtractedMetricSample {
  observationId: string;
  observedMs: number;
  observedIso: IsoTimestamp;
  value: number;
  unit: string;
  baseUnitsAmount: bigint | null;
  assetKey: string | null;
  decimals: number | null;
  dedupKey: string | null;
  priority: number;
}

interface HeldOutEvaluation {
  evaluatedCount: number;
  candidateMaeOrBrier: number;
  baselineMaeOrBrier: number | null;
  improvedOrEqual: boolean;
}

interface PersistedCalibrationRow {
  id: string;
  cohortKey: string;
  metricKind: CalibrationMetricKind;
  version: number;
  status: CalibratedEstimateRecord["status"];
  sampleSize: number;
  minRequiredSamples: number;
  eligibleObservationIds: string[];
  quarantinedObservationIds: string[];
  parameters: Record<string, unknown>;
  heldOutMetrics: HeldOutEvaluation | null;
  assumptions: string[];
  limitations: string[];
  previousVersionId: string | null;
  calibratedAt: IsoTimestamp;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function toIsoTimestamp(value: unknown, label: string): IsoTimestamp {
  if (value instanceof Date) {
    const ms = value.getTime();
    if (!Number.isFinite(ms)) throw new StoreError("invalid", `Invalid ${label} timestamp.`);
    return value.toISOString();
  }
  if (typeof value === "string") {
    const ms = Date.parse(value);
    if (!Number.isFinite(ms)) throw new StoreError("invalid", `Invalid ${label} timestamp.`);
    return new Date(ms).toISOString();
  }
  throw new StoreError("invalid", `Invalid ${label} timestamp.`);
}

function parseTimestampMsSafe(value: unknown): number | null {
  if (value instanceof Date) {
    const ms = value.getTime();
    return Number.isFinite(ms) ? ms : null;
  }
  if (typeof value === "string") {
    const ms = Date.parse(value);
    return Number.isFinite(ms) ? ms : null;
  }
  return null;
}

function networkMatchesEnvironment(network: NetworkId, environment: FinancialEnvironment): boolean {
  const isMainnet = network === "hedera-mainnet" || network === "unichain-mainnet";
  return isMainnet === (environment === "mainnet");
}

function cleanCohortSegment(raw: string, fallback: string): string {
  const normalized = raw.trim().toLowerCase().replace(/[|\s]+/g, "_");
  return normalized || fallback;
}

/** Builds a deterministic, environment-isolated cohort key matching the DB 3..320 char constraint. */
export function buildCohortKey(spec: CalibrationCohortSpec): string {
  if (!VALID_ENVIRONMENTS.has(spec.environment)) {
    throw new StoreError("invalid", `Invalid cohort environment: ${String(spec.environment)}.`);
  }
  if (!VALID_NETWORKS.has(spec.network)) {
    throw new StoreError("invalid", `Invalid cohort network: ${String(spec.network)}.`);
  }
  if (!VALID_SIZE_BUCKETS.has(spec.sizeBucket)) {
    throw new StoreError("invalid", `Invalid cohort sizeBucket: ${String(spec.sizeBucket)}.`);
  }
  const key = [
    spec.environment,
    spec.network,
    cleanCohortSegment(spec.protocol, "default"),
    cleanCohortSegment(spec.routeKind, "unknown"),
    cleanCohortSegment(spec.assetPair, "native"),
    spec.sizeBucket,
    cleanCohortSegment(spec.regime, "normal"),
  ].join("|");

  if (key.length <= 320) return key;
  const digest = createHash("sha256").update(key).digest("hex").slice(0, 16);
  return `${key.slice(0, 303)}|${digest}`;
}

function parseOptionalBigIntUnits(raw: unknown): bigint | null {
  if (raw === null || raw === undefined) return null;
  try {
    return BigInt(parseExactBaseUnits(raw, "base_units", true));
  } catch {
    return null;
  }
}

function bigIntBaseUnitsToDisplayNumber(amount: bigint, decimals: number): number {
  const safeDecimals = Math.min(Math.max(Math.trunc(decimals), 0), 18);
  if (safeDecimals === 0) return Number(amount);
  const scale = BigInt(10) ** BigInt(safeDecimals);
  const whole = amount / scale;
  const rem = amount % scale;
  const fracPrecision = BigInt(1_000_000_000);
  const scaledFrac = (rem * fracPrecision) / scale;
  return Number(whole) + Number(scaledFrac) / 1_000_000_000;
}

function computeWeightedBigIntUnits(amounts: bigint[], weights: number[]): BaseUnits {
  let weightedSum = ZERO_BI;
  let weightTotal = ZERO_BI;
  for (let i = 0; i < amounts.length; i += 1) {
    const intWeight = BigInt(Math.max(1, Math.round(weights[i] * WEIGHT_SCALE_NUM)));
    weightedSum += amounts[i] * intWeight;
    weightTotal += intWeight;
  }
  if (weightTotal === ZERO_BI) return "0";
  return (weightedSum / weightTotal).toString();
}

function resolveAssetSafe(
  network: NetworkId,
  rawAssetId: string,
  knownAssets: Map<string, KnownAssetMeta>
): { key: string; symbol: string; decimals: number } {
  const trimmed = rawAssetId.trim();
  const cleanId = trimmed.startsWith("0x") || trimmed.startsWith("0X") ? trimmed.toLowerCase() : trimmed;
  const fallback = knownAssets.get(`${network}::${cleanId}`);
  try {
    const resolved = resolveAssetIdentity(network, cleanId, fallback);
    return { key: resolved.key, symbol: resolved.symbol, decimals: resolved.decimals };
  } catch {
    const defaultDecimals = cleanId === "HBAR" ? 8 : cleanId === "ETH" ? 18 : 6;
    return {
      key: `${network}::${cleanId || "native"}`,
      symbol: cleanId || "NATIVE",
      decimals: fallback?.decimals ?? defaultDecimals,
    };
  }
}

function inferSizeBucket(
  amount: bigint | null,
  decimals: number,
  explicitBucket: unknown
): CalibrationCohortSpec["sizeBucket"] {
  if (typeof explicitBucket === "string" && VALID_SIZE_BUCKETS.has(explicitBucket as CalibrationCohortSpec["sizeBucket"])) {
    return explicitBucket as CalibrationCohortSpec["sizeBucket"];
  }
  if (amount === null) return "small";
  const safeDecimals = Math.min(Math.max(Math.trunc(decimals), 0), 18);
  const scale = BigInt(10) ** BigInt(safeDecimals);
  if (safeDecimals >= 18) {
    if (amount < scale) return "small";
    if (amount < BigInt(25) * scale) return "medium";
    return "large";
  }
  if (safeDecimals === 8) {
    if (amount < BigInt(1_000) * scale) return "small";
    if (amount < BigInt(100_000) * scale) return "medium";
    return "large";
  }
  if (amount < BigInt(100) * scale) return "small";
  if (amount < BigInt(10_000) * scale) return "medium";
  return "large";
}

function extractCohortSpec(
  obsRow: Row,
  execCtx: ExecutionContext | null,
  environment: FinancialEnvironment,
  settlementNetwork: NetworkId,
  knownAssets: Map<string, KnownAssetMeta>
): CalibrationCohortSpec {
  const detail = isPlainObject(obsRow.detail) ? obsRow.detail : {};
  const rowNetwork = typeof obsRow.network === "string" && VALID_NETWORKS.has(obsRow.network as NetworkId)
    ? (obsRow.network as NetworkId)
    : null;
  const detailNetwork = typeof detail.network === "string" && VALID_NETWORKS.has(detail.network as NetworkId)
    ? (detail.network as NetworkId)
    : null;
  const network = rowNetwork ?? detailNetwork ?? execCtx?.network ?? settlementNetwork;

  const routeKind =
    (typeof detail.routeKind === "string" && detail.routeKind.trim()) ||
    (typeof detail.operationKind === "string" && detail.operationKind.trim()) ||
    (typeof detail.routeCategory === "string" && detail.routeCategory.trim()) ||
    execCtx?.operationKind ||
    execCtx?.strategyCategory ||
    String(obsRow.kind ?? "unknown");

  let protocol =
    (typeof detail.protocol === "string" && detail.protocol.trim()) ||
    (detail.kind === "uniswap_execution_outcome" || routeKind === "uniswap-swap" ? "uniswap" : "") ||
    (routeKind === "local-swap" || typeof detail.router === "string" ? "saucerswap" : "") ||
    (routeKind === "cross-chain-transfer" ? "usdt0-oft-v2" : "");
  if (!protocol) {
    protocol = obsRow.provider_id ? `provider_${String(obsRow.provider_id).slice(0, 8)}` : "default";
  }

  let assetPair = "";
  let bucketDecimals = 6;
  const rowAssetId = typeof obsRow.asset_id === "string" && obsRow.asset_id.trim() ? obsRow.asset_id.trim() : null;

  if (typeof detail.assetPair === "string" && detail.assetPair.trim()) {
    assetPair = detail.assetPair.trim();
    if (rowAssetId) {
      bucketDecimals = resolveAssetSafe(network, rowAssetId, knownAssets).decimals;
    }
  } else if (typeof detail.inputAsset === "string" && typeof detail.outputAsset === "string") {
    const inNet =
      typeof detail.inputNetwork === "string" && VALID_NETWORKS.has(detail.inputNetwork as NetworkId)
        ? (detail.inputNetwork as NetworkId)
        : network;
    const outNet =
      typeof detail.outputNetwork === "string" && VALID_NETWORKS.has(detail.outputNetwork as NetworkId)
        ? (detail.outputNetwork as NetworkId)
        : network;
    const inAsset = resolveAssetSafe(inNet, detail.inputAsset, knownAssets);
    const outAsset = resolveAssetSafe(outNet, detail.outputAsset, knownAssets);
    assetPair = `${inAsset.key}->${outAsset.key}`;
    bucketDecimals = outAsset.decimals;
  } else if (rowAssetId) {
    const resolved = resolveAssetSafe(network, rowAssetId, knownAssets);
    bucketDecimals = resolved.decimals;
    if (execCtx?.settlementAssetKey && execCtx.settlementAssetKey !== resolved.key && obsRow.kind === "execution_cost") {
      assetPair = execCtx.settlementAssetKey;
    } else if (execCtx?.assetId && execCtx.network && `${execCtx.network}::${execCtx.assetId}` !== resolved.key) {
      const src = resolveAssetSafe(execCtx.network, execCtx.assetId, knownAssets);
      assetPair = `${src.key}->${resolved.key}`;
    } else {
      assetPair = resolved.key;
    }
  } else if (execCtx?.settlementAssetKey) {
    assetPair = execCtx.settlementAssetKey;
  } else if (execCtx?.assetId && execCtx.network) {
    const resolved = resolveAssetSafe(execCtx.network, execCtx.assetId, knownAssets);
    assetPair = resolved.key;
    bucketDecimals = resolved.decimals;
  } else if (obsRow.provider_id) {
    assetPair = `provider::${String(obsRow.provider_id)}`;
  } else {
    assetPair = `${network}::native`;
  }

  const refAmount =
    parseOptionalBigIntUnits(obsRow.estimated_amount) ??
    parseOptionalBigIntUnits(obsRow.observed_amount) ??
    execCtx?.amount ??
    null;
  const sizeBucket = inferSizeBucket(refAmount, bucketDecimals, detail.sizeBucket);
  const regime = typeof detail.regime === "string" && detail.regime.trim() ? detail.regime.trim() : "normal";

  return {
    environment,
    network,
    protocol,
    routeKind,
    assetPair,
    sizeBucket,
    regime,
  };
}

function evaluateObservationQuarantine(
  obsRow: Row,
  execCtx: ExecutionContext | null,
  environment: FinancialEnvironment,
  nowMs: number
): { quarantined: false } | { quarantined: true; reasonCode: QuarantineReasonCode; detail: Record<string, unknown> } {
  const detail = isPlainObject(obsRow.detail) ? obsRow.detail : {};
  const reasons: string[] = [];

  if (detail.simulation === true || detail.simulated === true || detail.isSimulation === true) {
    reasons.push("simulation_record");
  }

  const rowNetwork = typeof obsRow.network === "string" ? obsRow.network.trim() : null;
  const detailNetwork = typeof detail.network === "string" ? detail.network.trim() : null;
  const detailEnv = typeof detail.environment === "string" ? detail.environment.trim().toLowerCase() : null;

  const hasNetworkMismatch =
    (rowNetwork !== null && (!VALID_NETWORKS.has(rowNetwork as NetworkId) || !networkMatchesEnvironment(rowNetwork as NetworkId, environment))) ||
    (detailNetwork !== null && (!VALID_NETWORKS.has(detailNetwork as NetworkId) || !networkMatchesEnvironment(detailNetwork as NetworkId, environment))) ||
    (rowNetwork !== null && detailNetwork !== null && rowNetwork !== detailNetwork) ||
    (detailEnv !== null && detailEnv !== environment) ||
    Boolean(execCtx?.confirmedOperationNetworkMismatch);

  if (hasNetworkMismatch) {
    reasons.push("environment_mismatch");
  }

  const observedMs = parseTimestampMsSafe(obsRow.observed_at);
  const createdMs = parseTimestampMsSafe(obsRow.created_at);
  const hasTimestampInversion =
    observedMs === null ||
    createdMs === null ||
    observedMs > createdMs + MAX_CLOCK_SKEW_MS ||
    observedMs > nowMs + MAX_CLOCK_SKEW_MS;

  if (hasTimestampInversion) {
    reasons.push("timestamp_inversion");
  }

  const executionId = typeof obsRow.execution_id === "string" ? obsRow.execution_id : null;
  if (
    executionId !== null &&
    (!execCtx || (!execCtx.hasConfirmedOperation && !execCtx.hasVerifiedTerminalOperation))
  ) {
    reasons.push("unreconciled_execution");
  }

  const source = typeof obsRow.source === "string" ? obsRow.source : "";
  const verification = typeof obsRow.verification === "string" ? obsRow.verification : "";
  const missingProvenance =
    verification !== "verified" ||
    source === "user" ||
    !source ||
    (obsRow.kind === "evidence_reliability" && !obsRow.provider_id);

  if (missingProvenance) {
    reasons.push("missing_provenance");
  }

  if (reasons.length === 0) {
    return { quarantined: false };
  }

  return {
    quarantined: true,
    reasonCode: reasons[0] as QuarantineReasonCode,
    detail: {
      reasons,
      source: source || null,
      verification: verification || null,
      network: rowNetwork,
      environment,
      executionId,
    },
  };
}

function isFailedExecutionObservation(obsRow: Row, execCtx: ExecutionContext | null): boolean {
  const detail = isPlainObject(obsRow.detail) ? obsRow.detail : {};
  if (detail.failed === true) return true;
  if (detail.success === false) return true;
  if (typeof detail.status === "string" && FAILED_OUTCOME_STATUSES.has(detail.status.trim().toLowerCase())) {
    return true;
  }
  if (execCtx && (execCtx.status === "failed" || execCtx.status === "cancelled")) {
    return true;
  }
  return false;
}

function extractFailureIndicator(obsRow: Row, execCtx: ExecutionContext | null): number | null {
  const detail = isPlainObject(obsRow.detail) ? obsRow.detail : {};
  if (typeof detail.failed === "boolean") return detail.failed ? 1 : 0;
  if (typeof detail.success === "boolean") return detail.success ? 0 : 1;
  if (typeof detail.status === "string") {
    const s = detail.status.trim().toLowerCase();
    if (FAILED_OUTCOME_STATUSES.has(s)) return 1;
    if (SETTLED_OUTCOME_STATUSES.has(s)) return 0;
  }
  if (execCtx?.status === "failed" || execCtx?.status === "cancelled") return 1;
  if (execCtx?.status === "settled") return 0;

  const est = parseOptionalBigIntUnits(obsRow.estimated_amount);
  const obs = parseOptionalBigIntUnits(obsRow.observed_amount);
  if (est !== null && obs !== null && est > ZERO_BI && obs === ZERO_BI) return 1;
  if (obsRow.kind === "settlement_outcome" || obsRow.kind === "quote_to_fill") return 0;
  return null;
}

function extractMetricSample(
  obsRow: Row,
  execCtx: ExecutionContext | null,
  metricKind: CalibrationMetricKind,
  settlementNetwork: NetworkId,
  knownAssets: Map<string, KnownAssetMeta>
): ExtractedMetricSample | null {
  const id = String(obsRow.id);
  const observedMs = parseTimestampMsSafe(obsRow.observed_at);
  if (observedMs === null) return null;
  const observedIso = new Date(observedMs).toISOString();
  const detail = isPlainObject(obsRow.detail) ? obsRow.detail : {};
  const kind = String(obsRow.kind ?? "");
  const explicitMetric = typeof detail.metricKind === "string" ? detail.metricKind.trim() : null;
  const network =
    typeof obsRow.network === "string" && VALID_NETWORKS.has(obsRow.network as NetworkId)
      ? (obsRow.network as NetworkId)
      : execCtx?.network ?? settlementNetwork;

  if (metricKind === "failure_rate") {
    const eligibleKind =
      kind === "settlement_outcome" ||
      kind === "quote_to_fill" ||
      kind === "delivery_time" ||
      kind === "execution_cost" ||
      (kind === "model_calibration" &&
        (explicitMetric === "failure_rate" ||
          typeof detail.failed === "boolean" ||
          typeof detail.success === "boolean" ||
          typeof detail.status === "string"));
    if (!eligibleKind) return null;
    const failed = extractFailureIndicator(obsRow, execCtx);
    if (failed === null) return null;
    const execId = typeof obsRow.execution_id === "string" ? obsRow.execution_id : null;
    return {
      observationId: id,
      observedMs,
      observedIso,
      value: failed,
      unit: "probability",
      baseUnitsAmount: null,
      assetKey: null,
      decimals: null,
      dedupKey: execId ? `exec:${execId}` : null,
      priority: kind === "settlement_outcome" ? 3 : kind === "quote_to_fill" ? 2 : 1,
    };
  }

  const isFailed = isFailedExecutionObservation(obsRow, execCtx);

  if (metricKind === "quote_to_fill_bps") {
    if (explicitMetric && explicitMetric !== "quote_to_fill_bps") return null;
    if (isFailed && explicitMetric !== "quote_to_fill_bps") return null;
    if (kind !== "quote_to_fill" && kind !== "settlement_outcome" && kind !== "model_calibration") return null;
    if (typeof detail.quoteToFillBps === "number" && Number.isFinite(detail.quoteToFillBps)) {
      return {
        observationId: id,
        observedMs,
        observedIso,
        value: detail.quoteToFillBps,
        unit: "bps",
        baseUnitsAmount: null,
        assetKey: null,
        decimals: null,
        dedupKey: null,
        priority: 1,
      };
    }
    const est = parseOptionalBigIntUnits(obsRow.estimated_amount);
    const obs = parseOptionalBigIntUnits(obsRow.observed_amount);
    if (est !== null && obs !== null && est > ZERO_BI) {
      const scaledBps = ((est - obs) * BigInt(10_000_000)) / est;
      return {
        observationId: id,
        observedMs,
        observedIso,
        value: Number(scaledBps) / 1000,
        unit: "bps",
        baseUnitsAmount: null,
        assetKey: null,
        decimals: null,
        dedupKey: null,
        priority: 1,
      };
    }
    return null;
  }

  if (metricKind === "network_fee") {
    if (explicitMetric && explicitMetric !== "network_fee") return null;
    const feeKind = typeof detail.feeKind === "string" ? detail.feeKind.trim().toLowerCase() : null;
    const allowed =
      (kind === "execution_cost" && feeKind !== "protocol") ||
      (kind === "model_calibration" && (explicitMetric === "network_fee" || detail.networkFeeBaseUnits !== undefined));
    if (!allowed) return null;

    const rawFee = parseOptionalBigIntUnits(detail.networkFeeBaseUnits ?? obsRow.observed_amount);
    if (rawFee === null) return null;
    const rawAsset =
      (typeof detail.networkFeeAssetId === "string" && detail.networkFeeAssetId.trim()) ||
      (typeof obsRow.asset_id === "string" && obsRow.asset_id.trim()) ||
      (network.startsWith("hedera-") ? "HBAR" : "ETH");
    const asset = resolveAssetSafe(network, rawAsset, knownAssets);
    return {
      observationId: id,
      observedMs,
      observedIso,
      value: bigIntBaseUnitsToDisplayNumber(rawFee, asset.decimals),
      unit: asset.symbol,
      baseUnitsAmount: rawFee,
      assetKey: asset.key,
      decimals: asset.decimals,
      dedupKey: null,
      priority: 1,
    };
  }

  if (metricKind === "protocol_fee") {
    if (explicitMetric && explicitMetric !== "protocol_fee") return null;
    const feeKind = typeof detail.feeKind === "string" ? detail.feeKind.trim().toLowerCase() : null;
    const allowed =
      (kind === "execution_cost" && (feeKind === "protocol" || detail.protocolFeeBaseUnits !== undefined || detail.protocolFeeBps !== undefined)) ||
      (kind === "model_calibration" && (explicitMetric === "protocol_fee" || detail.protocolFeeBaseUnits !== undefined || detail.protocolFeeBps !== undefined));
    if (!allowed) return null;

    const rawFee = parseOptionalBigIntUnits(detail.protocolFeeBaseUnits ?? (feeKind === "protocol" ? obsRow.observed_amount : null));
    if (rawFee !== null) {
      const rawAsset =
        (typeof detail.protocolFeeAssetId === "string" && detail.protocolFeeAssetId.trim()) ||
        (typeof obsRow.asset_id === "string" && obsRow.asset_id.trim()) ||
        "USDC";
      const asset = resolveAssetSafe(network, rawAsset, knownAssets);
      return {
        observationId: id,
        observedMs,
        observedIso,
        value: bigIntBaseUnitsToDisplayNumber(rawFee, asset.decimals),
        unit: asset.symbol,
        baseUnitsAmount: rawFee,
        assetKey: asset.key,
        decimals: asset.decimals,
        dedupKey: null,
        priority: 1,
      };
    }
    if (typeof detail.protocolFeeBps === "number" && Number.isFinite(detail.protocolFeeBps)) {
      return {
        observationId: id,
        observedMs,
        observedIso,
        value: detail.protocolFeeBps,
        unit: "bps",
        baseUnitsAmount: null,
        assetKey: null,
        decimals: null,
        dedupKey: null,
        priority: 1,
      };
    }
    return null;
  }

  if (metricKind === "settlement_seconds") {
    if (explicitMetric && explicitMetric !== "settlement_seconds") return null;
    if (isFailed && explicitMetric !== "settlement_seconds") return null;
    if (kind !== "delivery_time" && kind !== "model_calibration" && obsRow.observed_seconds === null) return null;
    const secs =
      typeof obsRow.observed_seconds === "number" && Number.isFinite(obsRow.observed_seconds)
        ? obsRow.observed_seconds
        : typeof detail.observedSeconds === "number" && Number.isFinite(detail.observedSeconds)
          ? detail.observedSeconds
          : typeof detail.settlementSeconds === "number" && Number.isFinite(detail.settlementSeconds)
            ? detail.settlementSeconds
            : null;
    if (secs === null || secs < 0) return null;
    return {
      observationId: id,
      observedMs,
      observedIso,
      value: secs,
      unit: "seconds",
      baseUnitsAmount: null,
      assetKey: null,
      decimals: null,
      dedupKey: null,
      priority: 1,
    };
  }

  // provider_prediction_error
  if (explicitMetric && explicitMetric !== "provider_prediction_error") return null;
  if (kind !== "evidence_reliability" && !(kind === "model_calibration" && (explicitMetric === "provider_prediction_error" || obsRow.provider_id !== null))) {
    return null;
  }
  const errBps = detail.predictionErrorBps ?? detail.errorBps;
  if (typeof errBps === "number" && Number.isFinite(errBps)) {
    return {
      observationId: id,
      observedMs,
      observedIso,
      value: Math.abs(errBps),
      unit: "bps",
      baseUnitsAmount: null,
      assetKey: null,
      decimals: null,
      dedupKey: null,
      priority: 1,
    };
  }
  const est = parseOptionalBigIntUnits(obsRow.estimated_amount);
  const obs = parseOptionalBigIntUnits(obsRow.observed_amount);
  if (est !== null && obs !== null) {
    if (obs > ZERO_BI) {
      const absDiff = est >= obs ? est - obs : obs - est;
      const scaledErr = (absDiff * BigInt(10_000_000)) / obs;
      return {
        observationId: id,
        observedMs,
        observedIso,
        value: Number(scaledErr) / 1000,
        unit: "bps",
        baseUnitsAmount: null,
        assetKey: null,
        decimals: null,
        dedupKey: null,
        priority: 1,
      };
    }
    if (est === ZERO_BI) {
      return {
        observationId: id,
        observedMs,
        observedIso,
        value: 0,
        unit: "bps",
        baseUnitsAmount: null,
        assetKey: null,
        decimals: null,
        dedupKey: null,
        priority: 1,
      };
    }
  }
  const acc =
    typeof detail.accurate === "boolean"
      ? detail.accurate
      : typeof detail.isAccurate === "boolean"
        ? detail.isAccurate
        : null;
  if (acc !== null) {
    return {
      observationId: id,
      observedMs,
      observedIso,
      value: acc ? 0 : 10_000,
      unit: "bps",
      baseUnitsAmount: null,
      assetKey: null,
      decimals: null,
      dedupKey: null,
      priority: 1,
    };
  }
  return null;
}

function rowToPersistedCalibration(row: Row): PersistedCalibrationRow {
  const parameters = isPlainObject(row.parameters) ? row.parameters : {};
  const heldOut = isPlainObject(row.held_out_metrics)
    ? (row.held_out_metrics as unknown as HeldOutEvaluation)
    : null;
  return {
    id: String(row.id),
    cohortKey: String(row.cohort_key),
    metricKind: String(row.metric_kind) as CalibrationMetricKind,
    version: Number(row.version),
    status: String(row.status) as CalibratedEstimateRecord["status"],
    sampleSize: Number(row.sample_size),
    minRequiredSamples: Number(row.min_required_samples),
    eligibleObservationIds: Array.isArray(row.eligible_observation_ids)
      ? row.eligible_observation_ids.map(String)
      : [],
    quarantinedObservationIds: Array.isArray(row.quarantined_observation_ids)
      ? row.quarantined_observation_ids.map(String)
      : [],
    parameters,
    heldOutMetrics: heldOut,
    assumptions: Array.isArray(row.assumptions) ? row.assumptions.map(String) : [],
    limitations: Array.isArray(row.limitations) ? row.limitations.map(String) : [],
    previousVersionId: row.previous_version_id ? String(row.previous_version_id) : null,
    calibratedAt: toIsoTimestamp(row.calibrated_at, "calibrated_at"),
  };
}

function toCalibratedEstimateRecord(row: PersistedCalibrationRow): CalibratedEstimateRecord {
  const params = row.parameters;
  const pointEstimate = typeof params.pointEstimate === "number" && Number.isFinite(params.pointEstimate) ? params.pointEstimate : null;
  const lowerBound = typeof params.lowerBound === "number" && Number.isFinite(params.lowerBound) ? params.lowerBound : null;
  const upperBound = typeof params.upperBound === "number" && Number.isFinite(params.upperBound) ? params.upperBound : null;
  const recencyHalfLifeHours =
    typeof params.recencyHalfLifeHours === "number" && Number.isFinite(params.recencyHalfLifeHours)
      ? params.recencyHalfLifeHours
      : null;
  const quantiles = isPlainObject(params.quantiles) ? (params.quantiles as unknown as QuantileSummary) : null;
  const wilson = isPlainObject(params.wilson) ? (params.wilson as unknown as WilsonInterval) : null;

  return {
    calibrationId: row.id,
    cohortKey: row.cohortKey,
    metricKind: row.metricKind,
    version: row.version,
    status: row.status,
    sampleSize: row.sampleSize,
    minRequiredSamples: row.minRequiredSamples,
    quarantinedCount: row.quarantinedObservationIds.length,
    recencyHalfLifeHours,
    pointEstimate,
    lowerBound,
    upperBound,
    quantiles,
    wilson,
    heldOutEvaluation: row.heldOutMetrics,
    assumptions: row.assumptions,
    limitations: row.limitations,
    calibratedAt: row.calibratedAt,
  };
}

function weightedMean(values: number[], weights: number[]): number {
  let sum = 0;
  for (let i = 0; i < values.length; i += 1) {
    sum += values[i] * weights[i];
  }
  return sum;
}

function evaluateErrorOnSlice(metricKind: CalibrationMetricKind, prediction: number, slice: ExtractedMetricSample[]): number {
  let total = 0;
  for (const item of slice) {
    const diff = prediction - item.value;
    total += metricKind === "failure_rate" ? diff * diff : Math.abs(diff);
  }
  return total / slice.length;
}

function computeModelStatistics(
  metricKind: CalibrationMetricKind,
  samples: ExtractedMetricSample[],
  nowMs: number,
  halfLifeHours: number
): {
  pointEstimate: number;
  lowerBound: number;
  upperBound: number;
  quantiles: QuantileSummary | null;
  wilson: WilsonInterval | null;
  pointEstimateBaseUnits: BaseUnits | null;
  assetKey: string | null;
  unit: string;
} {
  if (metricKind === "failure_rate") {
    const trials = samples.length;
    const failures = samples.reduce((acc, s) => acc + (s.value >= 0.5 ? 1 : 0), 0);
    const wilson = computeWilsonInterval(failures, trials, 0.95);
    return {
      pointEstimate: wilson.pointEstimate ?? 0,
      lowerBound: wilson.lower,
      upperBound: wilson.upper,
      quantiles: null,
      wilson,
      pointEstimateBaseUnits: null,
      assetKey: null,
      unit: "probability",
    };
  }

  const values = samples.map((s) => s.value);
  const timestamps = samples.map((s) => s.observedMs);
  const unit = samples[0]?.unit ?? "units";
  const quantiles = computeEmpiricalQuantiles(values, unit);
  const weights = computeRecencyWeights(timestamps, nowMs, halfLifeHours);
  const pointEstimate = weightedMean(values, weights);

  let pointEstimateBaseUnits: BaseUnits | null = null;
  let assetKey: string | null = null;
  if (samples.every((s) => s.baseUnitsAmount !== null)) {
    pointEstimateBaseUnits = computeWeightedBigIntUnits(
      samples.map((s) => s.baseUnitsAmount as bigint),
      weights
    );
    assetKey = samples[0]?.assetKey ?? null;
  }

  return {
    pointEstimate,
    lowerBound: quantiles ? quantiles.p10 : pointEstimate,
    upperBound: quantiles ? quantiles.p90 : pointEstimate,
    quantiles,
    wilson: null,
    pointEstimateBaseUnits,
    assetKey,
    unit,
  };
}

function sameIdList(a: string[], b: string[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

async function persistQuarantineRecords(
  tx: Tx,
  workspaceId: string,
  environment: FinancialEnvironment,
  records: Array<{ observationId: string; reasonCode: QuarantineReasonCode; detail: Record<string, unknown> }>,
  nowIso: IsoTimestamp
): Promise<void> {
  for (const rec of records) {
    await tx.query(
      `insert into observation_quarantine (workspace_id, observation_id, environment, reason_code, detail, quarantined_at)
       values ($1, $2, $3, $4, $5::jsonb, $6)
       on conflict (workspace_id, observation_id) do nothing`,
      [workspaceId, rec.observationId, environment, rec.reasonCode, JSON.stringify(rec.detail), nowIso]
    );
  }
}

async function insertCalibrationRow(
  tx: Tx,
  input: {
    workspaceId: string;
    environment: FinancialEnvironment;
    cohortKey: string;
    metricKind: CalibrationMetricKind;
    version: number;
    status: CalibratedEstimateRecord["status"];
    sampleSize: number;
    minRequiredSamples: number;
    eligibleObservationIds: string[];
    quarantinedObservationIds: string[];
    parameters: Record<string, unknown>;
    heldOutMetrics: HeldOutEvaluation | null;
    assumptions: string[];
    limitations: string[];
    previousVersionId: string | null;
    calibratedAt: IsoTimestamp;
  }
): Promise<PersistedCalibrationRow> {
  const { rows } = await tx.query<Row>(
    `insert into world_model_calibrations (
       workspace_id, environment, cohort_key, metric_kind, version, status,
       sample_size, min_required_samples, eligible_observation_ids, quarantined_observation_ids,
       parameters, held_out_metrics, assumptions, limitations, previous_version_id, calibrated_at
     )
     values ($1, $2, $3, $4, $5, $6, $7, $8, $9::uuid[], $10::uuid[], $11::jsonb, $12::jsonb, $13::jsonb, $14::jsonb, $15, $16)
     returning *`,
    [
      input.workspaceId,
      input.environment,
      input.cohortKey,
      input.metricKind,
      input.version,
      input.status,
      input.sampleSize,
      input.minRequiredSamples,
      input.eligibleObservationIds,
      input.quarantinedObservationIds,
      JSON.stringify(input.parameters),
      input.heldOutMetrics ? JSON.stringify(input.heldOutMetrics) : null,
      JSON.stringify(input.assumptions),
      JSON.stringify(input.limitations),
      input.previousVersionId,
      input.calibratedAt,
    ]
  );
  return rowToPersistedCalibration(rows[0]);
}

function buildSnapshotFromRows(
  workspaceId: string,
  environment: FinancialEnvironment,
  evaluatedAt: IsoTimestamp,
  rows: PersistedCalibrationRow[],
  quarantinedObservationCount: number,
  extraLimitations: string[] = []
): AdaptiveModelSnapshot {
  const byGroup = new Map<string, PersistedCalibrationRow[]>();
  for (const row of rows) {
    const key = `${row.cohortKey}::${row.metricKind}`;
    const list = byGroup.get(key) ?? [];
    list.push(row);
    byGroup.set(key, list);
  }

  const activeCalibrations: CalibratedEstimateRecord[] = [];
  const calibrationVersionMap: Record<string, number> = {};
  const limitations = [...extraLimitations];

  if (environment === "demo") {
    limitations.push("Workspace is in demo environment; calibrations reflect demo/test observations only.");
  }

  const sortedKeys = Array.from(byGroup.keys()).sort();
  for (const groupKey of sortedKeys) {
    const groupRows = (byGroup.get(groupKey) ?? []).sort((a, b) => b.version - a.version);
    const active = groupRows.find((r) => r.status === "active");
    const latest = groupRows[0];
    const selected = active ?? (latest?.status === "insufficient_data" ? latest : undefined);
    if (!selected) continue;

    if (latest && latest.status === "rejected_degraded" && active && !extraLimitations.some((l) => l.includes(groupKey))) {
      limitations.push(
        `Candidate calibration v${latest.version} for ${groupKey} was rejected_degraded; active v${active.version} preserved.`
      );
    }

    const rec = toCalibratedEstimateRecord(selected);
    activeCalibrations.push(rec);
    calibrationVersionMap[groupKey] = rec.version;
  }

  if (activeCalibrations.length === 0 && limitations.length === 0) {
    limitations.push("No financial observations have been calibrated for this workspace yet.");
  }

  return {
    workspaceId,
    environment,
    evaluatedAt,
    activeCalibrations,
    quarantinedObservationCount,
    calibrationVersionMap,
    limitations: Array.from(new Set(limitations)),
  };
}

/** Returns the current adaptive world model snapshot for a workspace without mutating state. */
export async function getAdaptiveModelSnapshot(
  db: Database,
  userId: string,
  workspaceId: string,
  options?: { nowIso?: string }
): Promise<AdaptiveModelSnapshot> {
  const validWorkspaceId = requireUuid(workspaceId, "workspace");
  const evaluatedAt = options?.nowIso ? toIsoTimestamp(options.nowIso, "nowIso") : new Date().toISOString();

  return transaction(db, userId, async (tx) => {
    const { environment } = await requireRole(tx, userId, validWorkspaceId, ALL_MEMBERS);
    const [calRes, quarantineRes] = await Promise.all([
      tx.query<Row>(
        `select * from world_model_calibrations
         where workspace_id = $1 and environment = $2
         order by cohort_key asc, metric_kind asc, version desc`,
        [validWorkspaceId, environment]
      ),
      tx.query<{ cnt: number }>(
        `select count(*)::int as cnt from observation_quarantine
         where workspace_id = $1 and environment = $2`,
        [validWorkspaceId, environment]
      ),
    ]);

    const rows = calRes.rows.map(rowToPersistedCalibration);
    const quarantineCount = Number(quarantineRes.rows[0]?.cnt ?? 0);
    return buildSnapshotFromRows(validWorkspaceId, environment, evaluatedAt, rows, quarantineCount);
  });
}

/**
 * Audits observation eligibility, quarantines tainted/anomalous records without altering raw rows,
 * and calibrates cohort-isolated statistical estimates with a chronological held-out degradation guard.
 */
export async function calibrateAdaptiveWorldModel(
  db: Database,
  userId: string,
  workspaceId: string,
  options?: {
    metricKinds?: CalibrationMetricKind[];
    minRequiredSamples?: number;
    recencyHalfLifeHours?: number;
    nowIso?: string;
  }
): Promise<AdaptiveModelSnapshot> {
  const validWorkspaceId = requireUuid(workspaceId, "workspace");
  const minRequiredSamples = options?.minRequiredSamples ?? MIN_CALIBRATION_SAMPLES;
  if (!Number.isInteger(minRequiredSamples) || minRequiredSamples < 1) {
    throw new StoreError("invalid", "minRequiredSamples must be a positive integer.");
  }
  const halfLifeHours = options?.recencyHalfLifeHours ?? DEFAULT_RECENCY_HALF_LIFE_HOURS;
  if (!Number.isFinite(halfLifeHours) || halfLifeHours <= 0) {
    throw new StoreError("invalid", "recencyHalfLifeHours must be a positive number.");
  }
  const requestedKinds = options?.metricKinds;
  if (requestedKinds !== undefined) {
    if (!Array.isArray(requestedKinds) || requestedKinds.length === 0) {
      throw new StoreError("invalid", "metricKinds must not be empty when specified.");
    }
    for (const k of requestedKinds) {
      if (!METRIC_KIND_SET.has(k)) {
        throw new StoreError("invalid", `Unknown calibration metricKind: ${String(k)}.`);
      }
    }
  }
  const metricKinds: CalibrationMetricKind[] = requestedKinds
    ? ALL_METRIC_KINDS.filter((k) => requestedKinds.includes(k))
    : [...ALL_METRIC_KINDS];

  const nowIso = options?.nowIso ? toIsoTimestamp(options.nowIso, "nowIso") : new Date().toISOString();
  const nowMs = Date.parse(nowIso);

  return transaction(db, userId, async (tx) => {
    const { environment, settlement_network: settlementNetwork } = await requireRole(
      tx,
      userId,
      validWorkspaceId,
      WRITERS
    );
    await tx.query("select 1 from workspaces where id = $1 for update", [validWorkspaceId]);

    const [assetsRes, obsRes, existingQuarantineRes, execRes, opRes, planOpRes, calRes] = await Promise.all([
      tx.query<Row>("select network, asset_id, symbol, decimals from assets"),
      tx.query<Row>(
        `select * from financial_observations
         where workspace_id = $1
         order by observed_at asc, id asc`,
        [validWorkspaceId]
      ),
      tx.query<Row>(
        `select observation_id, reason_code, detail from observation_quarantine
         where workspace_id = $1`,
        [validWorkspaceId]
      ),
      tx.query<Row>(
        `select e.id, e.status, s.category as strategy_category
         from executions e
         left join strategies s on s.workspace_id = e.workspace_id and s.id = e.strategy_id
         where e.workspace_id = $1`,
        [validWorkspaceId]
      ),
      tx.query<Row>(
        `select execution_id, network, kind, asset_id, amount, status, transaction_id, sequence
         from execution_operations
         where workspace_id = $1
         order by sequence asc`,
        [validWorkspaceId]
      ),
      tx.query<Row>(
        `select execution_id, network, kind, input_asset_id, output_asset_id, input_amount,
                actual_output_amount, status, reconciliation_status, tx_reference, sequence_order
         from execution_plan_operations
         where workspace_id = $1 and execution_id is not null
         order by sequence_order asc`,
        [validWorkspaceId]
      ),
      tx.query<Row>(
        `select * from world_model_calibrations
         where workspace_id = $1 and environment = $2
         order by cohort_key asc, metric_kind asc, version asc`,
        [validWorkspaceId, environment]
      ),
    ]);

    const knownAssets = new Map<string, KnownAssetMeta>();
    for (const row of assetsRes.rows) {
      const net = String(row.network);
      const rawId = String(row.asset_id);
      const normId = rawId.startsWith("0x") || rawId.startsWith("0X") ? rawId.toLowerCase() : rawId;
      knownAssets.set(`${net}::${normId}`, { symbol: String(row.symbol), decimals: Number(row.decimals) });
    }

    const opsByExec = new Map<string, Row[]>();
    for (const op of opRes.rows) {
      const execId = String(op.execution_id);
      const list = opsByExec.get(execId) ?? [];
      list.push(op);
      opsByExec.set(execId, list);
    }

    const planOpsByExec = new Map<string, Row[]>();
    for (const op of planOpRes.rows) {
      const execId = String(op.execution_id);
      const list = planOpsByExec.get(execId) ?? [];
      list.push(op);
      planOpsByExec.set(execId, list);
    }

    const TERMINAL_PLAN_RECON_STAGES = new Set(["settlement_verified", "confirmed_final", "failed"]);
    const execMap = new Map<string, ExecutionContext>();
    for (const ex of execRes.rows) {
      const execId = String(ex.id);
      const ops = opsByExec.get(execId) ?? [];
      const planOps = planOpsByExec.get(execId) ?? [];
      const verifiedOps = ops.filter(
        (o) =>
          (o.status === "confirmed" || o.status === "failed") &&
          typeof o.transaction_id === "string" &&
          o.transaction_id.trim().length > 0
      );
      const verifiedPlanOps = planOps.filter(
        (o) =>
          (o.status === "confirmed" || o.status === "failed") &&
          TERMINAL_PLAN_RECON_STAGES.has(String(o.reconciliation_status ?? "")) &&
          typeof o.tx_reference === "string" &&
          o.tx_reference.trim().length > 0
      );
      const hasVerifiedTerminalOperation = verifiedOps.length > 0 || verifiedPlanOps.length > 0;
      const confirmedOperationNetworkMismatch =
        verifiedOps.some((o) => {
          const net = String(o.network);
          return !VALID_NETWORKS.has(net as NetworkId) || !networkMatchesEnvironment(net as NetworkId, environment);
        }) ||
        verifiedPlanOps.some((o) => {
          const net = String(o.network);
          return !VALID_NETWORKS.has(net as NetworkId) || !networkMatchesEnvironment(net as NetworkId, environment);
        });
      const primaryOp = verifiedOps[0] ?? ops[0] ?? null;
      const primaryPlanOp = verifiedPlanOps[0] ?? planOps[0] ?? null;
      const primarySource = primaryOp ?? primaryPlanOp;
      const primaryAssetRaw = primaryOp
        ? primaryOp.asset_id
        : primaryPlanOp
          ? primaryPlanOp.output_asset_id ?? primaryPlanOp.input_asset_id
          : null;
      const primaryAmountRaw = primaryOp
        ? primaryOp.amount
        : primaryPlanOp
          ? primaryPlanOp.actual_output_amount ?? primaryPlanOp.input_amount
          : null;
      execMap.set(execId, {
        executionId: execId,
        status: String(ex.status),
        strategyCategory: ex.strategy_category ? String(ex.strategy_category) : null,
        operationKind: primarySource ? String(primarySource.kind) : null,
        network:
          primarySource && VALID_NETWORKS.has(primarySource.network as NetworkId)
            ? (primarySource.network as NetworkId)
            : null,
        assetId: primaryAssetRaw ? String(primaryAssetRaw) : null,
        amount: parseOptionalBigIntUnits(primaryAmountRaw),
        hasConfirmedOperation: hasVerifiedTerminalOperation,
        hasVerifiedTerminalOperation,
        confirmedOperationNetworkMismatch,
        settlementAssetKey: null,
      });
    }

    // Enrich execution context with primary settlement asset key when available.
    for (const obsRow of obsRes.rows) {
      if (obsRow.kind !== "settlement_outcome" || !obsRow.execution_id || !obsRow.asset_id || !obsRow.network) continue;
      const ctx = execMap.get(String(obsRow.execution_id));
      if (!ctx || ctx.settlementAssetKey) continue;
      if (VALID_NETWORKS.has(obsRow.network as NetworkId)) {
        ctx.settlementAssetKey = resolveAssetSafe(
          obsRow.network as NetworkId,
          String(obsRow.asset_id),
          knownAssets
        ).key;
      }
    }

    const existingQuarantinedIds = new Set<string>(existingQuarantineRes.rows.map((r) => String(r.observation_id)));
    const existingQuarantineByObsId = new Map<string, { reasonCode: string; detail: Record<string, unknown> }>();
    for (const r of existingQuarantineRes.rows) {
      existingQuarantineByObsId.set(String(r.observation_id), {
        reasonCode: String(r.reason_code ?? ""),
        detail: isPlainObject(r.detail) ? r.detail : {},
      });
    }
    const newQuarantines: Array<{ observationId: string; reasonCode: QuarantineReasonCode; detail: Record<string, unknown> }> = [];
    const quarantinedIdsByGroup = new Map<string, Set<string>>();
    const quarantinedCohortKeys = new Set<string>();
    const madExcludedMetricsByObsId = new Map<string, Set<CalibrationMetricKind>>();

    const recordGroupQuarantine = (
      cohortKey: string,
      obsRow: Row,
      execCtx: ExecutionContext | null
    ) => {
      quarantinedCohortKeys.add(cohortKey);
      let matchedAny = false;
      for (const mk of metricKinds) {
        if (extractMetricSample(obsRow, execCtx, mk, settlementNetwork, knownAssets) !== null) {
          const gk = `${cohortKey}::${mk}`;
          const set = quarantinedIdsByGroup.get(gk) ?? new Set<string>();
          set.add(String(obsRow.id));
          quarantinedIdsByGroup.set(gk, set);
          matchedAny = true;
        }
      }
      if (!matchedAny) {
        const kind = String(obsRow.kind ?? "");
        const fallbackMetrics =
          kind === "settlement_outcome" || kind === "quote_to_fill"
            ? metricKinds.filter((m) => m === "quote_to_fill_bps" || m === "failure_rate")
            : kind === "execution_cost"
              ? metricKinds.filter((m) => m === "network_fee" || m === "protocol_fee")
              : kind === "delivery_time"
                ? metricKinds.filter((m) => m === "settlement_seconds")
                : kind === "evidence_reliability"
                  ? metricKinds.filter((m) => m === "provider_prediction_error")
                  : [];
        for (const mk of fallbackMetrics) {
          const gk = `${cohortKey}::${mk}`;
          const set = quarantinedIdsByGroup.get(gk) ?? new Set<string>();
          set.add(String(obsRow.id));
          quarantinedIdsByGroup.set(gk, set);
        }
      }
    };

    const preEligibleRows: Array<{ row: Row; cohortKey: string; execCtx: ExecutionContext | null }> = [];
    const preEligibleById = new Map<string, { row: Row; execCtx: ExecutionContext | null }>();
    for (const obsRow of obsRes.rows) {
      const obsId = String(obsRow.id);
      const execCtx = obsRow.execution_id ? execMap.get(String(obsRow.execution_id)) ?? null : null;
      const spec = extractCohortSpec(obsRow, execCtx, environment, settlementNetwork, knownAssets);
      const cohortKey = buildCohortKey(spec);

      if (existingQuarantinedIds.has(obsId)) {
        const existingQ = existingQuarantineByObsId.get(obsId);
        const qReason = existingQ?.reasonCode;
        const qMetric =
          qReason === "statistical_anomaly" &&
          typeof existingQ?.detail?.metricKind === "string" &&
          METRIC_KIND_SET.has(existingQ.detail.metricKind as CalibrationMetricKind)
            ? (existingQ.detail.metricKind as CalibrationMetricKind)
            : null;
        if (qMetric && qMetric !== "failure_rate") {
          const metricSet = madExcludedMetricsByObsId.get(obsId) ?? new Set<CalibrationMetricKind>();
          metricSet.add(qMetric);
          madExcludedMetricsByObsId.set(obsId, metricSet);
          if (metricKinds.includes(qMetric)) {
            const gk = `${cohortKey}::${qMetric}`;
            const set = quarantinedIdsByGroup.get(gk) ?? new Set<string>();
            set.add(obsId);
            quarantinedIdsByGroup.set(gk, set);
            quarantinedCohortKeys.add(cohortKey);
          }
          preEligibleRows.push({ row: obsRow, cohortKey, execCtx });
          preEligibleById.set(obsId, { row: obsRow, execCtx });
          continue;
        }
        if (qReason !== "environment_mismatch") {
          recordGroupQuarantine(cohortKey, obsRow, execCtx);
        }
        continue;
      }

      const check = evaluateObservationQuarantine(obsRow, execCtx, environment, nowMs);
      if (check.quarantined) {
        existingQuarantinedIds.add(obsId);
        newQuarantines.push({ observationId: obsId, reasonCode: check.reasonCode, detail: check.detail });
        if (check.reasonCode !== "environment_mismatch") {
          recordGroupQuarantine(cohortKey, obsRow, execCtx);
        }
        continue;
      }

      preEligibleRows.push({ row: obsRow, cohortKey, execCtx });
      preEligibleById.set(obsId, { row: obsRow, execCtx });
    }

    if (newQuarantines.length > 0) {
      await persistQuarantineRecords(tx, validWorkspaceId, environment, newQuarantines, nowIso);
    }

    const existingCalibrations = calRes.rows.map(rowToPersistedCalibration);
    const calibrationsByGroup = new Map<string, PersistedCalibrationRow[]>();
    for (const c of existingCalibrations) {
      const gk = `${c.cohortKey}::${c.metricKind}`;
      const list = calibrationsByGroup.get(gk) ?? [];
      list.push(c);
      calibrationsByGroup.set(gk, list);
    }

    const runLimitations: string[] = [];
    // Verified tail-risk gas/latency spikes and failed executions are real risk outcomes, never statistical noise.
    const MAD_TAIL_RISK_EXEMPT_METRICS = new Set<CalibrationMetricKind>([
      "failure_rate",
      "network_fee",
      "settlement_seconds",
    ]);

    // Discover all cohorts present in pre-eligible or quarantined observations.
    const cohortKeys = new Set<string>();
    for (const item of preEligibleRows) cohortKeys.add(item.cohortKey);
    for (const ck of quarantinedCohortKeys) cohortKeys.add(ck);
    const sortedCohortKeys = Array.from(cohortKeys).sort();

    for (const cohortKey of sortedCohortKeys) {
      const cohortRows = preEligibleRows.filter((item) => item.cohortKey === cohortKey);

      for (const metricKind of metricKinds) {
        const gk = `${cohortKey}::${metricKind}`;
        const groupQuarantinedSet = quarantinedIdsByGroup.get(gk) ?? new Set<string>();
        const rawSamples: ExtractedMetricSample[] = [];
        const dedupedByExec = new Map<string, ExtractedMetricSample>();

        for (const item of cohortRows) {
          const obsId = String(item.row.id);
          const sample = extractMetricSample(item.row, item.execCtx, metricKind, settlementNetwork, knownAssets);
          if (!sample) continue;
          if (madExcludedMetricsByObsId.get(obsId)?.has(metricKind)) {
            groupQuarantinedSet.add(obsId);
            continue;
          }
          if (sample.dedupKey) {
            const prev = dedupedByExec.get(sample.dedupKey);
            if (!prev || sample.priority > prev.priority) {
              dedupedByExec.set(sample.dedupKey, sample);
            }
          } else {
            rawSamples.push(sample);
          }
        }
        for (const deduped of dedupedByExec.values()) {
          rawSamples.push(deduped);
        }

        // Strict chronological ordering (observed_at ASC, id ASC) before any statistical check or split.
        rawSamples.sort((a, b) => a.observedMs - b.observedMs || (a.observationId < b.observationId ? -1 : 1));

        const madQuarantines: Array<{ observationId: string; reasonCode: QuarantineReasonCode; detail: Record<string, unknown> }> = [];
        let eligibleSamples = rawSamples;

        if (!MAD_TAIL_RISK_EXEMPT_METRICS.has(metricKind) && rawSamples.length >= 5) {
          const flags = detectMadOutliers(
            rawSamples.map((s) => s.value),
            MAD_OUTLIER_THRESHOLD
          );
          const kept: ExtractedMetricSample[] = [];
          for (let i = 0; i < rawSamples.length; i += 1) {
            const candidate = rawSamples[i];
            const candidateCtx = preEligibleById.get(candidate.observationId);
            const isVerifiedFailedOutcome =
              candidateCtx !== undefined &&
              String(candidateCtx.row.verification ?? "") === "verified" &&
              isFailedExecutionObservation(candidateCtx.row, candidateCtx.execCtx);
            if (flags[i] && !isVerifiedFailedOutcome) {
              const metricSet = madExcludedMetricsByObsId.get(candidate.observationId) ?? new Set<CalibrationMetricKind>();
              metricSet.add(metricKind);
              madExcludedMetricsByObsId.set(candidate.observationId, metricSet);
              groupQuarantinedSet.add(candidate.observationId);
              if (!existingQuarantinedIds.has(candidate.observationId)) {
                existingQuarantinedIds.add(candidate.observationId);
                madQuarantines.push({
                  observationId: candidate.observationId,
                  reasonCode: "statistical_anomaly",
                  detail: {
                    cohortKey,
                    metricKind,
                    value: candidate.value,
                    unit: candidate.unit,
                    thresholdModifiedZ: MAD_OUTLIER_THRESHOLD,
                  },
                });
              }
            } else {
              kept.push(candidate);
            }
          }
          eligibleSamples = kept;
        }

        if (madQuarantines.length > 0) {
          await persistQuarantineRecords(tx, validWorkspaceId, environment, madQuarantines, nowIso);
        }

        const cohortQuarantinedIds = Array.from(groupQuarantinedSet).sort();
        if (eligibleSamples.length === 0 && cohortQuarantinedIds.length === 0) {
          continue;
        }

        const history = [...(calibrationsByGroup.get(gk) ?? [])].sort((a, b) => a.version - b.version);
        const latest = history[history.length - 1] ?? null;
        const prevActive = [...history].reverse().find((h) => h.status === "active") ?? null;
        const nextVersion = latest ? latest.version + 1 : 1;
        const eligibleIds = eligibleSamples.map((s) => s.observationId);

        // Idempotency: if inputs and options have not changed since latest evaluation, do not emit duplicate versions.
        if (latest) {
          const prevHalfLife =
            typeof latest.parameters.recencyHalfLifeHours === "number" ? latest.parameters.recencyHalfLifeHours : null;
          const sameInputs =
            sameIdList(latest.eligibleObservationIds, eligibleIds) &&
            sameIdList(latest.quarantinedObservationIds, cohortQuarantinedIds) &&
            latest.minRequiredSamples === minRequiredSamples &&
            (latest.status === "insufficient_data" || metricKind === "failure_rate" || prevHalfLife === halfLifeHours) &&
            (!options?.nowIso || latest.calibratedAt === nowIso);
          if (sameInputs) {
            if (latest.status === "insufficient_data") {
              runLimitations.push(...latest.limitations);
            } else if (latest.status === "rejected_degraded" && prevActive) {
              runLimitations.push(
                `Candidate calibration v${latest.version} for ${gk} remained rejected_degraded; active v${prevActive.version} preserved.`
              );
            }
            continue;
          }
        }

        if (eligibleSamples.length < minRequiredSamples) {
          const reasonMsg = `Insufficient verified observations (${eligibleSamples.length} < ${minRequiredSamples} required) for ${metricKind} in cohort ${cohortKey}; parameters withheld.`;
          runLimitations.push(reasonMsg);
          if (prevActive) {
            await tx.query(
              `update world_model_calibrations set status = 'superseded' where workspace_id = $1 and id = $2`,
              [validWorkspaceId, prevActive.id]
            );
          } else if (latest && latest.status === "insufficient_data") {
            await tx.query(
              `update world_model_calibrations set status = 'superseded' where workspace_id = $1 and id = $2`,
              [validWorkspaceId, latest.id]
            );
          }
          const inserted = await insertCalibrationRow(tx, {
            workspaceId: validWorkspaceId,
            environment,
            cohortKey,
            metricKind,
            version: nextVersion,
            status: "insufficient_data",
            sampleSize: eligibleSamples.length,
            minRequiredSamples,
            eligibleObservationIds: eligibleIds,
            quarantinedObservationIds: cohortQuarantinedIds,
            parameters: {
              recencyHalfLifeHours: metricKind === "failure_rate" ? null : halfLifeHours,
              pointEstimate: null,
              lowerBound: null,
              upperBound: null,
              quantiles: null,
              wilson: null,
            },
            heldOutMetrics: null,
            assumptions: [
              "Strict cohort isolation by environment, network, protocol, routeKind, assetPair, sizeBucket, and regime.",
              "Unverified, user-sourced, simulated, unreconciled, timestamp-inverted, and MAD-anomalous rows are quarantined.",
            ],
            limitations: [reasonMsg],
            previousVersionId: prevActive?.id ?? latest?.id ?? null,
            calibratedAt: nowIso,
          });
          calibrationsByGroup.set(gk, [...history, inserted]);
          continue;
        }

        const assumptions = [
          "Observations sorted chronologically (observed_at ASC, id ASC) with zero future leakage.",
          metricKind === "failure_rate"
            ? "Binomial failure_rate uses exact 95% Wilson interval; binary failures are exempt from MAD removal so tail failures remain visible."
            : `Continuous estimates use type-7 empirical quantiles and exponential recency weighting (half-life ${halfLifeHours}h) after MAD (z > ${MAD_OUTLIER_THRESHOLD}) quarantine.`,
        ];

        const fullStats = computeModelStatistics(metricKind, eligibleSamples, nowMs, halfLifeHours);
        let heldOutEval: HeldOutEvaluation | null = null;
        let degraded = false;
        const localLimitations: string[] = [];

        if (eligibleSamples.length >= MIN_HELDOUT_TOTAL_SAMPLES) {
          const splitIndex = Math.floor(eligibleSamples.length * 0.75);
          const trainSlice = eligibleSamples.slice(0, splitIndex);
          const heldOutSlice = eligibleSamples.slice(splitIndex);
          const trainHorizonMs = trainSlice[trainSlice.length - 1].observedMs;
          const trainStats = computeModelStatistics(metricKind, trainSlice, trainHorizonMs, halfLifeHours);
          const candidateError = evaluateErrorOnSlice(metricKind, trainStats.pointEstimate, heldOutSlice);

          let baselineError: number | null = null;
          if (prevActive) {
            const baselinePred =
              typeof prevActive.parameters.pointEstimate === "number" && Number.isFinite(prevActive.parameters.pointEstimate)
                ? prevActive.parameters.pointEstimate
                : null;
            if (baselinePred !== null) {
              baselineError = evaluateErrorOnSlice(metricKind, baselinePred, heldOutSlice);
              degraded = candidateError > baselineError * DEGRADATION_TOLERANCE_FACTOR;
            }
          }

          heldOutEval = {
            evaluatedCount: heldOutSlice.length,
            candidateMaeOrBrier: candidateError,
            baselineMaeOrBrier: baselineError,
            improvedOrEqual: !degraded,
          };
        } else {
          localLimitations.push(
            `Sample size (${eligibleSamples.length}) is below held-out validation threshold (${MIN_HELDOUT_TOTAL_SAMPLES}); degradation guard skipped.`
          );
        }

        if (degraded && prevActive && heldOutEval && heldOutEval.baselineMaeOrBrier !== null) {
          const rejectionMsg = `Candidate calibration v${nextVersion} for ${gk} degraded held-out error (${heldOutEval.candidateMaeOrBrier.toFixed(6)} > ${(heldOutEval.baselineMaeOrBrier * DEGRADATION_TOLERANCE_FACTOR).toFixed(6)}); kept prior active v${prevActive.version}.`;
          localLimitations.push(rejectionMsg);
          runLimitations.push(rejectionMsg);

          const rejectedRow = await insertCalibrationRow(tx, {
            workspaceId: validWorkspaceId,
            environment,
            cohortKey,
            metricKind,
            version: nextVersion,
            status: "rejected_degraded",
            sampleSize: eligibleSamples.length,
            minRequiredSamples,
            eligibleObservationIds: eligibleIds,
            quarantinedObservationIds: cohortQuarantinedIds,
            parameters: {
              recencyHalfLifeHours: metricKind === "failure_rate" ? null : halfLifeHours,
              pointEstimate: fullStats.pointEstimate,
              lowerBound: fullStats.lowerBound,
              upperBound: fullStats.upperBound,
              quantiles: fullStats.quantiles,
              wilson: fullStats.wilson,
              pointEstimateBaseUnits: fullStats.pointEstimateBaseUnits,
              assetKey: fullStats.assetKey,
              unit: fullStats.unit,
            },
            heldOutMetrics: heldOutEval,
            assumptions,
            limitations: localLimitations,
            previousVersionId: prevActive.id,
            calibratedAt: nowIso,
          });
          calibrationsByGroup.set(gk, [...history, rejectedRow]);
          continue;
        }

        if (prevActive) {
          await tx.query(
            `update world_model_calibrations set status = 'superseded' where workspace_id = $1 and id = $2`,
            [validWorkspaceId, prevActive.id]
          );
        } else if (latest && latest.status === "insufficient_data") {
          await tx.query(
            `update world_model_calibrations set status = 'superseded' where workspace_id = $1 and id = $2`,
            [validWorkspaceId, latest.id]
          );
        }

        const activeRow = await insertCalibrationRow(tx, {
          workspaceId: validWorkspaceId,
          environment,
          cohortKey,
          metricKind,
          version: nextVersion,
          status: "active",
          sampleSize: eligibleSamples.length,
          minRequiredSamples,
          eligibleObservationIds: eligibleIds,
          quarantinedObservationIds: cohortQuarantinedIds,
          parameters: {
            recencyHalfLifeHours: metricKind === "failure_rate" ? null : halfLifeHours,
            pointEstimate: fullStats.pointEstimate,
            lowerBound: fullStats.lowerBound,
            upperBound: fullStats.upperBound,
            quantiles: fullStats.quantiles,
            wilson: fullStats.wilson,
            pointEstimateBaseUnits: fullStats.pointEstimateBaseUnits,
            assetKey: fullStats.assetKey,
            unit: fullStats.unit,
          },
          heldOutMetrics: heldOutEval,
          assumptions,
          limitations: localLimitations,
          previousVersionId: prevActive?.id ?? latest?.id ?? null,
          calibratedAt: nowIso,
        });
        calibrationsByGroup.set(gk, [...history, activeRow]);
      }
    }

    const [finalCalRes, finalQuarantineRes] = await Promise.all([
      tx.query<Row>(
        `select * from world_model_calibrations
         where workspace_id = $1 and environment = $2
         order by cohort_key asc, metric_kind asc, version desc`,
        [validWorkspaceId, environment]
      ),
      tx.query<{ cnt: number }>(
        `select count(*)::int as cnt from observation_quarantine
         where workspace_id = $1 and environment = $2`,
        [validWorkspaceId, environment]
      ),
    ]);

    return buildSnapshotFromRows(
      validWorkspaceId,
      environment,
      nowIso,
      finalCalRes.rows.map(rowToPersistedCalibration),
      Number(finalQuarantineRes.rows[0]?.cnt ?? 0),
      runLimitations
    );
  });
}

function parseCalibrationRef(
  refKey: string,
  refVal: unknown
): { id?: string; cohortKey?: string; metricKind?: CalibrationMetricKind; version?: number } | null {
  if (isPlainObject(refVal)) {
    const version = typeof refVal.version === "number" && Number.isInteger(refVal.version) ? refVal.version : undefined;
    if (typeof refVal.calibrationId === "string" && UUID_RE.test(refVal.calibrationId.trim())) {
      return { id: refVal.calibrationId.trim(), version };
    }
    if (
      typeof refVal.cohortKey === "string" &&
      typeof refVal.metricKind === "string" &&
      METRIC_KIND_SET.has(refVal.metricKind as CalibrationMetricKind) &&
      version !== undefined
    ) {
      return {
        cohortKey: refVal.cohortKey,
        metricKind: refVal.metricKind as CalibrationMetricKind,
        version,
      };
    }
  }

  if (typeof refVal === "number" && Number.isInteger(refVal) && refVal > 0) {
    if (UUID_RE.test(refKey.trim())) {
      return { id: refKey.trim(), version: refVal };
    }
    const lastSep = refKey.lastIndexOf("::");
    if (lastSep > 0) {
      const cohortKey = refKey.slice(0, lastSep);
      const metricKind = refKey.slice(lastSep + 2);
      if (METRIC_KIND_SET.has(metricKind as CalibrationMetricKind)) {
        return { cohortKey, metricKind: metricKind as CalibrationMetricKind, version: refVal };
      }
    }
  }

  return null;
}

/** Reproduces the exact historical world_model_calibrations versions referenced by a world_model_snapshots record. */
export async function getDecisionCalibrationLineage(
  db: Database,
  userId: string,
  workspaceId: string,
  snapshotId: string
): Promise<{
  snapshotId: string;
  capturedAt: string;
  policyVersion: number;
  calibrations: CalibratedEstimateRecord[];
}> {
  const validWorkspaceId = requireUuid(workspaceId, "workspace");
  const validSnapshotId = requireUuid(snapshotId, "snapshot");

  return transaction(db, userId, async (tx) => {
    const { environment } = await requireRole(tx, userId, validWorkspaceId, ALL_MEMBERS);
    const snapRes = await tx.query<Row>(
      `select id, environment, policy_version, calibration_version_refs, captured_at
       from world_model_snapshots
       where workspace_id = $1 and id = $2`,
      [validWorkspaceId, validSnapshotId]
    );

    const snap = snapRes.rows[0];
    if (!snap) {
      throw new StoreError("not_found", "World model snapshot not found.");
    }
    if (String(snap.environment) !== environment) {
      throw new StoreError("conflict", "Snapshot environment does not match workspace environment.");
    }

    const refsObj = isPlainObject(snap.calibration_version_refs) ? snap.calibration_version_refs : {};
    const entries = Object.entries(refsObj);
    const calibrations: CalibratedEstimateRecord[] = [];

    if (entries.length > 0) {
      const calRes = await tx.query<Row>(
        `select * from world_model_calibrations
         where workspace_id = $1 and environment = $2`,
        [validWorkspaceId, environment]
      );
      const allRows = calRes.rows.map(rowToPersistedCalibration);

      for (const [refKey, refVal] of entries) {
        const parsed = parseCalibrationRef(refKey, refVal);
        if (!parsed) {
          throw new StoreError("invalid", `Invalid calibration reference entry: ${refKey}.`);
        }
        const matched = allRows.find((r) => {
          if (parsed.id) {
            return r.id === parsed.id && (parsed.version === undefined || r.version === parsed.version);
          }
          return (
            r.cohortKey === parsed.cohortKey &&
            r.metricKind === parsed.metricKind &&
            r.version === parsed.version
          );
        });
        if (!matched) {
          throw new StoreError("not_found", `Referenced calibration version not found for ${refKey}.`);
        }
        calibrations.push(toCalibratedEstimateRecord(matched));
      }

      calibrations.sort(
        (a, b) =>
          (a.cohortKey < b.cohortKey ? -1 : a.cohortKey > b.cohortKey ? 1 : 0) ||
          (a.metricKind < b.metricKind ? -1 : a.metricKind > b.metricKind ? 1 : 0) ||
          a.version - b.version
      );
    }

    return {
      snapshotId: String(snap.id),
      capturedAt: toIsoTimestamp(snap.captured_at, "captured_at"),
      policyVersion: Number(snap.policy_version),
      calibrations,
    };
  });
}
