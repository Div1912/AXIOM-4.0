import { getEvmChainLabel, HEDERA_NETWORKS, UNICHAIN_NETWORKS } from "@/lib/networks";
import {
  getObjectivesForWorkspace,
  type ObjectiveStatus,
  type StoredFinancialObjective,
} from "@/lib/objectives";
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

export interface OverviewStoredObligation {
  id: string;
  workspaceId: string;
  mode: OnboardingMode;
  environment: HederaEnvironment;
  name: string;
  asset: SettlementAsset;
  amountBaseUnits: string;
  deadlineIso: string;
  status: "active" | "cancelled";
}

export type { ObjectiveStatus, StoredFinancialObjective };

export type PortfolioRange = "24H" | "7D" | "30D" | "90D";

export interface PortfolioPoint {
  time: number; // Unix seconds for lightweight-charts
  valueUsd: number;
}

export type ObligationStatus =
  | "funded"
  | "funding_required"
  | "at_risk"
  | "overdue"
  | "unknown";

export interface TreasuryObligation {
  id: string;
  name: string;
  requiredAsset: string;
  amountMicro: bigint;
  settlementNetwork: string;
  deadlineIso: string;
  status: ObligationStatus;
}

export interface FinancialObjective {
  id: string;
  name: string;
  amountMicro: bigint;
  asset: string;
  targetNetwork: string;
  deadlineIso: string;
  status: ObjectiveStatus;
  progressLabel: string | null;
  stored?: StoredFinancialObjective;
}

export interface NetworkAllocation {
  id: "hedera" | "unichain";
  name: string;
  configured: boolean;
  status: QueryDataStatus | "not_configured" | "simulated";
  valuedUsdMicro: bigint | null;
  sharePct: number | null;
  usdcFormatted: string | null;
  nativeFormatted: string | null;
  partialValuation: boolean;
  note: string;
}

export interface TreasuryIndicator {
  id: string;
  severity: "warning" | "error" | "info" | "ok";
  tag: string;
  title: string;
  detail: string;
}

export type ActivityEventType =
  | "wallet_connection"
  | "treasury_configuration"
  | "asset_transfer"
  | "objective_creation"
  | "authorization_request"
  | "execution_event"
  | "verified_settlement"
  | "hcs_audit";

export interface TreasuryActivityEvent {
  id: string;
  type: ActivityEventType;
  timestampIso: string;
  title: string;
  description: string;
  statusLabel: string;
  simulated?: boolean;
}

export interface TreasuryOverviewModel {
  isDemo: boolean;
  hederaStatus: QueryDataStatus | "simulated";
  unichainStatus: QueryDataStatus | "not_configured" | "simulated";
  totalTreasuryUsdMicro: bigint | null;
  totalValuationPartial: boolean;
  availableSettlementUsdcMicro: bigint | null;
  availableSettlementNativeLabel: string | null;
  reservedLiquidityMicro: bigint;
  upcomingObligationsMicro: bigint;
  projectedShortfallMicro: bigint | null;
  usdcAssociated: boolean | null;
  allocations: NetworkAllocation[];
  allocationsPartial: boolean;
  obligations: TreasuryObligation[];
  objectives: FinancialObjective[];
  indicators: TreasuryIndicator[];
  activity: TreasuryActivityEvent[];
  lastRefreshedAt: string | null;
}

const ZERO = BigInt(0);
const TEN = BigInt(10);
const THOUSAND = BigInt(1000);
const TEN_THOUSAND = BigInt(10_000);
const MICRO_SCALE = BigInt(1_000_000);

export function parseBaseUnits(raw?: string | null): bigint | null {
  if (!raw || !/^\d+$/.test(raw.trim())) return null;
  return BigInt(raw.trim());
}

export function formatMicroUsd(micro: bigint): string {
  const negative = micro < ZERO;
  const abs = negative ? -micro : micro;
  const whole = abs / MICRO_SCALE;
  const cents = (abs % MICRO_SCALE) / TEN_THOUSAND;
  const formattedWhole = whole.toLocaleString("en-US");
  return `${negative ? "-" : ""}$${formattedWhole}.${cents.toString().padStart(2, "0")}`;
}

