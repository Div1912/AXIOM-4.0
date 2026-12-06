import { clearWalletObjectivesStorage, getAllObjectivesSnapshot } from "@/lib/objectives";
import { apiRequest } from "@/lib/supabase";
import { clearWalletObligationsStorage, getAllStoredObligationsSnapshot } from "@/lib/treasury-management";
import { getAllStoredProvidersSnapshot } from "@/lib/trust-center";
import type {
  FinancialPolicy,
  HederaEnvironment,
  OnboardingMode,
  TreasuryWorkspace,
  WorkspaceStoreState,
} from "@/types/onboarding";

const STORAGE_KEY = "axiom.treasury.workspaces.v1";

export const DEFAULT_FINANCIAL_POLICY: FinancialPolicy = {
  maxPerOperationUsdc: 100,
  maxDailySpendUsdc: 500,
  maxCapitalExpenditureUsdc: 500,
  maxExecutionCostUsdc: 10,
  maxIntelligenceBudgetUsdc: 0.5,
  maxSlippageBps: 100,
  minTreasuryReserveUsdc: 0,
  requireHumanApproval: true,
  allowedExecutionNetworks: ["hedera"],
  allowedOperations: ["balance-read", "quote-discovery", "local-swap", "settlement-transfer"],
  allowCrossChainFunding: false,
  allowMixedFunding: false,
  allowUniswapSourcing: false,
  allowX402Evidence: false,
  delegatedExecutionRequested: false,
  executionPaused: false,
  paidEvidencePaused: false,
  boundAccountId: null,
};

export interface WorkspaceStorageAdapter {
  load(): WorkspaceStoreState;
  save(state: WorkspaceStoreState): void;
  clear(): void;
}

