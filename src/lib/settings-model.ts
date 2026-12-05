import {
  HEDERA_NETWORKS,
  isValidHederaAccountId,
  UNICHAIN_NETWORKS,
} from "@/lib/networks";
import type {
  ConnectedWallet,
  DisplayCurrency,
  FinancialPolicy,
  HederaEnvironment,
  SettlementAsset,
  TreasuryWorkspace,
  UnichainEnvironment,
} from "@/types/onboarding";
import { isAddress } from "viem";

const PREFS_KEY = "axiom.app.preferences.v1";
const PREFS_EVENT = "axiom-app-preferences-change";
const POLICY_HISTORY_KEY = "axiom.policy.history.v1";
const POLICY_HISTORY_EVENT = "axiom-policy-history-change";
const SIDEBAR_PREF_KEY = "axiom.shell.sidebar.collapsed";
const SIDEBAR_PREF_EVENT = "axiom-sidebar-pref-change";

export type SettingsTabKey =
  | "policies"
  | "permissions"
  | "workspace"
  | "preferences";

export interface AppPreferences {
  timezone: "local" | "UTC";
  numberFormat: "standard" | "compact";
  notifyFinancial: boolean;
  notifyEvidenceExpiry: boolean;
  notifyExecutionSettlement: boolean;
}

export const DEFAULT_APP_PREFERENCES: AppPreferences = {
  timezone: "local",
  numberFormat: "standard",
  notifyFinancial: true,
  notifyEvidenceExpiry: true,
  notifyExecutionSettlement: true,
};

export interface PolicyChangeRecord {
  id: string;
  workspaceId: string;
  mode: "demo" | "wallet";
  environment: HederaEnvironment;
  fieldLabel: string;
  previousValue: string;
  updatedValue: string;
  timestampIso: string;
  authorizationRef: string | null;
}

export interface ApprovedInfraRow {
  id: string;
  name: string;
  kind: "Network" | "Protocol" | "Transfer Route";
  authorizationStatus: "Authorized" | "Restricted" | "Proposed (Unverified)";
  availability: "Supported (Read-Only)" | "Pending Backend" | "Unavailable";
  restrictions: string;
}

let cachedPrefsRaw: string | null | undefined = undefined;
let cachedPrefs: AppPreferences = DEFAULT_APP_PREFERENCES;

let cachedHistRaw: string | null | undefined = undefined;
const EMPTY_HISTORY: PolicyChangeRecord[] = [];
let cachedHist: PolicyChangeRecord[] = EMPTY_HISTORY;

export function subscribePreferencesStore(onChange: () => void): () => void {
  if (typeof window === "undefined") return () => {};
  const onStorage = (e: StorageEvent) => {
    if (e.key === null || e.key === PREFS_KEY) onChange();
  };
  window.addEventListener("storage", onStorage);
  window.addEventListener(PREFS_EVENT, onChange);
  return () => {
    window.removeEventListener("storage", onStorage);
    window.removeEventListener(PREFS_EVENT, onChange);
  };
}

export function getAppPreferencesSnapshot(): AppPreferences {
  if (typeof window === "undefined") return DEFAULT_APP_PREFERENCES;
  try {
    const raw = window.localStorage.getItem(PREFS_KEY);
    if (raw === cachedPrefsRaw) return cachedPrefs;
    cachedPrefsRaw = raw;
    if (!raw) {
      cachedPrefs = DEFAULT_APP_PREFERENCES;
      return cachedPrefs;
    }
    const p = JSON.parse(raw) as Partial<AppPreferences>;
    cachedPrefs = {
      timezone: p.timezone === "UTC" ? "UTC" : "local",
      numberFormat: p.numberFormat === "compact" ? "compact" : "standard",
      notifyFinancial: p.notifyFinancial ?? true,
      notifyEvidenceExpiry: p.notifyEvidenceExpiry ?? true,
      notifyExecutionSettlement: p.notifyExecutionSettlement ?? true,
    };
    return cachedPrefs;
  } catch {
    return DEFAULT_APP_PREFERENCES;
  }
}

export function saveAppPreferences(prefs: AppPreferences): void {
  if (typeof window === "undefined") return;
  window.localStorage.setItem(PREFS_KEY, JSON.stringify(prefs));
  cachedPrefsRaw = undefined;
  window.dispatchEvent(new Event(PREFS_EVENT));
}

