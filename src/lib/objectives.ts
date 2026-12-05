import { HEDERA_NETWORKS, isValidHederaAccountId } from "@/lib/networks";
import type {
  AllowedExecutionNetwork,
  HederaEnvironment,
  OnboardingMode,
  SettlementAsset,
  TreasuryWorkspace,
} from "@/types/onboarding";

export type ObjectiveStatus =
  | "draft"
  | "created"
  | "investigating"
  | "planning"
  | "verifying"
  | "awaiting_authorization"
  | "executing"
  | "recovering"
  | "completed"
  | "failed"
  | "cancelled";

export type DeadlinePreset = "5m" | "10m" | "30m" | "1h" | "24h" | "custom";
export type FundingSourceOption = "hedera_local" | "unichain" | "mixed";
export type AllowedFundingAsset = "USDC" | "HBAR" | "ETH";

export interface ObjectiveConstraints {
  maxExecutionCostUsdc: number;
  maxIntelligenceBudgetUsdc: number;
  maxCapitalExpenditureUsdc: number;
  maxSlippageBps: number;
  minTreasuryReserveUsdc: number;
  allowCrossChainFunding: boolean;
  requireHumanApproval: boolean;
  allowedFundingSources: FundingSourceOption[];
  allowedFundingNetworks: AllowedExecutionNetwork[];
  allowedFundingAssets: AllowedFundingAsset[];
  executionRestrictions: string;
}

export interface StoredFinancialObjective {
  id: string;
  workspaceId: string;
  name: string;
  description: string;
  objectiveType: "target_settlement_balance";
  settlementNetwork: HederaEnvironment;
  settlementAccountId: string;
  asset: SettlementAsset;
  targetAmountBaseUnits: string;
  targetAmountFormatted: string;
  deadlinePreset: DeadlinePreset;
  deadlineIso: string;
  constraints: ObjectiveConstraints;
  status: ObjectiveStatus;
  mode: OnboardingMode;
  environment: HederaEnvironment;
  createdAt: string;
  updatedAt: string;
}

const OBJECTIVES_STORAGE_KEY = "axiom.treasury.objectives.v1";
const OBJECTIVES_EVENT = "axiom-objectives-store-change";

const PRESET_MS: Record<Exclude<DeadlinePreset, "custom">, number> = {
  "5m": 5 * 60 * 1000,
  "10m": 10 * 60 * 1000,
  "30m": 30 * 60 * 1000,
  "1h": 60 * 60 * 1000,
  "24h": 24 * 60 * 60 * 1000,
};

export function assetDecimals(asset: SettlementAsset): number {
  return asset === "HBAR" ? 8 : 6;
}

export function decimalToBaseUnits(
  raw: string,
  decimals: number
): bigint | null {
  const cleaned = raw.trim().replace(/,/g, "");
  if (!/^\d+(\.\d+)?$/.test(cleaned)) return null;
  const [wholePart, fracPart = ""] = cleaned.split(".");
  if (fracPart.length > decimals) {
    // Truncate excess sub-unit digits safely without float rounding
    const combined = `${wholePart}${fracPart.slice(0, decimals)}`;
    return BigInt(combined);
  }
  const paddedFrac = fracPart.padEnd(decimals, "0");
  return BigInt(`${wholePart}${paddedFrac}`);
}

export function computeDeadlineIsoFromPreset(
  preset: DeadlinePreset,
  customLocalOrIso: string,
  nowMs = Date.now()
): string | null {
  if (preset !== "custom") {
    return new Date(nowMs + PRESET_MS[preset]).toISOString();
  }
  if (!customLocalOrIso.trim()) return null;
  const parsed = new Date(customLocalOrIso);
  if (Number.isNaN(parsed.getTime())) return null;
  return parsed.toISOString();
}

export interface DeterministicExtraction {
  name?: string;
  targetAmount?: string;
  asset?: SettlementAsset;
  deadlinePreset?: Exclude<DeadlinePreset, "custom">;
  matchedFields: string[];
}