function emptyStore(): WorkspaceStoreState {
  return {
    version: 1,
    activeWorkspaceId: null,
    workspaces: [],
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function sanitizePolicy(raw: unknown): FinancialPolicy {
  if (!isRecord(raw)) return { ...DEFAULT_FINANCIAL_POLICY };
  const maxPerOp =
    typeof raw.maxPerOperationUsdc === "number" &&
    Number.isFinite(raw.maxPerOperationUsdc) &&
    raw.maxPerOperationUsdc > 0
      ? raw.maxPerOperationUsdc
      : DEFAULT_FINANCIAL_POLICY.maxPerOperationUsdc;
  const maxDaily =
    typeof raw.maxDailySpendUsdc === "number" &&
    Number.isFinite(raw.maxDailySpendUsdc) &&
    raw.maxDailySpendUsdc >= maxPerOp
      ? raw.maxDailySpendUsdc
      : Math.max(maxPerOp, DEFAULT_FINANCIAL_POLICY.maxDailySpendUsdc);
  const maxIntel =
    typeof raw.maxIntelligenceBudgetUsdc === "number" &&
    Number.isFinite(raw.maxIntelligenceBudgetUsdc) &&
    raw.maxIntelligenceBudgetUsdc >= 0
      ? raw.maxIntelligenceBudgetUsdc
      : DEFAULT_FINANCIAL_POLICY.maxIntelligenceBudgetUsdc;

  const allowedNetworks = Array.isArray(raw.allowedExecutionNetworks)
    ? raw.allowedExecutionNetworks.filter(
        (n): n is "hedera" | "unichain" => n === "hedera" || n === "unichain"
      )
    : DEFAULT_FINANCIAL_POLICY.allowedExecutionNetworks;

  const allowedOperations = Array.isArray(raw.allowedOperations)
    ? raw.allowedOperations.filter(
        (
          op
        ): op is
          | "balance-read"
          | "quote-discovery"
          | "local-swap"
          | "settlement-transfer" =>
          op === "balance-read" ||
          op === "quote-discovery" ||
          op === "local-swap" ||
          op === "settlement-transfer"
      )
    : DEFAULT_FINANCIAL_POLICY.allowedOperations;

  const maxCapEx =
    typeof raw.maxCapitalExpenditureUsdc === "number" &&
    Number.isFinite(raw.maxCapitalExpenditureUsdc) &&
    raw.maxCapitalExpenditureUsdc > 0
      ? raw.maxCapitalExpenditureUsdc
      : maxDaily;
  const maxExecCost =
    typeof raw.maxExecutionCostUsdc === "number" &&
    Number.isFinite(raw.maxExecutionCostUsdc) &&
    raw.maxExecutionCostUsdc > 0
      ? raw.maxExecutionCostUsdc
      : Math.min(maxPerOp, 10);
  const maxSlip =
    typeof raw.maxSlippageBps === "number" &&
    Number.isFinite(raw.maxSlippageBps) &&
    raw.maxSlippageBps > 0 &&
    raw.maxSlippageBps <= 1000
      ? raw.maxSlippageBps
      : 100;
  const minRes =
    typeof raw.minTreasuryReserveUsdc === "number" &&
    Number.isFinite(raw.minTreasuryReserveUsdc) &&
    raw.minTreasuryReserveUsdc >= 0
      ? raw.minTreasuryReserveUsdc
      : 0;
  const allowCross =
    typeof raw.allowCrossChainFunding === "boolean"
      ? raw.allowCrossChainFunding
      : false;

  return {
    maxPerOperationUsdc: maxPerOp,
    maxDailySpendUsdc: maxDaily,
    maxCapitalExpenditureUsdc: maxCapEx,
    maxExecutionCostUsdc: maxExecCost,
    maxIntelligenceBudgetUsdc: maxIntel,
    maxSlippageBps: maxSlip,
    minTreasuryReserveUsdc: minRes,
    requireHumanApproval:
      typeof raw.requireHumanApproval === "boolean"
        ? raw.requireHumanApproval
        : true,
    allowedExecutionNetworks:
      allowedNetworks.length > 0 ? allowedNetworks : ["hedera"],
    allowedOperations:
      allowedOperations.length > 0
        ? allowedOperations
        : ["balance-read", "quote-discovery"],
    allowCrossChainFunding: allowCross,
    allowMixedFunding:
      typeof raw.allowMixedFunding === "boolean"
        ? raw.allowMixedFunding && allowCross
        : allowCross,
    allowUniswapSourcing:
      typeof raw.allowUniswapSourcing === "boolean"
        ? raw.allowUniswapSourcing && allowCross
        : allowCross,
    allowX402Evidence:
      typeof raw.allowX402Evidence === "boolean"
        ? raw.allowX402Evidence
        : false,
    delegatedExecutionRequested: false,
    executionPaused: Boolean(raw.executionPaused),
    paidEvidencePaused: Boolean(raw.paidEvidencePaused),
    boundAccountId:
      typeof raw.boundAccountId === "string" ? raw.boundAccountId : null,
  };
}

/**
 * Strips any unexpected fields so only non-sensitive workspace preferences
 * can ever be persisted to browser storage.
 */
function sanitizeWorkspace(raw: unknown): TreasuryWorkspace | null {
  if (!isRecord(raw)) return null;
  if (
    typeof raw.id !== "string" ||
    typeof raw.name !== "string" ||
    typeof raw.settlementAccountId !== "string"
  ) {
    return null;
  }

  const environment: HederaEnvironment =
    raw.environment === "mainnet" ? "mainnet" : "testnet";
  const mode: OnboardingMode = raw.mode === "demo" ? "demo" : "wallet";
  const defaultSettlementAsset =
    raw.defaultSettlementAsset === "HBAR" ? "HBAR" : "USDC";
  const displayCurrency =
    raw.displayCurrency === "EUR" || raw.displayCurrency === "GBP"
      ? raw.displayCurrency
      : "USD";

  const sanitized: TreasuryWorkspace = {
    id: raw.id,
    name: raw.name.trim(),
    environment,
    settlementNetwork: "hedera",
    settlementAccountId: raw.settlementAccountId.trim(),
    defaultSettlementAsset,
    displayCurrency,
    mode,
    policy: sanitizePolicy(raw.policy),
    completedOnboarding: Boolean(raw.completedOnboarding),
    createdAt:
      typeof raw.createdAt === "string"
        ? raw.createdAt
        : new Date().toISOString(),
    updatedAt:
      typeof raw.updatedAt === "string"
        ? raw.updatedAt
        : new Date().toISOString(),
  };

  if (
    raw.externalFundingNetwork === "unichain" &&
    typeof raw.externalFundingAccountAddress === "string" &&
    raw.externalFundingAccountAddress.startsWith("0x")
  ) {
    sanitized.externalFundingNetwork = "unichain";
    sanitized.externalFundingAccountAddress = raw.externalFundingAccountAddress;
    sanitized.externalFundingEnvironment =
      raw.externalFundingEnvironment === "unichain-mainnet"
        ? "unichain-mainnet"
        : "unichain-sepolia";
  }

  return isValidTreasuryWorkspace(sanitized) ? sanitized : null;
}

export function isValidTreasuryWorkspace(
  workspace: TreasuryWorkspace | null | undefined
): workspace is TreasuryWorkspace {
  if (!workspace) return false;
  return (
    workspace.id.trim().length > 0 &&
    workspace.name.trim().length >= 2 &&
    /^\d+\.\d+\.\d+$/.test(workspace.settlementAccountId.trim()) &&
    workspace.settlementNetwork === "hedera" &&
    workspace.completedOnboarding
  );
}

export function generateWorkspaceId(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return `axiom_ws_${crypto.randomUUID().slice(0, 12)}`;
  }
  return `axiom_ws_${Date.now().toString(36)}_${Math.random()
    .toString(36)
    .slice(2, 8)}`;
}

export const localWorkspaceStorage: WorkspaceStorageAdapter = {
  load(): WorkspaceStoreState {
    if (typeof window === "undefined") return emptyStore();
    try {
      const raw = window.localStorage.getItem(STORAGE_KEY);
      if (!raw) return emptyStore();
      const parsed: unknown = JSON.parse(raw);
      if (!isRecord(parsed) || !Array.isArray(parsed.workspaces)) {
        return emptyStore();
      }
      const workspaces = parsed.workspaces
        .map(sanitizeWorkspace)
        .filter((w): w is TreasuryWorkspace => w !== null);
      const activeId =
        typeof parsed.activeWorkspaceId === "string" &&
        workspaces.some((w) => w.id === parsed.activeWorkspaceId)
          ? parsed.activeWorkspaceId
          : workspaces[0]?.id ?? null;

      return {
        version: 1,
        activeWorkspaceId: activeId,
        workspaces,
      };
    } catch {
      return emptyStore();
    }
  },

  save(state: WorkspaceStoreState): void {
    if (typeof window === "undefined") return;
    try {
      const sanitizedWorkspaces = state.workspaces
        .map(sanitizeWorkspace)
        .filter((w): w is TreasuryWorkspace => w !== null);
      const payload: WorkspaceStoreState = {
        version: 1,
        activeWorkspaceId: state.activeWorkspaceId,
        workspaces: sanitizedWorkspaces,
      };
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify(payload));
    } catch {
      // Ignore storage quota or private browsing errors gracefully
    }
  },

  clear(): void {
    if (typeof window === "undefined") return;
    try {
      window.localStorage.removeItem(STORAGE_KEY);
    } catch {
      // Ignore storage errors
    }
  },
};