export function setSidebarCollapsedPref(collapsed: boolean): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(SIDEBAR_PREF_KEY, collapsed ? "1" : "0");
    window.dispatchEvent(new Event(SIDEBAR_PREF_EVENT));
  } catch {
    // Ignore storage error
  }
}

export function getSidebarCollapsedSnapshot(): boolean {
  if (typeof window === "undefined") return false;
  try {
    return window.localStorage.getItem(SIDEBAR_PREF_KEY) === "1";
  } catch {
    return false;
  }
}

export function subscribePolicyHistoryStore(onChange: () => void): () => void {
  if (typeof window === "undefined") return () => {};
  const onStorage = (e: StorageEvent) => {
    if (e.key === null || e.key === POLICY_HISTORY_KEY) onChange();
  };
  window.addEventListener("storage", onStorage);
  window.addEventListener(POLICY_HISTORY_EVENT, onChange);
  return () => {
    window.removeEventListener("storage", onStorage);
    window.removeEventListener(POLICY_HISTORY_EVENT, onChange);
  };
}

export function getAllPolicyHistorySnapshot(): PolicyChangeRecord[] {
  if (typeof window === "undefined") return EMPTY_HISTORY;
  try {
    const raw = window.localStorage.getItem(POLICY_HISTORY_KEY);
    if (raw === cachedHistRaw) return cachedHist;
    cachedHistRaw = raw;
    if (!raw) {
      cachedHist = EMPTY_HISTORY;
      return cachedHist;
    }
    const parsed: unknown = JSON.parse(raw);
    cachedHist = Array.isArray(parsed) ? (parsed as PolicyChangeRecord[]) : EMPTY_HISTORY;
    return cachedHist;
  } catch {
    return EMPTY_HISTORY;
  }
}

export function appendPolicyHistoryRecords(records: PolicyChangeRecord[]): void {
  if (typeof window === "undefined" || records.length === 0) return;
  const current = getAllPolicyHistorySnapshot();
  const next = [...records, ...current].slice(0, 100);
  window.localStorage.setItem(POLICY_HISTORY_KEY, JSON.stringify(next));
  cachedHistRaw = undefined;
  window.dispatchEvent(new Event(POLICY_HISTORY_EVENT));
}

export interface SettingsDraft {
  // Financial Policies
  maxPerOperationUsdc: string;
  maxDailySpendUsdc: string;
  maxCapitalExpenditureUsdc: string;
  maxExecutionCostUsdc: string;
  maxIntelligenceBudgetUsdc: string;
  maxSlippageBps: string;
  minTreasuryReserveUsdc: string;
  // Permissions
  allowHederaLocalDefi: boolean;
  allowUniswapSourcing: boolean;
  allowCrossChainFunding: boolean;
  allowMixedFunding: boolean;
  allowX402Evidence: boolean;
  requireHumanApproval: boolean;
  executionPaused: boolean;
  paidEvidencePaused: boolean;
  // Workspace
  workspaceName: string;
  settlementAccountId: string;
  externalFundingAccountAddress: string;
  defaultSettlementAsset: SettlementAsset;
  environment: HederaEnvironment;
  externalFundingEnvironment: UnichainEnvironment;
  displayCurrency: DisplayCurrency;
  // Preferences
  timezone: "local" | "UTC";
  numberFormat: "standard" | "compact";
  notifyFinancial: boolean;
  notifyEvidenceExpiry: boolean;
  notifyExecutionSettlement: boolean;
  sidebarCollapsed: boolean;
}

