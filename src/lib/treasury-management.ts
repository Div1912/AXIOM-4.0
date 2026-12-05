import {
  getEvmChainLabel,
  HEDERA_NETWORKS,
  isValidHederaAccountId,
  UNICHAIN_NETWORKS,
} from "@/lib/networks";
import {
  assetDecimals,
  decimalToBaseUnits,
  getObjectivesForWorkspace,
  type StoredFinancialObjective,
} from "@/lib/objectives";
import {
  computeSharePercent,
  formatIntegerTokenUnits,
  formatMicroUsd,
  parseBaseUnits,
  type ObligationStatus,
  type TreasuryObligation,
} from "@/lib/treasury-overview";
import type {
  ConnectedWallet,
  HederaAccountInspection,
  HederaEnvironment,
  OnboardingMode,
  QueryDataStatus,
  SettlementAsset,
  TreasuryWorkspace,
  UnichainAccountInspection,
} from "@/types/onboarding";

const ZERO = BigInt(0);
const OBLIGATIONS_STORAGE_KEY = "axiom.treasury.obligations.v1";
const OBLIGATIONS_EVENT = "axiom-treasury-obligations-change";

export interface StoredTreasuryObligation {
  id: string;
  workspaceId: string;
  mode: OnboardingMode;
  environment: HederaEnvironment;
  name: string;
  asset: SettlementAsset;
  amountBaseUnits: string;
  amountFormatted: string;
  settlementNetwork: "hedera";
  destinationAccountId: string;
  deadlineIso: string;
  status: "active" | "cancelled";
  createdAt: string;
  updatedAt: string;
}

const EMPTY_OBLIGATIONS: StoredTreasuryObligation[] = [];
let cachedOblRaw: string | null | undefined = undefined;
let cachedOblList: StoredTreasuryObligation[] = EMPTY_OBLIGATIONS;

function notifyObligationsChange(): void {
  if (typeof window !== "undefined") {
    window.dispatchEvent(new Event(OBLIGATIONS_EVENT));
  }
}

export function subscribeTreasuryObligationsStore(
  onChange: () => void
): () => void {
  if (typeof window === "undefined") return () => {};
  const onStorage = (e: StorageEvent) => {
    if (e.key === null || e.key === OBLIGATIONS_STORAGE_KEY) onChange();
  };
  window.addEventListener("storage", onStorage);
  window.addEventListener(OBLIGATIONS_EVENT, onChange);
  return () => {
    window.removeEventListener("storage", onStorage);
    window.removeEventListener(OBLIGATIONS_EVENT, onChange);
  };
}

function isValidStoredObligation(item: unknown): item is StoredTreasuryObligation {
  if (typeof item !== "object" || item === null) return false;
  const o = item as Record<string, unknown>;
  return (
    typeof o.id === "string" &&
    typeof o.workspaceId === "string" &&
    (o.mode === "demo" || o.mode === "wallet") &&
    (o.environment === "testnet" || o.environment === "mainnet") &&
    typeof o.name === "string" &&
    (o.asset === "USDC" || o.asset === "HBAR") &&
    typeof o.amountBaseUnits === "string" &&
    /^\d+$/.test(o.amountBaseUnits) &&
    typeof o.destinationAccountId === "string" &&
    typeof o.deadlineIso === "string" &&
    (o.status === "active" || o.status === "cancelled")
  );
}

export function getAllStoredObligationsSnapshot(): StoredTreasuryObligation[] {
  if (typeof window === "undefined") return EMPTY_OBLIGATIONS;
  try {
    const raw = window.localStorage.getItem(OBLIGATIONS_STORAGE_KEY);
    if (raw === cachedOblRaw) return cachedOblList;
    cachedOblRaw = raw;
    if (!raw) {
      cachedOblList = EMPTY_OBLIGATIONS;
      return cachedOblList;
    }
    const parsed: unknown = JSON.parse(raw);
    cachedOblList = Array.isArray(parsed)
      ? parsed.filter(isValidStoredObligation)
      : EMPTY_OBLIGATIONS;
    return cachedOblList;
  } catch {
    return EMPTY_OBLIGATIONS;
  }
}

export function getStoredObligationsForWorkspace(
  workspace: TreasuryWorkspace,
  all: StoredTreasuryObligation[],
  includeCancelled = false
): StoredTreasuryObligation[] {
  return all.filter(
    (item) =>
      item.workspaceId === workspace.id &&
      item.mode === workspace.mode &&
      item.environment === workspace.environment &&
      (includeCancelled || item.status !== "cancelled")
  );
}

export function saveStoredObligation(
  obligation: StoredTreasuryObligation
): void {
  if (typeof window === "undefined") return;
  const current = getAllStoredObligationsSnapshot();
  const next = [
    obligation,
    ...current.filter((item) => item.id !== obligation.id),
  ];
  window.localStorage.setItem(OBLIGATIONS_STORAGE_KEY, JSON.stringify(next));
  cachedOblRaw = undefined;
  notifyObligationsChange();
}

export function cancelStoredObligation(id: string): void {
  if (typeof window === "undefined") return;
  const current = getAllStoredObligationsSnapshot();
  const next = current.map((item) =>
    item.id === id
      ? {
          ...item,
          status: "cancelled" as const,
          updatedAt: new Date().toISOString(),
        }
      : item
  );
  window.localStorage.setItem(OBLIGATIONS_STORAGE_KEY, JSON.stringify(next));
  cachedOblRaw = undefined;
  notifyObligationsChange();
}