export function microUsdToChartNumber(micro: bigint): number {
  const whole = Number(micro / MICRO_SCALE);
  const cents = Number((micro % MICRO_SCALE) / TEN_THOUSAND);
  return whole + cents / 100;
}

export function formatIntegerTokenUnits(
  raw: bigint,
  decimals: number,
  displayDecimals = 2
): string {
  const scale = TEN ** BigInt(decimals);
  const whole = raw / scale;
  const remainder = raw % scale;
  const remStr = remainder.toString().padStart(decimals, "0").slice(0, displayDecimals);
  return `${whole.toLocaleString("en-US")}.${remStr.padEnd(displayDecimals, "0")}`;
}

export function computeSharePercent(part: bigint, total: bigint): number {
  if (total <= ZERO || part <= ZERO) return 0;
  const tenths = Number((part * THOUSAND) / total);
  return Math.min(100, tenths / 10);
}

export function computeLiquidityShortfallMicro(params: {
  availableMicro: bigint | null;
  reservedMicro: bigint;
  obligationsMicro: bigint | null;
}): bigint | null {
  const { availableMicro, reservedMicro, obligationsMicro } = params;
  if (availableMicro === null || obligationsMicro === null) return null;
  const netAvailable =
    availableMicro > reservedMicro ? availableMicro - reservedMicro : ZERO;
  return obligationsMicro > netAvailable ? obligationsMicro - netAvailable : ZERO;
}

export function getDemoPortfolioSeries(
  range: PortfolioRange,
  currentTotalMicro: bigint
): PortfolioPoint[] {
  const endUsd = microUsdToChartNumber(currentTotalMicro);
  const anchorSec = 1764840000; // Deterministic UTC timestamp anchor
  const config: Record<PortfolioRange, { count: number; stepSec: number; offsets: number[] }> = {
    "24H": {
      count: 12,
      stepSec: 7200,
      offsets: [-8, -6, -7, -4, -3, -5, -2, -3, -1, 2, 1, 0],
    },
    "7D": {
      count: 14,
      stepSec: 43200,
      offsets: [-28, -22, -25, -18, -14, -19, -12, -8, -11, -5, -4, -2, 3, 0],
    },
    "30D": {
      count: 15,
      stepSec: 172800,
      offsets: [-45, -40, -34, -38, -29, -22, -26, -18, -15, -12, -9, -6, -3, 2, 0],
    },
    "90D": {
      count: 18,
      stepSec: 432000,
      offsets: [-80, -72, -68, -64, -55, -59, -48, -42, -38, -32, -28, -24, -19, -15, -11, -6, 3, 0],
    },
  };

  const { count, stepSec, offsets } = config[range];
  const start = anchorSec - (count - 1) * stepSec;
  return offsets.map((delta, i) => ({
    time: start + i * stepSec,
    valueUsd: Math.max(0, Number((endUsd + delta).toFixed(2))),
  }));
}

export const OBJECTIVE_STATUS_LABELS: Record<ObjectiveStatus, string> = {
  draft: "Draft",
  created: "Created",
  investigating: "Investigating",
  planning: "Planning",
  verifying: "Verifying",
  awaiting_authorization: "Awaiting authorization",
  executing: "Executing",
  recovering: "Recovering",
  completed: "Completed",
  failed: "Failed",
  cancelled: "Cancelled",
};

export function toFinancialObjective(
  obj: StoredFinancialObjective
): FinancialObjective {
  const net = HEDERA_NETWORKS[obj.settlementNetwork];
  return {
    id: obj.id,
    name: obj.name,
    amountMicro: parseBaseUnits(obj.targetAmountBaseUnits) ?? ZERO,
    asset: obj.asset,
    targetNetwork: net.name,
    deadlineIso: obj.deadlineIso,
    status: obj.status,
    progressLabel:
      obj.status === "created" ? "Awaiting agent investigation" : null,
    stored: obj,
  };
}