export function createSettingsDraft(
  ws: TreasuryWorkspace,
  prefs: AppPreferences,
  sidebarCollapsed: boolean
): SettingsDraft {
  const p = ws.policy;
  const capEx = p.maxCapitalExpenditureUsdc ?? p.maxDailySpendUsdc;
  const execCost = p.maxExecutionCostUsdc ?? Math.min(p.maxPerOperationUsdc, 10);
  return {
    maxPerOperationUsdc: String(p.maxPerOperationUsdc),
    maxDailySpendUsdc: String(p.maxDailySpendUsdc),
    maxCapitalExpenditureUsdc: String(capEx),
    maxExecutionCostUsdc: String(execCost),
    maxIntelligenceBudgetUsdc: String(p.maxIntelligenceBudgetUsdc),
    maxSlippageBps: String(p.maxSlippageBps ?? 100),
    minTreasuryReserveUsdc: String(p.minTreasuryReserveUsdc ?? 0),
    allowHederaLocalDefi: p.allowedOperations.includes("local-swap"),
    allowUniswapSourcing: p.allowUniswapSourcing ?? p.allowCrossChainFunding,
    allowCrossChainFunding: p.allowCrossChainFunding,
    allowMixedFunding: p.allowMixedFunding ?? p.allowCrossChainFunding,
    allowX402Evidence: p.allowX402Evidence ?? false,
    requireHumanApproval: p.requireHumanApproval,
    executionPaused: Boolean(p.executionPaused),
    paidEvidencePaused: Boolean(p.paidEvidencePaused),
    workspaceName: ws.name,
    settlementAccountId: ws.settlementAccountId,
    externalFundingAccountAddress: ws.externalFundingAccountAddress ?? "",
    defaultSettlementAsset: ws.defaultSettlementAsset,
    environment: ws.environment,
    externalFundingEnvironment:
      ws.externalFundingEnvironment ??
      (ws.environment === "mainnet" ? "unichain-mainnet" : "unichain-sepolia"),
    displayCurrency: ws.displayCurrency,
    timezone: prefs.timezone,
    numberFormat: prefs.numberFormat,
    notifyFinancial: prefs.notifyFinancial,
    notifyEvidenceExpiry: prefs.notifyEvidenceExpiry,
    notifyExecutionSettlement: prefs.notifyExecutionSettlement,
    sidebarCollapsed,
  };
}

export function validateSettingsDraft(draft: SettingsDraft): string[] {
  const errs: string[] = [];
  const maxOp = Number.parseFloat(draft.maxPerOperationUsdc);
  const maxDaily = Number.parseFloat(draft.maxDailySpendUsdc);
  const maxCapEx = Number.parseFloat(draft.maxCapitalExpenditureUsdc);
  const maxExec = Number.parseFloat(draft.maxExecutionCostUsdc);
  const maxIntel = Number.parseFloat(draft.maxIntelligenceBudgetUsdc);
  const maxSlip = Number.parseFloat(draft.maxSlippageBps);
  const minRes = Number.parseFloat(draft.minTreasuryReserveUsdc);

  if (!Number.isFinite(maxOp) || maxOp <= 0) {
    errs.push("Max spending per operation must be > 0 USDC.");
  }
  if (!Number.isFinite(maxDaily) || maxDaily < maxOp) {
    errs.push("Max daily spending must be >= max per operation.");
  }
  if (!Number.isFinite(maxCapEx) || maxCapEx <= 0 || maxCapEx > maxDaily) {
    errs.push("Max capital expenditure must be > 0 and <= daily spending limit.");
  }
  if (!Number.isFinite(maxExec) || maxExec <= 0 || maxExec > maxOp) {
    errs.push("Max execution cost must be > 0 and <= max per operation.");
  }
  if (!Number.isFinite(maxIntel) || maxIntel < 0) {
    errs.push("Intelligence acquisition budget cannot be negative.");
  }
  if (!Number.isFinite(maxSlip) || maxSlip <= 0 || maxSlip > 1000) {
    errs.push("Max permitted slippage must be between 1 and 1000 bps.");
  }
  if (!Number.isFinite(minRes) || minRes < 0) {
    errs.push("Minimum treasury reserve cannot be negative.");
  }
  if (draft.workspaceName.trim().length < 2) {
    errs.push("Workspace name must be at least 2 characters.");
  }
  if (!isValidHederaAccountId(draft.settlementAccountId.trim())) {
    errs.push("Primary Hedera settlement account ID must match 0.0.x.");
  }
  const extAddr = draft.externalFundingAccountAddress.trim();
  if (extAddr && !isAddress(extAddr, { strict: false })) {
    errs.push("External EVM funding address must be a valid 0x address.");
  }
  if (
    (draft.allowCrossChainFunding || draft.allowMixedFunding || draft.allowUniswapSourcing) &&
    !extAddr
  ) {
    errs.push(
      "Cross-chain / Uniswap / Mixed permissions require a configured external EVM address."
    );
  }
  return errs;
}