export function extractObjectiveFromPrompt(
  text: string
): DeterministicExtraction | null {
  const normalized = text.trim();
  if (!normalized) return null;

  const matchedFields: string[] = [];
  let targetAmount: string | undefined;
  let asset: SettlementAsset | undefined;
  let deadlinePreset: Exclude<DeadlinePreset, "custom"> | undefined;

  const amountMatch = normalized.match(
    /(\d+(?:[.,]\d{1,6})?)\s*(usdc|hbar)\b/i
  );
  if (amountMatch) {
    targetAmount = amountMatch[1].replace(/,/g, "");
    asset = amountMatch[2].toUpperCase() === "HBAR" ? "HBAR" : "USDC";
    matchedFields.push(`${targetAmount} ${asset}`);
  } else {
    const bareNum = normalized.match(/\$?\s*(\d+(?:\.\d{1,2})?)/);
    if (bareNum) {
      targetAmount = bareNum[1];
      matchedFields.push(`amount ${targetAmount}`);
    }
  }

  const timeMatch = normalized.match(
    /(\d+)\s*(min(?:ute)?s?|m|hours?|hrs?|h)\b/i
  );
  if (timeMatch) {
    const qty = Number.parseInt(timeMatch[1], 10);
    const unit = timeMatch[2].toLowerCase();
    const mins = unit.startsWith("h") ? qty * 60 : qty;
    if (mins <= 5) deadlinePreset = "5m";
    else if (mins <= 15) deadlinePreset = "10m";
    else if (mins <= 45) deadlinePreset = "30m";
    else if (mins <= 120) deadlinePreset = "1h";
    else deadlinePreset = "24h";
    matchedFields.push(`deadline ${deadlinePreset}`);
  }

  if (matchedFields.length === 0) return null;

  const finalAsset = asset ?? "USDC";
  const name = targetAmount
    ? `Reach ${targetAmount} ${finalAsset} on Hedera`
    : undefined;

  return {
    name,
    targetAmount,
    asset,
    deadlinePreset,
    matchedFields,
  };
}

export function generateObjectiveId(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return `axiom_obj_${crypto.randomUUID().slice(0, 10)}`;
  }
  return `axiom_obj_${Date.now().toString(36)}`;
}

let cachedRaw: string | null | undefined = undefined;
let cachedList: StoredFinancialObjective[] = [];
const EMPTY_OBJECTIVES: StoredFinancialObjective[] = [];

function notifyObjectivesChange() {
  if (typeof window !== "undefined") {
    window.dispatchEvent(new Event(OBJECTIVES_EVENT));
  }
}

export function subscribeObjectivesStore(onChange: () => void): () => void {
  if (typeof window === "undefined") return () => {};
  const onStorage = (e: StorageEvent) => {
    if (e.key === null || e.key === OBJECTIVES_STORAGE_KEY) onChange();
  };
  window.addEventListener("storage", onStorage);
  window.addEventListener(OBJECTIVES_EVENT, onChange);
  return () => {
    window.removeEventListener("storage", onStorage);
    window.removeEventListener(OBJECTIVES_EVENT, onChange);
  };
}

function isValidStoredObjective(item: unknown): item is StoredFinancialObjective {
  if (typeof item !== "object" || item === null) return false;
  const o = item as Record<string, unknown>;
  return (
    typeof o.id === "string" &&
    typeof o.workspaceId === "string" &&
    typeof o.name === "string" &&
    typeof o.settlementAccountId === "string" &&
    typeof o.targetAmountBaseUnits === "string" &&
    /^\d+$/.test(o.targetAmountBaseUnits) &&
    typeof o.deadlineIso === "string" &&
    typeof o.status === "string"
  );
}