export function clearWalletObligationsStorage(workspaceId?: string): void {
  if (typeof window === "undefined") return;
  const current = getAllStoredObligationsSnapshot();
  const next = current.filter((item) =>
    workspaceId ? !(item.workspaceId === workspaceId && item.mode === "wallet") : item.mode !== "wallet"
  );
  if (next.length === current.length) return;
  try {
    window.localStorage.setItem(OBLIGATIONS_STORAGE_KEY, JSON.stringify(next));
    cachedOblRaw = undefined;
    notifyObligationsChange();
  } catch {
    // Ignore storage error
  }
}

export function generateObligationId(): string {
  if (
    typeof crypto !== "undefined" &&
    typeof crypto.randomUUID === "function"
  ) {
    return `axiom_obl_${crypto.randomUUID().slice(0, 10)}`;
  }
  return `axiom_obl_${Date.now().toString(36)}`;
}

export function validateObligationInput(params: {
  name: string;
  amountRaw: string;
  asset: SettlementAsset;
  destinationAccountId: string;
  deadlineIso: string;
  nowMs?: number;
}): {
  valid: boolean;
  errors: string[];
  amountBaseUnits: bigint | null;
} {
  const { name, amountRaw, asset, destinationAccountId, deadlineIso } = params;
  const nowMs = params.nowMs ?? Date.now();
  const errors: string[] = [];

  if (!name.trim()) {
    errors.push("Obligation name is required.");
  }

  const decimals = assetDecimals(asset);
  const amountBaseUnits = decimalToBaseUnits(amountRaw, decimals);
  if (amountBaseUnits === null || amountBaseUnits <= ZERO) {
    errors.push(`Enter a positive ${asset} amount.`);
  }

  if (!isValidHederaAccountId(destinationAccountId.trim())) {
    errors.push("Destination account must be a valid Hedera ID (0.0.x).");
  }

  const parsedDeadline = Date.parse(deadlineIso);
  if (!Number.isFinite(parsedDeadline)) {
    errors.push("Enter a valid obligation deadline.");
  } else if (parsedDeadline <= nowMs + 60_000) {
    errors.push("Obligation deadline must be in the future.");
  }

  return {
    valid: errors.length === 0,
    errors,
    amountBaseUnits: errors.length === 0 ? amountBaseUnits : null,
  };
}

export interface ObligationAllocationItem {
  obligation: TreasuryObligation;
  destinationAccountId: string;
  reservedMicro: bigint;
  reservedFormatted: string;
  isEditable: boolean;
  isSimulated: boolean;
  source?: StoredTreasuryObligation;
}

export function allocatePlanningReservations(params: {
  totalMicro: bigint | null;
  committedMicro: bigint;
  obligations: Array<{
    obligation: TreasuryObligation;
    destinationAccountId: string;
    isEditable: boolean;
    isSimulated: boolean;
    source?: StoredTreasuryObligation;
  }>;
  queryReady: boolean;
  nowMs: number;
}): {
  cappedCommittedMicro: bigint;
  reservedTotalMicro: bigint;
  availableMicro: bigint | null;
  items: ObligationAllocationItem[];
} {
  const { totalMicro, committedMicro, obligations, queryReady, nowMs } = params;

  const cappedCommittedMicro =
    totalMicro !== null
      ? committedMicro > totalMicro
        ? totalMicro
        : committedMicro
      : committedMicro;

  let remainingPool =
    totalMicro !== null && totalMicro > cappedCommittedMicro
      ? totalMicro - cappedCommittedMicro
      : ZERO;

  // Allocate planning reserves deterministically in chronological deadline order
  const sorted = [...obligations].sort((a, b) => {
    const tA = Date.parse(a.obligation.deadlineIso);
    const tB = Date.parse(b.obligation.deadlineIso);
    const vA = Number.isFinite(tA) ? tA : Number.MAX_SAFE_INTEGER;
    const vB = Number.isFinite(tB) ? tB : Number.MAX_SAFE_INTEGER;
    return vA - vB;
  });

  const allocatedMap = new Map<
    string,
    { reservedMicro: bigint; status: ObligationStatus }
  >();

  let reservedTotalMicro = ZERO;

  for (const entry of sorted) {
    const obl = entry.obligation;
    const decimals = assetDecimals(
      obl.requiredAsset === "HBAR" ? "HBAR" : "USDC"
    );
    const deadlineMs = Date.parse(obl.deadlineIso);
    const isPastDue = Number.isFinite(deadlineMs) && deadlineMs <= nowMs;

    if (!queryReady || totalMicro === null) {
      allocatedMap.set(obl.id, { reservedMicro: ZERO, status: "unknown" });
      continue;
    }

    const allocated =
      obl.amountMicro <= remainingPool ? obl.amountMicro : remainingPool;
    remainingPool = remainingPool - allocated;
    reservedTotalMicro = reservedTotalMicro + allocated;

    let status: ObligationStatus;
    if (isPastDue) {
      status = "overdue";
    } else if (allocated >= obl.amountMicro) {
      status = "funded";
    } else if (allocated > ZERO) {
      status = "at_risk";
    } else {
      status = "funding_required";
    }

    allocatedMap.set(obl.id, {
      reservedMicro: allocated,
      status,
    });
    void decimals;
  }

  const items: ObligationAllocationItem[] = obligations.map((entry) => {
    const alloc = allocatedMap.get(entry.obligation.id) ?? {
      reservedMicro: ZERO,
      status: entry.obligation.status,
    };
    const asset = entry.obligation.requiredAsset === "HBAR" ? "HBAR" : "USDC";
    const dec = assetDecimals(asset);
    const formatted =
      asset === "HBAR"
        ? `${formatIntegerTokenUnits(alloc.reservedMicro, dec, 2)} HBAR`
        : `${formatMicroUsd(alloc.reservedMicro)} USDC`;

    return {
      obligation: {
        ...entry.obligation,
        status: alloc.status,
      },
      destinationAccountId: entry.destinationAccountId,
      reservedMicro: alloc.reservedMicro,
      reservedFormatted: formatted,
      isEditable: entry.isEditable,
      isSimulated: entry.isSimulated,
      source: entry.source,
    };
  });

  const availableMicro =
    totalMicro !== null
      ? totalMicro > cappedCommittedMicro + reservedTotalMicro
        ? totalMicro - cappedCommittedMicro - reservedTotalMicro
        : ZERO
      : null;

  return {
    cappedCommittedMicro,
    reservedTotalMicro,
    availableMicro,
    items,
  };
}