export function buildNextWorkspaceFromDraft(
  prev: TreasuryWorkspace,
  draft: SettingsDraft,
  nowIso = new Date().toISOString()
): {
  nextWorkspace: TreasuryWorkspace;
  nextPrefs: AppPreferences;
  changes: PolicyChangeRecord[];
  envOrAccountChanged: boolean;
} {
  const maxOp = Number.parseFloat(draft.maxPerOperationUsdc);
  const maxDaily = Number.parseFloat(draft.maxDailySpendUsdc);
  const maxCapEx = Number.parseFloat(draft.maxCapitalExpenditureUsdc);
  const maxExec = Number.parseFloat(draft.maxExecutionCostUsdc);
  const maxIntel = Number.parseFloat(draft.maxIntelligenceBudgetUsdc);
  const maxSlip = Number.parseFloat(draft.maxSlippageBps);
  const minRes = Number.parseFloat(draft.minTreasuryReserveUsdc);

  const nextSettAcc = draft.settlementAccountId.trim();
  const nextExtAddr = draft.externalFundingAccountAddress.trim();
  const envOrAccountChanged =
    prev.environment !== draft.environment ||
    prev.settlementAccountId !== nextSettAcc;

  // Switching account or Hedera environment must not silently carry over external/cross-chain allowances
  const effectiveCrossChain = envOrAccountChanged
    ? false
    : draft.allowCrossChainFunding && Boolean(nextExtAddr);

  const nextOps: FinancialPolicy["allowedOperations"] = [
    "balance-read",
    "quote-discovery",
    ...(draft.allowHederaLocalDefi ? (["local-swap"] as const) : []),
    ...(!draft.executionPaused && draft.allowHederaLocalDefi
      ? (["settlement-transfer"] as const)
      : []),
  ];

  const nextPolicy: FinancialPolicy = {
    maxPerOperationUsdc: maxOp,
    maxDailySpendUsdc: maxDaily,
    maxCapitalExpenditureUsdc: maxCapEx,
    maxExecutionCostUsdc: maxExec,
    maxIntelligenceBudgetUsdc: maxIntel,
    maxSlippageBps: maxSlip,
    minTreasuryReserveUsdc: minRes,
    requireHumanApproval: draft.requireHumanApproval,
    allowedExecutionNetworks: effectiveCrossChain ? ["hedera", "unichain"] : ["hedera"],
    allowedOperations: nextOps,
    allowCrossChainFunding: effectiveCrossChain,
    allowMixedFunding: effectiveCrossChain && draft.allowMixedFunding,
    allowUniswapSourcing: effectiveCrossChain && draft.allowUniswapSourcing,
    allowX402Evidence: envOrAccountChanged
      ? false
      : draft.allowX402Evidence && !draft.paidEvidencePaused,
    delegatedExecutionRequested: false,
    executionPaused: draft.executionPaused,
    paidEvidencePaused: draft.paidEvidencePaused,
    boundAccountId: envOrAccountChanged ? null : prev.policy.boundAccountId,
  };

  const nextWorkspace: TreasuryWorkspace = {
    ...prev,
    name: draft.workspaceName.trim(),
    environment: draft.environment,
    settlementAccountId: nextSettAcc,
    defaultSettlementAsset: draft.defaultSettlementAsset,
    displayCurrency: draft.displayCurrency,
    externalFundingNetwork: nextExtAddr ? "unichain" : undefined,
    externalFundingEnvironment: nextExtAddr
      ? draft.externalFundingEnvironment
      : undefined,
    externalFundingAccountAddress: nextExtAddr || undefined,
    policy: nextPolicy,
    updatedAt: nowIso,
  };

  const changes: PolicyChangeRecord[] = [];
  const track = (label: string, oldVal: string | number | boolean, newVal: string | number | boolean) => {
    if (String(oldVal) !== String(newVal)) {
      changes.push({
        id: `pol_${Math.random().toString(36).slice(2, 10)}_${Date.now()}`,
        workspaceId: prev.id,
        mode: prev.mode,
        environment: draft.environment,
        fieldLabel: label,
        previousValue: String(oldVal),
        updatedValue: String(newVal),
        timestampIso: nowIso,
        authorizationRef: null,
      });
    }
  };

  track("Max Spend / Operation", prev.policy.maxPerOperationUsdc, maxOp);
  track("Max Daily Spending", prev.policy.maxDailySpendUsdc, maxDaily);
  track(
    "Max Capital Expenditure",
    prev.policy.maxCapitalExpenditureUsdc ?? prev.policy.maxDailySpendUsdc,
    maxCapEx
  );
  track(
    "Max Execution Cost",
    prev.policy.maxExecutionCostUsdc ?? Math.min(prev.policy.maxPerOperationUsdc, 10),
    maxExec
  );
  track("Intel Acquisition Cap", prev.policy.maxIntelligenceBudgetUsdc, maxIntel);
  track("Max Slippage (bps)", prev.policy.maxSlippageBps ?? 100, maxSlip);
  track("Min Treasury Reserve", prev.policy.minTreasuryReserveUsdc ?? 0, minRes);
  track("Human Approval Required", prev.policy.requireHumanApproval, draft.requireHumanApproval);
  track("Cross-Chain Funding", prev.policy.allowCrossChainFunding, effectiveCrossChain);
  track("Execution Paused", Boolean(prev.policy.executionPaused), draft.executionPaused);
  track("Paid Evidence Paused", Boolean(prev.policy.paidEvidencePaused), draft.paidEvidencePaused);
  if (envOrAccountChanged) {
    track(
      "Environment / Account Reset",
      `${prev.environment}:${prev.settlementAccountId}`,
      `${draft.environment}:${nextSettAcc}`
    );
  }

  return {
    nextWorkspace,
    nextPrefs: {
      timezone: draft.timezone,
      numberFormat: draft.numberFormat,
      notifyFinancial: draft.notifyFinancial,
      notifyEvidenceExpiry: draft.notifyEvidenceExpiry,
      notifyExecutionSettlement: draft.notifyExecutionSettlement,
    },
    changes,
    envOrAccountChanged,
  };
}