export function formatObjectiveAmount(obj: Pick<FinancialObjective, "amountMicro" | "asset">): string {
  return obj.asset === "HBAR"
    ? `${formatIntegerTokenUnits(obj.amountMicro, 8, 2)} HBAR`
    : `${formatMicroUsd(obj.amountMicro).slice(1)} USDC`;
}

export function formatObjectiveDeadline(deadlineIso: string): string {
  const d = new Date(deadlineIso);
  if (Number.isNaN(d.getTime())) return deadlineIso;
  return d.toLocaleString("en-US", {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

export function buildTreasuryOverviewModel(params: {
  workspace: TreasuryWorkspace;
  wallets: ConnectedWallet;
  hederaInspection: HederaAccountInspection | null;
  unichainInspection: UnichainAccountInspection | null;
  accountChangeNotice: string | null;
  storedObjectives?: StoredFinancialObjective[];
  storedObligations?: OverviewStoredObligation[];
}): TreasuryOverviewModel {
  const {
    workspace,
    wallets,
    hederaInspection,
    unichainInspection,
    accountChangeNotice,
    storedObjectives = [],
    storedObligations = [],
  } = params;

  const userObjectives = getObjectivesForWorkspace(
    workspace,
    storedObjectives,
    false
  ).map(toFinancialObjective);

  const hederaNet = HEDERA_NETWORKS[workspace.environment];
  const unichainEnv = workspace.externalFundingEnvironment ?? "unichain-sepolia";
  const unichainNet = UNICHAIN_NETWORKS[unichainEnv];
  const hasUnichain = Boolean(workspace.externalFundingAccountAddress);

  const customObligations: TreasuryObligation[] = storedObligations
    .filter(
      (item) =>
        item.workspaceId === workspace.id &&
        item.mode === workspace.mode &&
        item.environment === workspace.environment &&
        item.status === "active"
    )
    .map((item) => ({
      id: item.id,
      name: item.name,
      requiredAsset: item.asset,
      amountMicro: parseBaseUnits(item.amountBaseUnits) ?? ZERO,
      settlementNetwork: hederaNet.name,
      deadlineIso: item.deadlineIso,
      status: "funding_required" as ObligationStatus,
    }));

  if (workspace.mode === "demo") {
    const hederaUsdcMicro = BigInt(20_000_000); // $20.00 USDC
    const unichainUsdcMicro = hasUnichain ? BigInt(240_000_000) : ZERO; // $240.00 USDC
    const totalMicro = hederaUsdcMicro + unichainUsdcMicro;
    const baseObligationsMicro = BigInt(80_000_000); // $80.00 USDC
    const customUsdcMicro = customObligations
      .filter((o) => o.requiredAsset === "USDC")
      .reduce((acc, o) => acc + o.amountMicro, ZERO);
    const obligationsMicro = baseObligationsMicro + customUsdcMicro;
    const shortfallMicro = computeLiquidityShortfallMicro({
      availableMicro: hederaUsdcMicro,
      reservedMicro: ZERO,
      obligationsMicro,
    });

    const obligations: TreasuryObligation[] = [
      ...customObligations,
      {
        id: "demo-obl-1",
        name: "Settlement Liquidity Window (Sample)",
        requiredAsset: "USDC",
        amountMicro: baseObligationsMicro,
        settlementNetwork: hederaNet.name,
        deadlineIso: "T+4h (Simulated)",
        status: "funding_required",
      },
    ];

    const objectives: FinancialObjective[] = [
      ...userObjectives,
      {
        id: "demo-obj-1",
        name: "Maintain 80.00 USDC Hedera Reserve",
        amountMicro: obligationsMicro,
        asset: "USDC",
        targetNetwork: hederaNet.name,
        deadlineIso: "T+4h (Simulated)",
        status: "planning",
        progressLabel: "25% local coverage",
      },
    ];

    const allocations: NetworkAllocation[] = [
      {
        id: "hedera",
        name: hederaNet.name,
        configured: true,
        status: "simulated",
        valuedUsdMicro: hederaUsdcMicro,
        sharePct: computeSharePercent(hederaUsdcMicro, totalMicro),
        usdcFormatted: "$20.00 USDC",
        nativeFormatted: "1,420.50 HBAR",
        partialValuation: true,
        note: "Simulated Hedera settlement reserve; HBAR excluded from USD sum",
      },
      {
        id: "unichain",
        name: unichainNet.name,
        configured: hasUnichain,
        status: hasUnichain ? "simulated" : "not_configured",
        valuedUsdMicro: hasUnichain ? unichainUsdcMicro : null,
        sharePct: hasUnichain
          ? computeSharePercent(unichainUsdcMicro, totalMicro)
          : null,
        usdcFormatted: hasUnichain ? "$240.00 USDC" : null,
        nativeFormatted: hasUnichain ? "0.4500 ETH" : null,
        partialValuation: hasUnichain,
        note: hasUnichain
          ? "Simulated cross-chain sourcing reserve; not finalized on Hedera"
          : "Optional Unichain reserve not configured",
      },
    ];

    const indicators: TreasuryIndicator[] = [
      {
        id: "demo-shortfall",
        severity: "warning",
        tag: "SHORTFALL",
        title: "Insufficient destination settlement liquidity",
        detail: `${formatMicroUsd(hederaUsdcMicro)} available on ${hederaNet.shortName} against ${formatMicroUsd(obligationsMicro)} sample obligation (${formatMicroUsd(shortfallMicro ?? ZERO)} gap).`,
      },
      ...(hasUnichain
        ? [
            {
              id: "demo-concentration",
              severity: "info" as const,
              tag: "DISTRIBUTION",
              title: "Capital concentrated on sourcing network",
              detail: `${computeSharePercent(unichainUsdcMicro, totalMicro)}% of valued USDC resides on ${unichainNet.shortName} rather than destination settlement.`,
            },
          ]
        : []),
      {
        id: "demo-sim-boundary",
        severity: "info",
        tag: "DEMO GUARDRAIL",
        title: "Simulated environment active",
        detail:
          "Portfolio curves, obligations, and balances shown here are deterministic samples with zero real signing authority.",
      },
    ];

    const activity: TreasuryActivityEvent[] = [
      ...userObjectives.map((obj) => ({
        id: `demo-act-${obj.id}`,
        type: "objective_creation" as const,
        timestampIso: obj.stored?.createdAt ?? workspace.updatedAt,
        title: `Created objective "${obj.name}"`,
        description: `Target: ${formatObjectiveAmount(obj)} on ${obj.targetNetwork}`,
        statusLabel: "Created",
        simulated: true,
      })),
      {
        id: "demo-act-config",
        type: "treasury_configuration",
        timestampIso: workspace.updatedAt,
        title: `Configured "${workspace.name}"`,
        description: `Bound to ${workspace.settlementAccountId} in Simulation Mode`,
        statusLabel: "Simulated",
        simulated: true,
      },
      {
        id: "demo-act-policy",
        type: "authorization_request",
        timestampIso: workspace.createdAt,
        title: "Policy boundaries applied",
        description: `Cap ${workspace.policy.maxPerOperationUsdc} USDC/op · ${workspace.policy.maxDailySpendUsdc} USDC/day`,
        statusLabel: "Active",
        simulated: true,
      },
    ];

    return {
      isDemo: true,
      hederaStatus: "simulated",
      unichainStatus: hasUnichain ? "simulated" : "not_configured",
      totalTreasuryUsdMicro: totalMicro,
      totalValuationPartial: true,
      availableSettlementUsdcMicro: hederaUsdcMicro,
      availableSettlementNativeLabel: "1,420.50 HBAR",
      reservedLiquidityMicro: ZERO,
      upcomingObligationsMicro: obligationsMicro,
      projectedShortfallMicro: shortfallMicro,
      usdcAssociated: true,
      allocations,
      allocationsPartial: true,
      obligations,
      objectives,
      indicators,
      activity,
      lastRefreshedAt: workspace.updatedAt,
    };
  }

  // LIVE WALLET / READ-ONLY BLOCKCHAIN STATE
  const hederaStatus: QueryDataStatus = hederaInspection?.status ?? "loading";
  const unichainStatus: QueryDataStatus | "not_configured" = !hasUnichain
    ? "not_configured"
    : unichainInspection?.status ?? "loading";

  const hederaReady = hederaInspection?.status === "ready";
  const hederaUsdcMicro = hederaReady
    ? parseBaseUnits(hederaInspection.usdcBaseUnits)
    : null;
  const hederaTinybars = hederaReady
    ? parseBaseUnits(hederaInspection.hbarTinybars)
    : null;

  const unichainReady = hasUnichain && unichainInspection?.status === "ready";
  const unichainUsdcMicro = unichainReady
    ? parseBaseUnits(unichainInspection.usdcBaseUnits)
    : null;
  const unichainWei = unichainReady
    ? parseBaseUnits(unichainInspection.nativeWei)
    : null;

  // Never sum a failed query as $0; Total Treasury Value requires primary Hedera query
  let totalTreasuryUsdMicro: bigint | null = null;
  if (hederaUsdcMicro !== null) {
    totalTreasuryUsdMicro = hederaUsdcMicro + (unichainUsdcMicro ?? ZERO);
  }

  const unichainIncomplete =
    hasUnichain && unichainStatus !== "ready";
  const totalValuationPartial =
    totalTreasuryUsdMicro !== null &&
    (unichainIncomplete ||
      (hederaTinybars !== null && hederaTinybars > ZERO) ||
      (unichainWei !== null && unichainWei > ZERO));

  const availableSettlementUsdcMicro =
    workspace.defaultSettlementAsset === "USDC" ? hederaUsdcMicro : hederaUsdcMicro;

  const availableSettlementNativeLabel =
    hederaInspection?.hbarBalance !== null && hederaInspection?.hbarBalance !== undefined
      ? `${hederaInspection.hbarBalance} HBAR`
      : null;

  // Live mode obligations & non-overlapping FIFO status assignment
  let remainingLiveUsdc = availableSettlementUsdcMicro ?? ZERO;
  const obligations: TreasuryObligation[] = customObligations.map((obl) => {
    if (!hederaReady || availableSettlementUsdcMicro === null) {
      return { ...obl, status: "unknown" as ObligationStatus };
    }
    if (obl.requiredAsset === "USDC") {
      if (remainingLiveUsdc >= obl.amountMicro) {
        remainingLiveUsdc -= obl.amountMicro;
        return { ...obl, status: "funded" as ObligationStatus };
      }
      if (remainingLiveUsdc > ZERO) {
        remainingLiveUsdc = ZERO;
        return { ...obl, status: "at_risk" as ObligationStatus };
      }
    }
    return { ...obl, status: "funding_required" as ObligationStatus };
  });
  const upcomingObligationsMicro = obligations
    .filter((o) => o.requiredAsset === "USDC")
    .reduce((acc, o) => acc + o.amountMicro, ZERO);
  const objectives: FinancialObjective[] = userObjectives;

  const projectedShortfallMicro = computeLiquidityShortfallMicro({
    availableMicro: availableSettlementUsdcMicro,
    reservedMicro: ZERO,
    obligationsMicro: upcomingObligationsMicro,
  });

  const denomMicro =
    totalTreasuryUsdMicro !== null && totalTreasuryUsdMicro > ZERO
      ? totalTreasuryUsdMicro
      : null;

  const allocations: NetworkAllocation[] = [
    {
      id: "hedera",
      name: hederaNet.name,
      configured: true,
      status: hederaStatus,
      valuedUsdMicro: hederaUsdcMicro,
      sharePct:
        hederaUsdcMicro !== null && denomMicro !== null
          ? computeSharePercent(hederaUsdcMicro, denomMicro)
          : hederaUsdcMicro === ZERO && denomMicro === null
            ? null
            : null,
      usdcFormatted:
        hederaUsdcMicro !== null
          ? `${formatIntegerTokenUnits(hederaUsdcMicro, 6, 2)} USDC`
          : null,
      nativeFormatted: availableSettlementNativeLabel,
      partialValuation: true,
      note:
        hederaStatus === "error" || hederaStatus === "unavailable"
          ? hederaInspection?.error ?? "Mirror Node query unavailable"
          : hederaInspection?.usdcAssociated === false
            ? "Account exists; Circle USDC token not yet associated"
            : "Read-only Hedera Mirror Node check; HBAR unpriced in USD",
    },
    {
      id: "unichain",
      name: unichainNet.name,
      configured: hasUnichain,
      status: unichainStatus,
      valuedUsdMicro: hasUnichain ? unichainUsdcMicro : null,
      sharePct:
        hasUnichain && unichainUsdcMicro !== null && denomMicro !== null
          ? computeSharePercent(unichainUsdcMicro, denomMicro)
          : null,
      usdcFormatted:
        hasUnichain && unichainUsdcMicro !== null
          ? `${formatIntegerTokenUnits(unichainUsdcMicro, 6, 2)} USDC`
          : null,
      nativeFormatted:
        hasUnichain && unichainInspection?.nativeEthBalance
          ? `${unichainInspection.nativeEthBalance} ETH`
          : null,
      partialValuation: hasUnichain,
      note: !hasUnichain
        ? "Not configured during onboarding"
        : unichainStatus === "error" || unichainStatus === "unavailable"
          ? unichainInspection?.error ?? "Unichain RPC unavailable"
          : "Sourcing account only — excludes Hedera settlement availability",
    },
  ];

  // Deterministic treasury indicators derived strictly from verified runtime state
  const indicators: TreasuryIndicator[] = [];

  if (hederaStatus === "error" || hederaStatus === "unavailable") {
    indicators.push({
      id: "missing-hedera-data",
      severity: "error",
      tag: "DATA UNAVAILABLE",
      title: "Hedera balance query failed",
      detail:
        hederaInspection?.error ??
        "Could not verify Hedera settlement balances from Mirror Node.",
    });
  } else if (hederaReady && hederaInspection?.usdcAssociated === false) {
    indicators.push({
      id: "missing-usdc-assoc",
      severity: "warning",
      tag: "ASSET SETUP",
      title: "Hedera USDC token not associated",
      detail: `Account ${workspace.settlementAccountId} is not associated with Circle USDC (${hederaNet.usdcAsset.identifier}) on ${hederaNet.shortName}.`,
    });
  }

  if (unichainStatus === "error" || unichainStatus === "unavailable") {
    indicators.push({
      id: "missing-unichain-data",
      severity: "warning",
      tag: "RPC NOTICE",
      title: "Unichain sourcing balance unavailable",
      detail:
        unichainInspection?.error ??
        `Could not verify Unichain RPC balances on ${unichainNet.shortName}.`,
    });
  }

  if (
    wallets.hedera.connected &&
    wallets.hedera.network !== null &&
    wallets.hedera.network !== workspace.environment
  ) {
    indicators.push({
      id: "wallet-net-mismatch",
      severity: "warning",
      tag: "NETWORK MISMATCH",
      title: "Connected wallet network differs",
      detail: `Wallet is connected to ${wallets.hedera.network}, whereas "${workspace.name}" is configured for ${hederaNet.name}.`,
    });
  }

  if (
    hederaUsdcMicro !== null &&
    hederaUsdcMicro === ZERO &&
    unichainUsdcMicro !== null &&
    unichainUsdcMicro > ZERO
  ) {
    indicators.push({
      id: "concentrated-unichain",
      severity: "info",
      tag: "CONCENTRATION",
      title: "Capital concentrated on Unichain sourcing",
      detail: `100% of valued USDC (${formatMicroUsd(unichainUsdcMicro)}) resides on ${unichainNet.shortName}; ${hederaNet.shortName} settlement USDC is $0.00.`,
    });
  }

  if (!wallets.hedera.connected) {
    indicators.push({
      id: "wallet-disconnected",
      severity: "info",
      tag: "WALLET LINK",
      title: "Wallet extension disconnected",
      detail:
        "Read-only Mirror Node inspection remains active; reconnect in the top wallet control before future approvals.",
    });
  }

  indicators.push({
    id: "policy-bounds",
    severity: "ok",
    tag: "POLICY GUARDRAIL",
    title: workspace.policy.requireHumanApproval
      ? "Human approval required for execution"
      : "Bounded policy guardrails active",
    detail: `Configured caps: ${workspace.policy.maxPerOperationUsdc} USDC/op and ${workspace.policy.maxDailySpendUsdc} USDC/day.`,
  });

  // Recent Activity derived strictly from genuine events
  const activity: TreasuryActivityEvent[] = [];

  for (const obj of userObjectives) {
    activity.push({
      id: `act-obj-${obj.id}`,
      type: "objective_creation",
      timestampIso: obj.stored?.createdAt ?? workspace.updatedAt,
      title: `Created objective "${obj.name}"`,
      description: `Target balance: ${formatObjectiveAmount(obj)} on ${obj.targetNetwork}`,
      statusLabel: OBJECTIVE_STATUS_LABELS[obj.status],
    });
  }

  if (accountChangeNotice) {
    activity.push({
      id: "act-account-change",
      type: "wallet_connection",
      timestampIso: new Date().toISOString(),
      title: "Wallet account update detected",
      description: accountChangeNotice,
      statusLabel: "Notice",
    });
  }

  if (wallets.hedera.connected && wallets.hedera.accountId) {
    activity.push({
      id: `act-wallet-${wallets.hedera.accountId}`,
      type: "wallet_connection",
      timestampIso: workspace.updatedAt,
      title: `${wallets.hedera.walletName ?? "Hedera Wallet"} connected`,
      description: `${wallets.hedera.accountId} (${wallets.hedera.network ?? workspace.environment})${
        wallets.evm.connected && wallets.evm.address
          ? ` + ${getEvmChainLabel(wallets.evm.chainId)}`
          : ""
      }`,
      statusLabel: wallets.hedera.verifiedOwnership ? "Verified" : "Connected",
    });
  }

  if (hederaInspection?.fetchedAt) {
    activity.push({
      id: `act-mirror-${hederaInspection.fetchedAt}`,
      type: "verified_settlement",
      timestampIso: hederaInspection.fetchedAt,
      title: `Read-only balance check (${hederaNet.shortName})`,
      description: `Queried ${workspace.settlementAccountId} via Hedera Mirror Node`,
      statusLabel: hederaInspection.status === "ready" ? "Verified" : "Incomplete",
    });
  }

  activity.push({
    id: `act-config-${workspace.id}`,
    type: "treasury_configuration",
    timestampIso: workspace.updatedAt,
    title: `Workspace "${workspace.name}" configured`,
    description: `Primary settlement: ${workspace.settlementAccountId} (${hederaNet.shortName})`,
    statusLabel: "Saved",
  });

  const timestamps = [
    hederaInspection?.fetchedAt,
    unichainInspection?.fetchedAt,
  ].filter((v): v is string => Boolean(v));
  const lastRefreshedAt =
    timestamps.length > 0 ? timestamps.sort().slice(-1)[0] : null;

  return {
    isDemo: false,
    hederaStatus,
    unichainStatus,
    totalTreasuryUsdMicro,
    totalValuationPartial,
    availableSettlementUsdcMicro,
    availableSettlementNativeLabel,
    reservedLiquidityMicro: ZERO,
    upcomingObligationsMicro,
    projectedShortfallMicro,
    usdcAssociated: hederaInspection?.usdcAssociated ?? null,
    allocations,
    allocationsPartial: totalValuationPartial || unichainIncomplete,
    obligations,
    objectives,
    indicators,
    activity,
    lastRefreshedAt,
  };
}