const WORKSPACE_STORE_EVENT = "axiom-workspace-store-change";

function notifyWorkspaceStoreChange(): void {
  if (typeof window !== "undefined") {
    window.dispatchEvent(new Event(WORKSPACE_STORE_EVENT));
  }
}

export function subscribeWorkspaceStore(onStoreChange: () => void): () => void {
  if (typeof window === "undefined") return () => {};
  const handleStorage = (e: StorageEvent) => {
    if (e.key === null || e.key === STORAGE_KEY) {
      onStoreChange();
    }
  };
  window.addEventListener("storage", handleStorage);
  window.addEventListener(WORKSPACE_STORE_EVENT, onStoreChange);
  return () => {
    window.removeEventListener("storage", handleStorage);
    window.removeEventListener(WORKSPACE_STORE_EVENT, onStoreChange);
  };
}

let cachedRawSnapshot: string | null | undefined = undefined;
let cachedParsedWorkspace: TreasuryWorkspace | null = null;
let cachedListRawSnapshot: string | null | undefined = undefined;
let cachedParsedWorkspaces: TreasuryWorkspace[] = [];

export function getActiveWorkspaceSnapshot(): TreasuryWorkspace | null {
  if (typeof window === "undefined") return null;
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (raw === cachedRawSnapshot) {
      return cachedParsedWorkspace;
    }
    cachedRawSnapshot = raw;
    cachedParsedWorkspace = getActiveWorkspace();
    return cachedParsedWorkspace;
  } catch {
    return null;
  }
}