export function getAllObjectivesSnapshot(): StoredFinancialObjective[] {
  if (typeof window === "undefined") return EMPTY_OBJECTIVES;
  try {
    const raw = window.localStorage.getItem(OBJECTIVES_STORAGE_KEY);
    if (raw === cachedRaw) return cachedList;
    cachedRaw = raw;
    if (!raw) {
      cachedList = EMPTY_OBJECTIVES;
      return cachedList;
    }
    const parsed: unknown = JSON.parse(raw);
    cachedList = Array.isArray(parsed)
      ? parsed.filter(isValidStoredObjective)
      : EMPTY_OBJECTIVES;
    return cachedList;
  } catch {
    return EMPTY_OBJECTIVES;
  }
}

export function getObjectivesForWorkspace(
  workspace: TreasuryWorkspace,
  allObjectives: StoredFinancialObjective[],
  includeDrafts = true
): StoredFinancialObjective[] {
  return allObjectives.filter(
    (obj) =>
      obj.workspaceId === workspace.id &&
      obj.mode === workspace.mode &&
      obj.environment === workspace.environment &&
      (includeDrafts || obj.status !== "draft")
  );
}

export function saveStoredObjective(
  objective: StoredFinancialObjective
): { saved: boolean; duplicate: boolean } {
  const current = getAllObjectivesSnapshot();
  // Prevent accidental duplicate active submission with same target & near-identical deadline
  if (objective.status !== "draft") {
    const objDeadlineMs = new Date(objective.deadlineIso).getTime();
    const hasDuplicate = current.some(
      (existing) =>
        existing.id !== objective.id &&
        existing.workspaceId === objective.workspaceId &&
        existing.mode === objective.mode &&
        existing.environment === objective.environment &&
        existing.status !== "draft" &&
        existing.status !== "cancelled" &&
        existing.asset === objective.asset &&
        existing.targetAmountBaseUnits === objective.targetAmountBaseUnits &&
        existing.name.trim().toLowerCase() ===
          objective.name.trim().toLowerCase() &&
        Math.abs(new Date(existing.deadlineIso).getTime() - objDeadlineMs) <
          60_000
    );
    if (hasDuplicate) {
      return { saved: false, duplicate: true };
    }
  }

  const next = [objective, ...current.filter((x) => x.id !== objective.id)];
  try {
    window.localStorage.setItem(OBJECTIVES_STORAGE_KEY, JSON.stringify(next));
    cachedRaw = undefined;
    notifyObjectivesChange();
    return { saved: true, duplicate: false };
  } catch {
    return { saved: false, duplicate: false };
  }
}

export function deleteStoredObjective(id: string): void {
  const current = getAllObjectivesSnapshot();
  const next = current.filter((x) => x.id !== id);
  try {
    window.localStorage.setItem(OBJECTIVES_STORAGE_KEY, JSON.stringify(next));
    cachedRaw = undefined;
    notifyObjectivesChange();
  } catch {
    // Ignore storage error
  }
}

export function clearWalletObjectivesStorage(workspaceId?: string): void {
  if (typeof window === "undefined") return;
  const current = getAllObjectivesSnapshot();
  const next = current.filter((x) =>
    workspaceId ? !(x.workspaceId === workspaceId && x.mode === "wallet") : x.mode !== "wallet"
  );
  if (next.length === current.length) return;
  try {
    window.localStorage.setItem(OBJECTIVES_STORAGE_KEY, JSON.stringify(next));
    cachedRaw = undefined;
    notifyObjectivesChange();
  } catch {
    // Ignore storage error
  }
}