export type TreasuryTabKey = "assets" | "wallets" | "obligations" | "allocation";

export type AssetReservationStatus =
  | "Unreserved"
  | "Partially reserved (Planning)"
  | "Fully allocated"
  | "External sourcing"
  | "Not associated"
  | "Unavailable";

export interface TreasuryAssetRow {
  id: string;
  symbol: string;
  name: string;
  iconKind: "usdc" | "hbar" | "eth" | "token";
  networkId: "hedera" | "unichain";
  networkName: string;
  tokenIdentifier: string;
  decimals: number;
  balanceFormatted: string;
  balanceNumeric: number;
  estimatedUsdMicro: bigint | null;
  estimatedUsdLabel: string;
  availableBalanceLabel: string;
  totalBaseUnits: bigint | null;
  reservedBaseUnits: bigint;
  committedBaseUnits: bigint;
  availableBaseUnits: bigint | null;
  reservationStatus: AssetReservationStatus;
  verifiedSource: string;
  explorerUrl: string | null;
  isSimulated: boolean;
  settlementEligible: boolean;
}

export type AccountRoleLabel =
  | "Primary settlement account"
  | "External funding account"
  | "Read-only account";

export interface TreasuryWalletAccount {
  id: string;
  kind: "hedera" | "unichain";
  role: AccountRoleLabel;
  walletName: string;
  identifier: string;
  networkName: string;
  connectionStatus:
    | "Connected"
    | "Session mismatch"
    | "Disconnected"
    | "Simulated";
  ownershipVerified: boolean;
  availableValueLabel: string;
  nativeBalanceLabel: string | null;
  explorerUrl: string;
  canDisconnect: boolean;
}

export interface AllocationSegment {
  id: string;
  label: string;
  sublabel: string;
  amountLabel: string;
  sharePct: number | null;
  tone: "ice" | "accent" | "warn" | "muted";
}

export interface IntelligenceSlotSignal {
  engine:
    | "Dynamic Liquidity Horizon"
    | "Adaptive Financial World Model"
    | "Capability Qualification Engine"
    | "Objective-Level Recovery Engine";
  status: "Active" | "Notice" | "Standby";
  message: string;
}

export interface TreasuryManagementModel {
  isDemo: boolean;
  hederaStatus: QueryDataStatus | "simulated";
  unichainStatus: QueryDataStatus | "not_configured" | "simulated";
  lastRefreshedAt: string | null;
  metrics: {
    totalTreasuryUsdMicro: bigint | null;
    totalValuationPartial: boolean;
    availableCapitalUsdcMicro: bigint | null;
    reservedCapitalUsdcMicro: bigint;
    committedCapitalUsdcMicro: bigint;
    inFlightCapitalUsdcMicro: bigint;
    showInFlight: boolean;
    reservationScopeNote: string;
  };
  assets: TreasuryAssetRow[];
  accounts: TreasuryWalletAccount[];
  obligations: ObligationAllocationItem[];
  upcomingObligationsUsdcMicro: bigint;
  allocation: {
    byNetwork: AllocationSegment[];
    byAsset: AllocationSegment[];
    byAvailability: AllocationSegment[];
    concentrationNote: string | null;
  };
  intelligenceSignals: IntelligenceSlotSignal[];
  disconnectImpact: {
    hasActiveCommitments: boolean;
    activeObligationCount: number;
    activeObjectiveCount: number;
    reason: string | null;
  };
}