export function getWorkspacesSnapshot(): TreasuryWorkspace[] {
  if (typeof window === "undefined") return [];
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (raw === cachedListRawSnapshot) {
      return cachedParsedWorkspaces;
    }
    cachedListRawSnapshot = raw;
    cachedParsedWorkspaces = localWorkspaceStorage
      .load()
      .workspaces.filter(isValidTreasuryWorkspace);
    return cachedParsedWorkspaces;
  } catch {
    return [];
  }
}

export function upsertWorkspace(workspace: TreasuryWorkspace): WorkspaceStoreState {
  const current = localWorkspaceStorage.load();
  const nextList = [
    workspace,
    ...current.workspaces.filter((item) => item.id !== workspace.id),
  ];
  const nextStore: WorkspaceStoreState = {
    version: 1,
    activeWorkspaceId: workspace.id,
    workspaces: nextList,
  };
  localWorkspaceStorage.save(nextStore);
  cachedRawSnapshot = undefined;
  cachedListRawSnapshot = undefined;
  notifyWorkspaceStoreChange();
  return nextStore;
}

export function setActiveWorkspaceId(workspaceId: string): TreasuryWorkspace | null {
  const current = localWorkspaceStorage.load();
  const target = current.workspaces.find((w) => w.id === workspaceId);
  if (!isValidTreasuryWorkspace(target)) return null;
  localWorkspaceStorage.save({
    ...current,
    activeWorkspaceId: target.id,
  });
  cachedRawSnapshot = undefined;
  cachedListRawSnapshot = undefined;
  notifyWorkspaceStoreChange();
  return target;
}

export function getActiveWorkspace(): TreasuryWorkspace | null {
  const store = localWorkspaceStorage.load();
  if (!store.activeWorkspaceId) return null;
  const match = store.workspaces.find((w) => w.id === store.activeWorkspaceId);
  return isValidTreasuryWorkspace(match) ? match : null;
}

export function clearActiveWorkspace(): void {
  localWorkspaceStorage.clear();
  cachedRawSnapshot = undefined;
  cachedListRawSnapshot = undefined;
  notifyWorkspaceStoreChange();
}

/** Creates or retrieves the genuine workspace server-side; clears migrated local objectives/obligations cleanly. */
export async function importWorkspace(workspace: TreasuryWorkspace) {
  const res = await apiRequest<{ workspace: { id: string } }>("/api/workspaces", {
    workspace,
    objectives: getAllObjectivesSnapshot(),
    obligations: getAllStoredObligationsSnapshot(),
    providers: getAllStoredProvidersSnapshot(),
  });
  if ("data" in res) {
    clearWalletObjectivesStorage(workspace.id);
    clearWalletObligationsStorage(workspace.id);
  }
  return res;
}

/** Purges genuine wallet workspaces & financial records from local storage on sign-out or user switch (keeps demo data). */
export function purgeAuthenticatedLocalSessionData(): void {
  if (typeof window === "undefined") return;
  const current = localWorkspaceStorage.load();
  const demoOnly = current.workspaces.filter((w) => w.mode === "demo");
  const nextActive = demoOnly.some((w) => w.id === current.activeWorkspaceId)
    ? current.activeWorkspaceId
    : (demoOnly[0]?.id ?? null);
  localWorkspaceStorage.save({ version: 1, activeWorkspaceId: nextActive, workspaces: demoOnly });
  cachedRawSnapshot = undefined;
  cachedListRawSnapshot = undefined;
  clearWalletObjectivesStorage();
  clearWalletObligationsStorage();
  notifyWorkspaceStoreChange();
}