export function validateObjectiveSubmission(params: {
  workspace: TreasuryWorkspace;
  name: string;
  targetAmount: string;
  asset: SettlementAsset;
  deadlineIso: string | null;
  constraints: ObjectiveConstraints;
  isDraft: boolean;
  nowMs?: number;
}): string[] {
  const {
    workspace,
    name,
    targetAmount,
    asset,
    deadlineIso,
    constraints,
    isDraft,
    nowMs = Date.now(),
  } = params;

  const errs: string[] = [];

  if (name.trim().length < 2) {
    errs.push("Objective name must be at least 2 characters.");
  }

  const baseUnits = decimalToBaseUnits(targetAmount, assetDecimals(asset));
  if (!baseUnits || baseUnits <= BigInt(0)) {
    errs.push("Target settlement amount must be greater than 0.");
  }

  if (!isValidHederaAccountId(workspace.settlementAccountId)) {
    errs.push("Workspace destination Hedera account ID is invalid.");
  }

  if (!HEDERA_NETWORKS[workspace.environment]) {
    errs.push("Unsupported Hedera destination network.");
  }

  if (!deadlineIso) {
    errs.push("Specify a valid future financial deadline.");
  } else if (!isDraft && new Date(deadlineIso).getTime() <= nowMs) {
    errs.push("Financial deadline must be in the future.");
  }

  const execCap = Math.min(
    workspace.policy.maxPerOperationUsdc,
    workspace.policy.maxExecutionCostUsdc ?? workspace.policy.maxPerOperationUsdc
  );
  if (
    !Number.isFinite(constraints.maxExecutionCostUsdc) ||
    constraints.maxExecutionCostUsdc <= 0 ||
    constraints.maxExecutionCostUsdc > execCap
  ) {
    errs.push(
      `Max execution cost must be > 0 and <= workspace policy (${execCap} USDC).`
    );
  }

  if (
    !Number.isFinite(constraints.maxIntelligenceBudgetUsdc) ||
    constraints.maxIntelligenceBudgetUsdc < 0 ||
    constraints.maxIntelligenceBudgetUsdc >
      workspace.policy.maxIntelligenceBudgetUsdc
  ) {
    errs.push(
      `Intelligence budget cannot exceed workspace cap (${workspace.policy.maxIntelligenceBudgetUsdc} USDC).`
    );
  }

  const capExCeiling = Math.min(
    workspace.policy.maxDailySpendUsdc,
    workspace.policy.maxCapitalExpenditureUsdc ??
      workspace.policy.maxDailySpendUsdc
  );
  if (
    !Number.isFinite(constraints.maxCapitalExpenditureUsdc) ||
    constraints.maxCapitalExpenditureUsdc <= 0 ||
    constraints.maxCapitalExpenditureUsdc > capExCeiling
  ) {
    errs.push(
      `Max capital expenditure must be > 0 and <= workspace cap (${capExCeiling} USDC).`
    );
  }

  const slippageCeiling = workspace.policy.maxSlippageBps ?? 500;
  if (
    !Number.isFinite(constraints.maxSlippageBps) ||
    constraints.maxSlippageBps <= 0 ||
    constraints.maxSlippageBps > slippageCeiling
  ) {
    errs.push(
      `Max slippage cannot exceed workspace policy (${slippageCeiling} bps).`
    );
  }

  const reserveFloor = workspace.policy.minTreasuryReserveUsdc ?? 0;
  if (constraints.minTreasuryReserveUsdc < reserveFloor) {
    errs.push(
      `Minimum treasury reserve must be >= ${reserveFloor} USDC per workspace policy.`
    );
  }

  if (!isDraft && workspace.policy.executionPaused) {
    errs.push(
      "New active objectives are paused in Workspace Emergency Controls."
    );
  }

  if (
    constraints.allowCrossChainFunding &&
    (!workspace.policy.allowCrossChainFunding ||
      !workspace.externalFundingAccountAddress)
  ) {
    errs.push(
      "Cross-chain funding cannot be enabled when disallowed or unconfigured in workspace policy."
    );
  }

  if (
    workspace.policy.requireHumanApproval &&
    !constraints.requireHumanApproval
  ) {
    errs.push(
      "Human approval cannot be disabled when required by workspace policy."
    );
  }

  return errs;
}