export function buildTreasuryManagementModel(params: {
  workspace: TreasuryWorkspace;
  wallets: ConnectedWallet;
  hederaInspection: HederaAccountInspection | null;
  unichainInspection: UnichainAccountInspection | null;
  storedObjectives?: StoredFinancialObjective[];
  storedObligations?: StoredTreasuryObligation[];
  referenceNowMs?: number;
}): TreasuryManagementModel {
  const {
    workspace,
    wallets,
    hederaInspection,
    unichainInspection,
    storedObjectives = [],
    storedObligations = [],
    referenceNowMs = Date.now(),
  } = params;

  const isDemo = workspace.mode === "demo";
  const hederaNet = HEDERA_NETWORKS[workspace.environment];
  const unichainEnv = workspace.externalFundingEnvironment ?? "unichain-sepolia";
  const unichainNet = UNICHAIN_NETWORKS[unichainEnv];
  const hasUnichain = Boolean(workspace.externalFundingAccountAddress);

  const hederaStatus: QueryDataStatus | "simulated" = isDemo
    ? "simulated"
    : hederaInspection?.status ?? "loading";
  const unichainStatus: QueryDataStatus | "not_configured" | "simulated" =
    isDemo
      ? hasUnichain
        ? "simulated"
        : "not_configured"
      : !hasUnichain
        ? "not_configured"
        : unichainInspection?.status ?? "loading";

  const hederaReady = isDemo || hederaInspection?.status === "ready";
  const unichainReady =
    hasUnichain && (isDemo || unichainInspection?.status === "ready");

  const hederaUsdcMicro = isDemo
    ? BigInt(20_000_000) // $20.00 USDC
    : hederaReady
      ? parseBaseUnits(hederaInspection?.usdcBaseUnits)
      : null;

  const hederaHbarTinybars = isDemo
    ? BigInt(142_050_000_000) // 1,420.50 HBAR
    : hederaReady
      ? parseBaseUnits(hederaInspection?.hbarTinybars)
      : null;

  const unichainUsdcMicro =
    hasUnichain && isDemo
      ? BigInt(240_000_000) // $240.00 USDC
      : unichainReady
        ? parseBaseUnits(unichainInspection?.usdcBaseUnits)
        : null;

  const unichainEthWei =
    hasUnichain && isDemo
      ? BigInt("450000000000000000") // 0.45 ETH
      : unichainReady
        ? parseBaseUnits(unichainInspection?.nativeWei)
        : null;

  // Committed capital from genuine objectives in executing/authorization/recovering state
  const workspaceObjectives = getObjectivesForWorkspace(
    workspace,
    storedObjectives,
    false
  );
  const committedObjectives = workspaceObjectives.filter(
    (o) =>
      o.status === "awaiting_authorization" ||
      o.status === "executing" ||
      o.status === "recovering"
  );
  const executingObjectives = workspaceObjectives.filter(
    (o) => o.status === "executing" || o.status === "recovering"
  );

  const rawCommittedUsdc = committedObjectives
    .filter((o) => o.asset === "USDC")
    .reduce((acc, o) => acc + (parseBaseUnits(o.targetAmountBaseUnits) ?? ZERO), ZERO);

  const rawCommittedHbar = committedObjectives
    .filter((o) => o.asset === "HBAR")
    .reduce((acc, o) => acc + (parseBaseUnits(o.targetAmountBaseUnits) ?? ZERO), ZERO);

  const inFlightUsdcMicro = executingObjectives
    .filter((o) => o.asset === "USDC")
    .reduce((acc, o) => acc + (parseBaseUnits(o.targetAmountBaseUnits) ?? ZERO), ZERO);

  // Merge user-configured obligations with Demo sample obligation when in demo mode
  const userObligations = getStoredObligationsForWorkspace(
    workspace,
    storedObligations,
    false
  ).map((obl) => ({
    obligation: {
      id: obl.id,
      name: obl.name,
      requiredAsset: obl.asset,
      amountMicro: parseBaseUnits(obl.amountBaseUnits) ?? ZERO,
      settlementNetwork: hederaNet.name,
      deadlineIso: obl.deadlineIso,
      status: "funding_required" as ObligationStatus,
    },
    destinationAccountId: obl.destinationAccountId,
    isEditable: true,
    isSimulated: isDemo,
    source: obl,
  }));

  const demoSampleObligations = isDemo
    ? [
        {
          obligation: {
            id: "demo-obl-1",
            name: "Settlement Liquidity Window (Sample)",
            requiredAsset: "USDC",
            amountMicro: BigInt(80_000_000),
            settlementNetwork: hederaNet.name,
            deadlineIso: new Date(referenceNowMs + 4 * 3600 * 1000).toISOString(),
            status: "funding_required" as ObligationStatus,
          },
          destinationAccountId: workspace.settlementAccountId,
          isEditable: false,
          isSimulated: true,
        },
      ]
    : [];

  const allObligationEntries = [...userObligations, ...demoSampleObligations];

  const usdcAlloc = allocatePlanningReservations({
    totalMicro: hederaUsdcMicro,
    committedMicro: rawCommittedUsdc,
    obligations: allObligationEntries.filter(
      (e) => e.obligation.requiredAsset === "USDC"
    ),
    queryReady: hederaReady,
    nowMs: referenceNowMs,
  });

  const hbarAlloc = allocatePlanningReservations({
    totalMicro: hederaHbarTinybars,
    committedMicro: rawCommittedHbar,
    obligations: allObligationEntries.filter(
      (e) => e.obligation.requiredAsset === "HBAR"
    ),
    queryReady: hederaReady,
    nowMs: referenceNowMs,
  });

  const obligations = [...usdcAlloc.items, ...hbarAlloc.items];
  const upcomingObligationsUsdcMicro = usdcAlloc.items.reduce(
    (sum, item) => sum + item.obligation.amountMicro,
    ZERO
  );

  // Total treasury USD (explicitly valued USD stablecoins across Hedera + Unichain; HBAR/ETH unpriced)
  const totalTreasuryUsdMicro =
    hederaUsdcMicro !== null
      ? hederaUsdcMicro + (unichainUsdcMicro ?? ZERO)
      : null;

  const totalValuationPartial =
    totalTreasuryUsdMicro !== null &&
    ((hederaHbarTinybars !== null && hederaHbarTinybars > ZERO) ||
      (hasUnichain &&
        (unichainStatus !== "ready" && !isDemo)) ||
      (unichainEthWei !== null && unichainEthWei > ZERO));

  // Build Asset Inventory
  const assets: TreasuryAssetRow[] = [];

  const usdcAssoc = isDemo ? true : hederaInspection?.usdcAssociated ?? null;
  const usdcResStatus: AssetReservationStatus =
    hederaUsdcMicro === null
      ? "Unavailable"
      : usdcAssoc === false
        ? "Not associated"
        : usdcAlloc.cappedCommittedMicro + usdcAlloc.reservedTotalMicro === ZERO
          ? "Unreserved"
          : usdcAlloc.availableMicro === ZERO
            ? "Fully allocated"
            : "Partially reserved (Planning)";

  assets.push({
    id: `hedera-usdc-${workspace.environment}`,
    symbol: "USDC",
    name: "USD Coin (Circle HTS)",
    iconKind: "usdc",
    networkId: "hedera",
    networkName: hederaNet.name,
    tokenIdentifier: hederaNet.usdcAsset.identifier,
    decimals: 6,
    balanceFormatted:
      hederaUsdcMicro !== null
        ? `${formatIntegerTokenUnits(hederaUsdcMicro, 6, 2)} USDC`
        : "Unavailable",
    balanceNumeric:
      hederaUsdcMicro !== null ? Number(hederaUsdcMicro) / 1_000_000 : -1,
    estimatedUsdMicro: hederaUsdcMicro,
    estimatedUsdLabel:
      hederaUsdcMicro !== null ? formatMicroUsd(hederaUsdcMicro) : "Unavailable",
    availableBalanceLabel:
      usdcAlloc.availableMicro !== null
        ? `${formatIntegerTokenUnits(usdcAlloc.availableMicro, 6, 2)} USDC`
        : "Unavailable",
    totalBaseUnits: hederaUsdcMicro,
    reservedBaseUnits: usdcAlloc.reservedTotalMicro,
    committedBaseUnits: usdcAlloc.cappedCommittedMicro,
    availableBaseUnits: usdcAlloc.availableMicro,
    reservationStatus: usdcResStatus,
    verifiedSource: isDemo
      ? "Demo simulation"
      : `Hedera Mirror Node (${hederaNet.shortName})`,
    explorerUrl: `${hederaNet.explorerUrl}/token/${hederaNet.usdcAsset.identifier}`,
    isSimulated: isDemo,
    settlementEligible: true,
  });

  const hbarResStatus: AssetReservationStatus =
    hederaHbarTinybars === null
      ? "Unavailable"
      : hbarAlloc.cappedCommittedMicro + hbarAlloc.reservedTotalMicro === ZERO
        ? "Unreserved"
        : hbarAlloc.availableMicro === ZERO
          ? "Fully allocated"
          : "Partially reserved (Planning)";

  assets.push({
    id: `hedera-hbar-${workspace.environment}`,
    symbol: "HBAR",
    name: "Hedera HBAR",
    iconKind: "hbar",
    networkId: "hedera",
    networkName: hederaNet.name,
    tokenIdentifier: "Native Gas / Settlement",
    decimals: 8,
    balanceFormatted:
      hederaHbarTinybars !== null
        ? `${formatIntegerTokenUnits(hederaHbarTinybars, 8, 2)} HBAR`
        : "Unavailable",
    balanceNumeric:
      hederaHbarTinybars !== null ? Number(hederaHbarTinybars) / 1e8 : -1,
    estimatedUsdMicro: null,
    estimatedUsdLabel: "Unpriced (no feed)",
    availableBalanceLabel:
      hbarAlloc.availableMicro !== null
        ? `${formatIntegerTokenUnits(hbarAlloc.availableMicro, 8, 2)} HBAR`
        : "Unavailable",
    totalBaseUnits: hederaHbarTinybars,
    reservedBaseUnits: hbarAlloc.reservedTotalMicro,
    committedBaseUnits: hbarAlloc.cappedCommittedMicro,
    availableBaseUnits: hbarAlloc.availableMicro,
    reservationStatus: hbarResStatus,
    verifiedSource: isDemo
      ? "Demo simulation"
      : `Hedera Mirror Node (${hederaNet.shortName})`,
    explorerUrl: `${hederaNet.explorerUrl}/account/${workspace.settlementAccountId}`,
    isSimulated: isDemo,
    settlementEligible: true,
  });

  if (!isDemo && hederaInspection?.otherTokens) {
    for (const tok of hederaInspection.otherTokens) {
      assets.push({
        id: `hedera-tok-${tok.tokenId}`,
        symbol: tok.symbol,
        name: `HTS Token (${tok.tokenId})`,
        iconKind: "token",
        networkId: "hedera",
        networkName: hederaNet.name,
        tokenIdentifier: tok.tokenId,
        decimals: tok.decimals,
        balanceFormatted: `${tok.balanceFormatted} ${tok.symbol}`,
        balanceNumeric: Number.parseFloat(tok.balanceFormatted.replace(/,/g, "")) || 0,
        estimatedUsdMicro: null,
        estimatedUsdLabel: "Unpriced",
        availableBalanceLabel: `${tok.balanceFormatted} ${tok.symbol}`,
        totalBaseUnits: null,
        reservedBaseUnits: ZERO,
        committedBaseUnits: ZERO,
        availableBaseUnits: null,
        reservationStatus: "Unreserved",
        verifiedSource: `Hedera Mirror Node (${hederaNet.shortName})`,
        explorerUrl: `${hederaNet.explorerUrl}/token/${tok.tokenId}`,
        isSimulated: false,
        settlementEligible: false,
      });
    }
  }

  if (hasUnichain) {
    assets.push({
      id: `unichain-usdc-${unichainEnv}`,
      symbol: "USDC",
      name: "USD Coin (External Sourcing)",
      iconKind: "usdc",
      networkId: "unichain",
      networkName: unichainNet.name,
      tokenIdentifier: unichainNet.usdcAsset.identifier,
      decimals: 6,
      balanceFormatted:
        unichainUsdcMicro !== null
          ? `${formatIntegerTokenUnits(unichainUsdcMicro, 6, 2)} USDC`
          : "Unavailable",
      balanceNumeric:
        unichainUsdcMicro !== null ? Number(unichainUsdcMicro) / 1_000_000 : -1,
      estimatedUsdMicro: unichainUsdcMicro,
      estimatedUsdLabel:
        unichainUsdcMicro !== null
          ? formatMicroUsd(unichainUsdcMicro)
          : "Unavailable",
      availableBalanceLabel:
        unichainUsdcMicro !== null ? "External sourcing only" : "Unavailable",
      totalBaseUnits: unichainUsdcMicro,
      reservedBaseUnits: ZERO,
      committedBaseUnits: ZERO,
      availableBaseUnits: unichainUsdcMicro,
      reservationStatus:
        unichainUsdcMicro === null ? "Unavailable" : "External sourcing",
      verifiedSource: isDemo
        ? "Demo simulation"
        : `Unichain JSON-RPC (${unichainNet.shortName})`,
      explorerUrl: `${unichainNet.explorerUrl}/address/${workspace.externalFundingAccountAddress}`,
      isSimulated: isDemo,
      settlementEligible: false,
    });

    assets.push({
      id: `unichain-eth-${unichainEnv}`,
      symbol: "ETH",
      name: "Unichain Ether",
      iconKind: "eth",
      networkId: "unichain",
      networkName: unichainNet.name,
      tokenIdentifier: "Native Gas",
      decimals: 18,
      balanceFormatted:
        unichainEthWei !== null
          ? `${formatIntegerTokenUnits(unichainEthWei, 18, 4)} ETH`
          : "Unavailable",
      balanceNumeric:
        unichainEthWei !== null ? Number(unichainEthWei) / 1e18 : -1,
      estimatedUsdMicro: null,
      estimatedUsdLabel: "Unpriced (no feed)",
      availableBalanceLabel:
        unichainEthWei !== null ? "Gas / Swap reserve" : "Unavailable",
      totalBaseUnits: unichainEthWei,
      reservedBaseUnits: ZERO,
      committedBaseUnits: ZERO,
      availableBaseUnits: unichainEthWei,
      reservationStatus:
        unichainEthWei === null ? "Unavailable" : "External sourcing",
      verifiedSource: isDemo
        ? "Demo simulation"
        : `Unichain JSON-RPC (${unichainNet.shortName})`,
      explorerUrl: `${unichainNet.explorerUrl}/address/${workspace.externalFundingAccountAddress}`,
      isSimulated: isDemo,
      settlementEligible: false,
    });
  }

  // Build Wallet Accounts Registry
  const hederaConnectedMatch =
    wallets.hedera.connected &&
    wallets.hedera.accountId === workspace.settlementAccountId;
  const hederaConnectedMismatch =
    wallets.hedera.connected &&
    wallets.hedera.accountId !== workspace.settlementAccountId;

  const accounts: TreasuryWalletAccount[] = [
    {
      id: `acc-hedera-${workspace.settlementAccountId}`,
      kind: "hedera",
      role: "Primary settlement account",
      walletName: isDemo
        ? "Simulated Settlement Account"
        : hederaConnectedMatch
          ? wallets.hedera.walletName ?? "Hedera Wallet"
          : "Hedera Mirror Account",
      identifier: workspace.settlementAccountId,
      networkName: hederaNet.name,
      connectionStatus: isDemo
        ? "Simulated"
        : hederaConnectedMatch
          ? "Connected"
          : hederaConnectedMismatch
            ? "Session mismatch"
            : "Disconnected",
      ownershipVerified: wallets.hedera.verifiedOwnership && hederaConnectedMatch,
      availableValueLabel:
        hederaUsdcMicro !== null ? `${formatMicroUsd(hederaUsdcMicro)} USDC` : "Unavailable",
      nativeBalanceLabel:
        hederaHbarTinybars !== null
          ? `${formatIntegerTokenUnits(hederaHbarTinybars, 8, 2)} HBAR`
          : null,
      explorerUrl: `${hederaNet.explorerUrl}/account/${workspace.settlementAccountId}`,
      canDisconnect: !isDemo && wallets.hedera.connected,
    },
  ];

  if (hasUnichain && workspace.externalFundingAccountAddress) {
    const addr = workspace.externalFundingAccountAddress;
    const evmMatch =
      wallets.evm.connected &&
      wallets.evm.address?.toLowerCase() === addr.toLowerCase();
    const evmMismatch =
      wallets.evm.connected &&
      wallets.evm.address?.toLowerCase() !== addr.toLowerCase();

    accounts.push({
      id: `acc-unichain-${addr}`,
      kind: "unichain",
      role: "External funding account",
      walletName: isDemo
        ? "Simulated EVM Funding Source"
        : evmMatch
          ? wallets.evm.walletName ?? "EVM Wallet"
          : "Configured EVM Source",
      identifier: addr,
      networkName: unichainNet.name,
      connectionStatus: isDemo
        ? "Simulated"
        : evmMatch
          ? "Connected"
          : evmMismatch
            ? "Session mismatch"
            : "Disconnected",
      ownershipVerified: evmMatch,
      availableValueLabel:
        unichainUsdcMicro !== null
          ? `${formatMicroUsd(unichainUsdcMicro)} USDC`
          : "Unavailable",
      nativeBalanceLabel:
        unichainEthWei !== null
          ? `${formatIntegerTokenUnits(unichainEthWei, 18, 4)} ETH`
          : null,
      explorerUrl: `${unichainNet.explorerUrl}/address/${addr}`,
      canDisconnect: !isDemo && wallets.evm.connected,
    });
  }

  if (
    !isDemo &&
    hederaConnectedMismatch &&
    wallets.hedera.accountId
  ) {
    accounts.push({
      id: `acc-readonly-hedera-${wallets.hedera.accountId}`,
      kind: "hedera",
      role: "Read-only account",
      walletName: `${wallets.hedera.walletName ?? "Hedera"} (Active Extension)`,
      identifier: wallets.hedera.accountId,
      networkName: wallets.hedera.network
        ? HEDERA_NETWORKS[wallets.hedera.network].name
        : hederaNet.name,
      connectionStatus: "Session mismatch",
      ownershipVerified: wallets.hedera.verifiedOwnership,
      availableValueLabel: "Unbound session",
      nativeBalanceLabel: null,
      explorerUrl: `${hederaNet.explorerUrl}/account/${wallets.hedera.accountId}`,
      canDisconnect: true,
    });
  }

  if (
    !isDemo &&
    wallets.evm.connected &&
    wallets.evm.address &&
    wallets.evm.address.toLowerCase() !==
      (workspace.externalFundingAccountAddress ?? "").toLowerCase()
  ) {
    accounts.push({
      id: `acc-readonly-evm-${wallets.evm.address}`,
      kind: "unichain",
      role: "Read-only account",
      walletName: `${wallets.evm.walletName ?? "EVM"} (Unbound)`,
      identifier: wallets.evm.address,
      networkName: getEvmChainLabel(wallets.evm.chainId),
      connectionStatus: "Connected",
      ownershipVerified: false,
      availableValueLabel: "External / Unconfigured",
      nativeBalanceLabel: null,
      explorerUrl: `${unichainNet.explorerUrl}/address/${wallets.evm.address}`,
      canDisconnect: true,
    });
  }

  // Allocation Tab Breakdowns
  const denom =
    totalTreasuryUsdMicro !== null && totalTreasuryUsdMicro > ZERO
      ? totalTreasuryUsdMicro
      : ZERO;

  const byNetwork: AllocationSegment[] = [
    {
      id: "net-hedera",
      label: hederaNet.name,
      sublabel: "Finalized settlement liquidity",
      amountLabel:
        hederaUsdcMicro !== null ? formatMicroUsd(hederaUsdcMicro) : "Unavailable",
      sharePct:
        hederaUsdcMicro !== null && denom > ZERO
          ? computeSharePercent(hederaUsdcMicro, denom)
          : null,
      tone: "ice",
    },
  ];
  if (hasUnichain) {
    byNetwork.push({
      id: "net-unichain",
      label: unichainNet.name,
      sublabel: "External sourcing capital (not settled on Hedera)",
      amountLabel:
        unichainUsdcMicro !== null
          ? formatMicroUsd(unichainUsdcMicro)
          : "Unavailable",
      sharePct:
        unichainUsdcMicro !== null && denom > ZERO
          ? computeSharePercent(unichainUsdcMicro, denom)
          : null,
      tone: "accent",
    });
  }

  const byAsset: AllocationSegment[] = [
    {
      id: "asset-usdc",
      label: "USDC (Circle)",
      sublabel: "Valued stablecoin liquidity",
      amountLabel:
        totalTreasuryUsdMicro !== null
          ? formatMicroUsd(totalTreasuryUsdMicro)
          : "Unavailable",
      sharePct: totalTreasuryUsdMicro !== null && denom > ZERO ? 100 : null,
      tone: "ice",
    },
    {
      id: "asset-native",
      label: hasUnichain ? "HBAR + ETH" : "HBAR",
      sublabel: "Native gas & non-USD reserves (unpriced)",
      amountLabel:
        hederaHbarTinybars !== null
          ? `${formatIntegerTokenUnits(hederaHbarTinybars, 8, 2)} HBAR${
              unichainEthWei !== null
                ? ` · ${formatIntegerTokenUnits(unichainEthWei, 18, 4)} ETH`
                : ""
            }`
          : "Unavailable",
      sharePct: null,
      tone: "muted",
    },
  ];

  const byAvailability: AllocationSegment[] = [
    {
      id: "avail-free",
      label: "Available Hedera Liquidity",
      sublabel: "Unreserved settlement capacity",
      amountLabel:
        usdcAlloc.availableMicro !== null
          ? formatMicroUsd(usdcAlloc.availableMicro)
          : "Unavailable",
      sharePct:
        usdcAlloc.availableMicro !== null && denom > ZERO
          ? computeSharePercent(usdcAlloc.availableMicro, denom)
          : null,
      tone: "ice",
    },
    {
      id: "avail-reserved",
      label: "Reserved (Planning Allocation)",
      sublabel: "Local frontend allocation for obligations",
      amountLabel: formatMicroUsd(usdcAlloc.reservedTotalMicro),
      sharePct:
        denom > ZERO
          ? computeSharePercent(usdcAlloc.reservedTotalMicro, denom)
          : null,
      tone: "warn",
    },
    {
      id: "avail-committed",
      label: "Committed / In-Flight",
      sublabel: "Earmarked by executing/authorized objectives",
      amountLabel: formatMicroUsd(usdcAlloc.cappedCommittedMicro),
      sharePct:
        denom > ZERO
          ? computeSharePercent(usdcAlloc.cappedCommittedMicro, denom)
          : null,
      tone: "muted",
    },
  ];
  if (hasUnichain) {
    byAvailability.push({
      id: "avail-external",
      label: "External Unichain Reserves",
      sublabel: "Requires bridging/sourcing before Hedera settlement",
      amountLabel:
        unichainUsdcMicro !== null
          ? formatMicroUsd(unichainUsdcMicro)
          : "Unavailable",
      sharePct:
        unichainUsdcMicro !== null && denom > ZERO
          ? computeSharePercent(unichainUsdcMicro, denom)
          : null,
      tone: "accent",
    });
  }

  let concentrationNote: string | null = null;
  if (
    hederaUsdcMicro !== null &&
    unichainUsdcMicro !== null &&
    denom > ZERO
  ) {
    const hederaPct = computeSharePercent(hederaUsdcMicro, denom);
    if (hederaPct < 25) {
      concentrationNote = `Only ${hederaPct}% of valued USDC resides finalized on ${hederaNet.shortName}; remaining ${100 - hederaPct}% sits on ${unichainNet.shortName}.`;
    } else if (hederaPct > 85) {
      concentrationNote = `${hederaPct}% of valued USDC is finalized locally on ${hederaNet.shortName}.`;
    }
  }

  // Contextual Intelligence Horizon & Engine Slots (strictly backed by state)
  const intelligenceSignals: IntelligenceSlotSignal[] = [];

  if (obligations.length > 0) {
    const nextObl = obligations[0];
    intelligenceSignals.push({
      engine: "Dynamic Liquidity Horizon",
      status:
        nextObl.obligation.status === "funded" ? "Active" : "Notice",
      message: `Upcoming requirement "${nextObl.obligation.name}" (${
        nextObl.obligation.requiredAsset === "HBAR"
          ? `${formatIntegerTokenUnits(nextObl.obligation.amountMicro, 8, 2)} HBAR`
          : formatMicroUsd(nextObl.obligation.amountMicro)
      }) — ${nextObl.obligation.status.replace("_", " ")}.`,
    });
  } else {
    intelligenceSignals.push({
      engine: "Dynamic Liquidity Horizon",
      status: "Standby",
      message: "No scheduled payment obligations queued.",
    });
  }

  if (
    hederaStatus === "error" ||
    hederaStatus === "unavailable" ||
    unichainStatus === "error" ||
    unichainStatus === "unavailable"
  ) {
    intelligenceSignals.push({
      engine: "Adaptive Financial World Model",
      status: "Notice",
      message:
        hederaStatus === "error" || hederaStatus === "unavailable"
          ? `Funding source unavailable: ${hederaNet.shortName} Mirror Node unreachable.`
          : `Funding source unavailable: ${unichainNet.shortName} RPC unreachable.`,
    });
  } else {
    intelligenceSignals.push({
      engine: "Adaptive Financial World Model",
      status: "Standby",
      message: isDemo
        ? "Simulated network telemetry active (non-live)."
        : "Read-only Mirror/RPC feeds healthy; oracle backend pending Phase 04+.",
    });
  }

  intelligenceSignals.push({
    engine: "Capability Qualification Engine",
    status: committedObjectives.length > 0 ? "Active" : "Standby",
    message:
      committedObjectives.length > 0
        ? `${committedObjectives.length} objective(s) holding ${formatMicroUsd(
            usdcAlloc.cappedCommittedMicro
          )} USDC in committed bounds.`
        : "Zero active capital locks; signing adapters disabled in Phase 03.08.",
  });

  intelligenceSignals.push({
    engine: "Objective-Level Recovery Engine",
    status: executingObjectives.length > 0 ? "Notice" : "Standby",
    message:
      executingObjectives.length > 0
        ? `Settlement funds pending across ${executingObjectives.length} active run(s).`
        : "No partial execution stalls or recovery states active.",
  });

  const activeOblCount = userObligations.length;
  const activeObjCount = workspaceObjectives.filter(
    (o) =>
      o.status !== "draft" &&
      o.status !== "completed" &&
      o.status !== "cancelled" &&
      o.status !== "failed"
  ).length;

  const timestamps = [
    hederaInspection?.fetchedAt,
    unichainInspection?.fetchedAt,
  ].filter((v): v is string => Boolean(v));
  const lastRefreshedAt =
    timestamps.length > 0 ? timestamps.sort().slice(-1)[0] : null;

  return {
    isDemo,
    hederaStatus,
    unichainStatus,
    lastRefreshedAt,
    metrics: {
      totalTreasuryUsdMicro,
      totalValuationPartial,
      availableCapitalUsdcMicro: usdcAlloc.availableMicro,
      reservedCapitalUsdcMicro: usdcAlloc.reservedTotalMicro,
      committedCapitalUsdcMicro: usdcAlloc.cappedCommittedMicro,
      inFlightCapitalUsdcMicro: inFlightUsdcMicro,
      showInFlight: inFlightUsdcMicro > ZERO,
      reservationScopeNote:
        "Planning allocation (local state — not an on-chain lock)",
    },
    assets,
    accounts,
    obligations,
    upcomingObligationsUsdcMicro,
    allocation: {
      byNetwork,
      byAsset,
      byAvailability,
      concentrationNote,
    },
    intelligenceSignals,
    disconnectImpact: {
      hasActiveCommitments: activeOblCount > 0 || activeObjCount > 0,
      activeObligationCount: activeOblCount,
      activeObjectiveCount: activeObjCount,
      reason:
        activeOblCount > 0 || activeObjCount > 0
          ? `Workspace tracks ${activeOblCount} active obligation(s) and ${activeObjCount} open objective(s). Disconnecting terminates wallet session access until reconnected.`
          : null,
    },
  };
}