export function buildApprovedInfrastructure(
  ws: TreasuryWorkspace
): ApprovedInfraRow[] {
  const hederaNet = HEDERA_NETWORKS[ws.environment];
  const unichainNet =
    UNICHAIN_NETWORKS[ws.externalFundingEnvironment ?? "unichain-sepolia"];
  const crossEnabled = ws.policy.allowCrossChainFunding;

  return [
    {
      id: "infra-hedera",
      name: hederaNet.name,
      kind: "Network",
      authorizationStatus: "Authorized",
      availability: "Supported (Read-Only)",
      restrictions: "Destination settlement account queries enabled; signing offline",
    },
    {
      id: "infra-saucerswap",
      name: "SaucerSwap (Hedera DEX)",
      kind: "Protocol",
      authorizationStatus: ws.policy.allowedOperations.includes("local-swap")
        ? "Authorized"
        : "Restricted",
      availability: "Pending Backend",
      restrictions: `Local Hedera swaps capped at ${ws.policy.maxSlippageBps ?? 100} bps slippage`,
    },
    {
      id: "infra-unichain",
      name: unichainNet.name,
      kind: "Network",
      authorizationStatus:
        ws.externalFundingAccountAddress && crossEnabled
          ? "Authorized"
          : "Restricted",
      availability: ws.externalFundingAccountAddress
        ? "Supported (Read-Only)"
        : "Unavailable",
      restrictions: "External sourcing only — never counts as Hedera finality",
    },
    {
      id: "infra-uniswap",
      name: "Uniswap (Unichain Sourcing DEX)",
      kind: "Protocol",
      authorizationStatus:
        ws.policy.allowUniswapSourcing && crossEnabled
          ? "Authorized"
          : "Restricted",
      availability: "Pending Backend",
      restrictions: "Capital sourcing swap leg only (not a cross-chain bridge)",
    },
    {
      id: "infra-bridge",
      name: "Unichain -> Hedera Transfer Route",
      kind: "Transfer Route",
      authorizationStatus: "Proposed (Unverified)",
      availability: "Pending Backend",
      restrictions: "Unverified end-to-end; cross-chain execution awaits Phase 04+",
    },
  ];
}

export function getWalletAuthoritySummary(
  ws: TreasuryWorkspace,
  wallets: ConnectedWallet
) {
  const hederaConnected =
    wallets.hedera.connected && wallets.hedera.accountId === ws.settlementAccountId;
  return {
    connectedWalletLabel: wallets.hedera.connected
      ? `${wallets.hedera.walletName ?? "Hedera"} (${wallets.hedera.accountId})`
      : "None connected",
    accessMode: hederaConnected
      ? "Read-only session linked (identity only — zero spend authority)"
      : "Disconnected / Read-only Mirror queries",
    humanApprovalStatus: ws.policy.requireHumanApproval
      ? "Required on every transaction"
      : "Policy bounds requested (enforced only when backend connects)",
    delegatedSigningStatus: "Disabled (No autonomous smart contract delegation verified)",
    authorizedScope: ws.policy.executionPaused
      ? "Paused by emergency control (new execution disabled)"
      : ws.policy.allowedOperations.join(", "),
  };
}
