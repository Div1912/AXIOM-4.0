"use client";

import { MonitoringStatus } from "@/components/monitoring/MonitoringStatus";
import { WorldModelPanel } from "@/components/execution/WorldModelPanel";
import { AgentRunPanel } from "@/components/intelligence/AgentRunPanel";
import { ExecutionLifecyclePanel } from "@/components/execution/ExecutionLifecyclePanel";
import { useCallback, useMemo, useState, useSyncExternalStore } from "react";
import Link from "next/link";
import {
  AlertTriangle,
  ArrowRight,
  ArrowUpRight,
  CheckCircle2,
  Clock,
  Cpu,
  History,
  Info,
  Landmark,
  Loader2,
  Plus,
  RefreshCw,
  ShieldCheck,
  Wallet,
} from "lucide-react";
import { PageContainer } from "@/components/app-shell/PageScaffold";
import { PortfolioChart } from "@/components/charts/PortfolioChart";
import { HederaMark, UnichainMark } from "@/components/icons/BrandMarks";
import { EthMark, UsdcMark } from "@/components/icons/WalletMarks";
import { useWallets } from "@/components/providers/WalletProvider";
import { CompactErrorBanner, CompactLoadingSkeleton } from "@/components/ui/StatePanels";
import { HEDERA_NETWORKS, UNICHAIN_NETWORKS } from "@/lib/networks";
import {
  getAllObjectivesSnapshot,
  subscribeObjectivesStore,
  type StoredFinancialObjective,
} from "@/lib/objectives";
import {
  getAllStoredObligationsSnapshot,
  subscribeTreasuryObligationsStore,
  type StoredTreasuryObligation,
} from "@/lib/treasury-management";
import {
  buildTreasuryOverviewModel,
  formatMicroUsd,
  formatObjectiveAmount,
  formatObjectiveDeadline,
  getDemoPortfolioSeries,
  OBJECTIVE_STATUS_LABELS,
  type ObligationStatus,
  type PortfolioRange,
} from "@/lib/treasury-overview";
import { useServerTreasury } from "@/lib/use-server-treasury";
import {
  getActiveWorkspaceSnapshot,
  subscribeWorkspaceStore,
} from "@/lib/workspace-storage";
import type { TreasuryWorkspace } from "@/types/onboarding";

const RANGES: PortfolioRange[] = ["24H", "7D", "30D", "90D"];
const EMPTY_OBJECTIVES: StoredFinancialObjective[] = [];
const EMPTY_OBLIGATIONS: StoredTreasuryObligation[] = [];

const OBLIGATION_BADGE: Record<ObligationStatus, { label: string; cls: string }> = {
  funded: {
    label: "Funded",
    cls: "border-[var(--axiom-accent-border)] bg-[var(--axiom-accent-dim)] text-[var(--axiom-accent)]",
  },
  funding_required: {
    label: "Funding required",
    cls: "border-[var(--axiom-warn)]/45 bg-[var(--axiom-warn-dim)] text-[var(--axiom-warn)]",
  },
  at_risk: {
    label: "At risk",
    cls: "border-[var(--axiom-danger)]/45 bg-[var(--axiom-danger-dim)] text-[var(--axiom-danger)]",
  },
  overdue: {
    label: "Overdue",
    cls: "border-[var(--axiom-danger)] bg-[var(--axiom-danger-dim)] text-[var(--axiom-danger)]",
  },
  unknown: {
    label: "Unknown",
    cls: "border-white/15 bg-black/50 text-white/65",
  },
};

export function TreasuryOverviewDashboard() {
  const { wallets, accountChangeNotice } = useWallets();
  const workspace = useSyncExternalStore<TreasuryWorkspace | null | undefined>(
    subscribeWorkspaceStore,
    getActiveWorkspaceSnapshot,
    () => undefined
  );
  const storedObjectives = useSyncExternalStore<StoredFinancialObjective[]>(
    subscribeObjectivesStore,
    getAllObjectivesSnapshot,
    () => EMPTY_OBJECTIVES
  );
  const storedObligations = useSyncExternalStore<StoredTreasuryObligation[]>(
    subscribeTreasuryObligationsStore,
    getAllStoredObligationsSnapshot,
    () => EMPTY_OBLIGATIONS
  );

  const [range, setRange] = useState<PortfolioRange>("7D");
  const [distributionMode, setDistributionMode] = useState<"allocation" | "assets">(
    "allocation"
  );
  const [refreshError, setRefreshError] = useState<string | null>(null);
  const server = useServerTreasury(workspace);

  const handleRefresh = useCallback(async () => {
    setRefreshError(null);
    const err = await server.refreshBalances();
    if (err) setRefreshError(err);
  }, [server]);

  const effectiveWorkspace = server.isGenuine ? (server.workspace ?? workspace) : workspace;
  const activeHederaInspection = server.isGenuine ? server.hederaInspection : null;
  const activeUnichainInspection = server.isGenuine ? server.unichainInspection : null;
  const effectiveObjectives = server.isGenuine ? server.objectives : storedObjectives;
  const effectiveObligations = server.isGenuine ? server.obligations : storedObligations;
  const nextObjective = server.objectives.find((o) => !["draft", "completed", "failed", "cancelled"].includes(o.status));

  const model = useMemo(() => {
    if (!effectiveWorkspace) return null;
    return buildTreasuryOverviewModel({
      workspace: effectiveWorkspace,
      wallets,
      hederaInspection: activeHederaInspection,
      unichainInspection: activeUnichainInspection,
      accountChangeNotice,
      storedObjectives: effectiveObjectives,
      storedObligations: effectiveObligations,
    });
  }, [
    accountChangeNotice,
    activeHederaInspection,
    activeUnichainInspection,
    effectiveObligations,
    effectiveObjectives,
    effectiveWorkspace,
    wallets,
  ]);

  if (!effectiveWorkspace || !model) return null;

  const hederaNet = HEDERA_NETWORKS[effectiveWorkspace.environment];
  const unichainEnv = effectiveWorkspace.externalFundingEnvironment ?? "unichain-sepolia";
  const unichainNet = UNICHAIN_NETWORKS[unichainEnv];

  const portfolioPoints =
    model.isDemo && model.totalTreasuryUsdMicro !== null
      ? getDemoPortfolioSeries(range, model.totalTreasuryUsdMicro)
      : [];

  const hederaLoading =
    !model.isDemo &&
    (server.status === "loading" || server.isRefreshing || model.hederaStatus === "loading");
  const hederaUnavailable =
    !model.isDemo &&
    !hederaLoading &&
    (server.status === "error" ||
      model.hederaStatus === "error" ||
      model.hederaStatus === "unavailable");
  const snapshotStale =
    server.isGenuine &&
    server.status === "ready" &&
    server.summary?.calculationInputs.observationStatus === "stale";

  const totalValueDisplay = hederaLoading
    ? "Querying..."
    : model.totalTreasuryUsdMicro !== null
      ? formatMicroUsd(model.totalTreasuryUsdMicro)
      : "Unavailable";

  const availableSettlementDisplay = hederaLoading
    ? "Querying..."
    : effectiveWorkspace.defaultSettlementAsset === "HBAR"
      ? (model.availableSettlementNativeLabel ?? "Unavailable")
      : model.availableSettlementUsdcMicro !== null
        ? `${formatMicroUsd(model.availableSettlementUsdcMicro).slice(1)} USDC`
        : "Unavailable";

  const shortfallDisplay = hederaLoading
    ? "Calculating..."
    : model.projectedShortfallMicro !== null
      ? formatMicroUsd(model.projectedShortfallMicro)
      : "Unknown";

  const hederaAlloc = model.allocations.find((a) => a.id === "hedera");
  const unichainAlloc = model.allocations.find((a) => a.id === "unichain");

  return (
    <PageContainer layout="overview">
      <div className="space-y-6">
        {/* 1. Page Header */}
        <div className="flex flex-col justify-between gap-4 border-b border-white/10 pb-5 lg:flex-row lg:items-end">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2 font-mono-tabular text-[11px]">
              <span className="text-[#AFDDFF]">[ WORKSPACE // OVERVIEW ]</span>
              <span className="text-white/30">·</span>
              <span className="font-medium text-white">{effectiveWorkspace.name}</span>
              <span
                className={`rounded-[3px] border px-1.5 py-0.5 text-[10px] ${
                  model.isDemo
                    ? "border-[var(--axiom-warn)]/40 bg-[var(--axiom-warn-dim)] text-[var(--axiom-warn)]"
                    : "border-[#AFDDFF]/35 bg-[#AFDDFF]/10 text-[#AFDDFF]"
                }`}
              >
                {model.isDemo ? "SIMULATED DEMO" : hederaNet.name.toUpperCase()}
              </span>
            </div>
            <h1 className="mt-1.5 font-graphik text-2xl tracking-tight text-white sm:text-[28px]">
              Overview
            </h1>
            <p className="mt-1 max-w-[66ch] text-sm text-[var(--axiom-ink-secondary)]">
              Settlement liquidity readiness, cross-network capital allocation,
              upcoming obligations, and verified treasury posture.
            </p>
            <div className="mt-2 flex flex-wrap items-center gap-3 font-mono-tabular text-[11px] text-[var(--axiom-ink-secondary)]">
              <span>
                {model.isDemo
                  ? "Deterministic simulation snapshot"
                  : model.lastRefreshedAt
                    ? `Last refresh: ${new Date(model.lastRefreshedAt).toLocaleTimeString("en-US", {
                        hour: "2-digit",
                        minute: "2-digit",
                        second: "2-digit",
                      })}`
                    : "Awaiting live network verification"}
              </span>
              {!model.isDemo && (
                <button
                  type="button"
                  onClick={() => void handleRefresh()}
                  disabled={hederaLoading}
                  className="inline-flex items-center gap-1 text-[#AFDDFF] hover:underline disabled:opacity-50"
                >
                  <RefreshCw
                    className={`h-3 w-3 ${hederaLoading ? "animate-spin" : ""}`}
                  />
                  Refresh balances
                </button>
              )}
            </div>
          </div>

          <div className="flex shrink-0 flex-wrap items-center gap-2.5">
            <Link
              href="/app/treasury"
              className="inline-flex min-h-[38px] items-center gap-1.5 rounded-[4px] border border-white/15 bg-black/50 px-3.5 font-manrope text-xs font-medium text-white transition-colors hover:border-[#AFDDFF]/60 hover:text-[#AFDDFF]"
            >
              <Landmark className="h-3.5 w-3.5" />
              View Treasury
            </Link>
            <Link
              href="/app/intelligence/objectives/new"
              className="inline-flex min-h-[38px] items-center gap-1.5 rounded-[4px] bg-[#AFDDFF] px-3.5 font-manrope text-xs font-medium text-black transition-colors hover:bg-[#c8e8ff]"
            >
              <Plus className="h-3.5 w-3.5" />
              New Objective
            </Link>
          </div>
        </div>

        {server.isGenuine && server.status === "loading" && (
          <CompactLoadingSkeleton rows={2} label="Loading persisted treasury records..." />
        )}

        {server.isGenuine &&
          (server.status === "unauthorized" || server.status === "error") && (
            <CompactErrorBanner
              title={
                server.status === "unauthorized"
                  ? "Workspace authentication required"
                  : "Unable to load persisted treasury"
              }
              message={server.error ?? "Server persistence check failed."}
              onRetry={() => void server.reload()}
              actionLabel={
                server.status === "unauthorized" ? "Sign in / Import" : undefined
              }
              actionHref={server.status === "unauthorized" ? "/onboarding" : undefined}
            />
          )}

        {server.isGenuine && server.serverId && <MonitoringStatus workspaceId={server.serverId} />}
        {server.isGenuine && server.serverId && (
          <WorldModelPanel workspaceId={server.serverId} objectiveId={nextObjective?.id} focus="overview" compact />
        )}

        {server.isGenuine && server.serverId && nextObjective && (
          <AgentRunPanel workspaceId={server.serverId} objectiveId={nextObjective.id} compact />
        )}
        {server.isGenuine && server.serverId && (
          <ExecutionLifecyclePanel workspaceId={server.serverId} objectiveId={nextObjective?.id} focus="overview" compact />
        )}

        {refreshError && (
          <CompactErrorBanner
            title="Balance refresh failed"
            message={refreshError}
            onRetry={() => void handleRefresh()}
          />
        )}

        {snapshotStale && (
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-[5px] border border-[var(--axiom-warn)]/40 bg-[var(--axiom-warn-dim)] px-4 py-2.5 text-xs">
            <div className="flex items-center gap-2 text-white/90">
              <Clock className="h-3.5 w-3.5 shrink-0 text-[var(--axiom-warn)]" />
              <span>
                Observed balances are stale (older than 5 minutes). Refresh before making allocation decisions.
              </span>
            </div>
            <button
              type="button"
              onClick={() => void handleRefresh()}
              disabled={hederaLoading}
              className="rounded-[3px] border border-white/20 bg-black/60 px-2.5 py-1 font-manrope text-[11px] font-medium text-white hover:border-[#AFDDFF]/60 disabled:opacity-50"
            >
              Refresh balances
            </button>
          </div>
        )}

        {/* Query Failure Banner (never masked as $0.00) */}
        {hederaUnavailable && server.status === "ready" && (
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-[5px] border border-[var(--axiom-danger)]/40 bg-[var(--axiom-danger-dim)] px-4 py-3 text-xs">
            <div className="flex items-center gap-2.5 text-white/90">
              <AlertTriangle className="h-4 w-4 shrink-0 text-[var(--axiom-danger)]" />
              <span>
                {activeHederaInspection?.error ??
                  `Unable to verify live balances on ${hederaNet.name}.`}
              </span>
            </div>
            <button
              type="button"
              onClick={() => void handleRefresh()}
              className="rounded-[3px] border border-white/20 bg-black/60 px-2.5 py-1 font-manrope text-[11px] font-medium text-white hover:border-[#AFDDFF]/60"
            >
              Retry Query
            </button>
          </div>
        )}

        {/* 2. Treasury Financial Metrics (Hairline 4-Column Ledger Band) */}
        <section aria-label="Treasury financial metrics">
          <div className="grid grid-cols-1 gap-px overflow-hidden rounded-[6px] border border-white/12 bg-white/10 backdrop-blur-md sm:grid-cols-2 xl:grid-cols-4">
            {/* Total Treasury Value */}
            <div className="bg-[#0B0E11]/88 p-4 sm:p-5">
              <div className="flex items-center justify-between gap-2 font-mono-tabular text-[10px] tracking-wider text-[var(--axiom-ink-secondary)]">
                <span>TOTAL TREASURY VALUE</span>
                {model.totalValuationPartial && (
                  <span className="rounded-[2px] border border-white/15 px-1.5 py-0.5 text-[9px] text-white/75">
                    PARTIAL USD
                  </span>
                )}
              </div>
              <div
                className={`mt-2 font-mono-tabular text-2xl font-bold tracking-tight ${
                  hederaUnavailable ? "text-[var(--axiom-danger)]" : "text-white"
                }`}
              >
                {hederaLoading && <Loader2 className="mr-2 inline h-4 w-4 animate-spin text-[#AFDDFF]" />}
                {totalValueDisplay}
              </div>
              <div className="mt-1.5 text-xs text-[var(--axiom-ink-secondary)]">
                {hederaUnavailable
                  ? "Mirror query failed (not confirmed zero)"
                  : model.totalValuationPartial
                    ? "USD-pegged USDC reserves (native gas excluded)"
                    : "Across configured treasury accounts"}
              </div>
            </div>

            {/* Available Settlement Liquidity */}
            <div className="bg-[#0B0E11]/88 p-4 sm:p-5">
              <div className="flex items-center justify-between gap-2 font-mono-tabular text-[10px] tracking-wider text-[var(--axiom-ink-secondary)]">
                <span>SETTLEMENT LIQUIDITY</span>
                <span className="text-[#AFDDFF]">HEDERA</span>
              </div>
              <div
                className={`mt-2 font-mono-tabular text-2xl font-bold tracking-tight ${
                  hederaUnavailable
                    ? "text-[var(--axiom-danger)]"
                    : model.availableSettlementUsdcMicro !== null &&
                        model.availableSettlementUsdcMicro > BigInt(0)
                      ? "text-[#AFDDFF]"
                      : "text-white"
                }`}
              >
                {availableSettlementDisplay}
              </div>
              <div className="mt-1.5 text-xs text-[var(--axiom-ink-secondary)]">
                {model.usdcAssociated === false
                  ? "HTS USDC token not yet associated"
                  : effectiveWorkspace.defaultSettlementAsset === "HBAR" &&
                      model.availableSettlementNativeLabel
                    ? `Native gas: ${model.availableSettlementNativeLabel}`
                    : `Finalized destination funds · Reserved: ${formatMicroUsd(model.reservedLiquidityMicro)}`}
              </div>
            </div>

            {/* Upcoming Financial Obligations */}
            <div className="bg-[#0B0E11]/88 p-4 sm:p-5">
              <div className="flex items-center justify-between gap-2 font-mono-tabular text-[10px] tracking-wider text-[var(--axiom-ink-secondary)]">
                <span>UPCOMING OBLIGATIONS</span>
                <span>{model.obligations.length} DUE</span>
              </div>
              <div className="mt-2 font-mono-tabular text-2xl font-bold tracking-tight text-white">
                {formatMicroUsd(model.upcomingObligationsMicro)}
              </div>
              <div className="mt-1.5 text-xs text-[var(--axiom-ink-secondary)]">
                {model.obligations.length > 0
                  ? `${model.obligations.length} active settlement horizon target`
                  : "No scheduled obligations configured"}
              </div>
            </div>

            {/* Projected Liquidity Shortfall */}
            <div className="bg-[#0B0E11]/88 p-4 sm:p-5">
              <div className="flex items-center justify-between gap-2 font-mono-tabular text-[10px] tracking-wider text-[var(--axiom-ink-secondary)]">
                <span>PROJECTED SHORTFALL</span>
                <span>NET GAP</span>
              </div>
              <div
                className={`mt-2 font-mono-tabular text-2xl font-bold tracking-tight ${
                  model.projectedShortfallMicro === null
                    ? "text-white/65"
                    : model.projectedShortfallMicro > BigInt(0)
                      ? "text-[var(--axiom-warn)]"
                      : "text-[var(--axiom-accent)]"
                }`}
              >
                {shortfallDisplay}
              </div>
              <div className="mt-1.5 text-xs text-[var(--axiom-ink-secondary)]">
                {model.projectedShortfallMicro === null
                  ? "Awaiting settlement balance verification"
                  : model.projectedShortfallMicro > BigInt(0)
                    ? "Eligible Hedera liquidity below obligation"
                    : "Current obligations fully covered"}
              </div>
            </div>
          </div>
        </section>

        {/* 3 & 4. Portfolio Performance + Capital Distribution */}
        <div className="grid grid-cols-1 gap-5 xl:grid-cols-12">
          {/* Portfolio Performance */}
          <section
            aria-label="Portfolio performance"
            className="rounded-[6px] border border-white/12 bg-[#0B0E11]/76 p-5 backdrop-blur-md xl:col-span-8"
          >
            <div className="mb-4 flex flex-wrap items-center justify-between gap-3 border-b border-white/10 pb-3.5">
              <div>
                <div className="flex items-center gap-2">
                  <h2 className="font-display text-base font-semibold text-white">
                    Portfolio Performance
                  </h2>
                  {model.isDemo && (
                    <span className="rounded-[3px] border border-[var(--axiom-warn)]/40 bg-[var(--axiom-warn-dim)] px-1.5 py-0.5 font-mono-tabular text-[10px] text-[var(--axiom-warn)]">
                      SIMULATED
                    </span>
                  )}
                </div>
                <p className="mt-0.5 text-xs text-[var(--axiom-ink-secondary)]">
                  Treasury valuation history (reflects balances rather than
                  realized investment PnL)
                </p>
              </div>

              <div
                role="group"
                aria-label="Portfolio time range"
                className="inline-flex rounded-[4px] border border-white/12 bg-black/50 p-0.5"
              >
                {RANGES.map((item) => (
                  <button
                    key={item}
                    type="button"
                    onClick={() => setRange(item)}
                    aria-pressed={range === item}
                    className={`rounded-[3px] px-2.5 py-1 font-mono-tabular text-[11px] font-medium transition-colors ${
                      range === item
                        ? "bg-[#AFDDFF] text-black"
                        : "text-white/70 hover:text-white"
                    }`}
                  >
                    {item}
                  </button>
                ))}
              </div>
            </div>

            <PortfolioChart
              points={portfolioPoints}
              range={range}
              currentValuationLabel={totalValueDisplay}
              isDemo={model.isDemo}
              valuationUnavailable={hederaUnavailable}
            />
          </section>

          {/* Capital Distribution */}
          <section
            aria-label="Capital distribution"
            className="flex flex-col justify-between rounded-[6px] border border-white/12 bg-[#0B0E11]/76 p-5 backdrop-blur-md xl:col-span-4"
          >
            <div>
              <div className="flex items-center justify-between gap-2 border-b border-white/10 pb-3.5">
                <div>
                  <h2 className="font-display text-base font-semibold text-white">
                    Capital Distribution
                  </h2>
                  <p className="mt-0.5 text-xs text-[var(--axiom-ink-secondary)]">
                    {model.allocationsPartial
                      ? "Partial USDC breakdown"
                      : "By configured network"}
                  </p>
                </div>

                <div className="inline-flex rounded-[4px] border border-white/12 bg-black/50 p-0.5 font-mono-tabular text-[10px]">
                  <button
                    type="button"
                    onClick={() => setDistributionMode("allocation")}
                    aria-pressed={distributionMode === "allocation"}
                    className={`rounded-[3px] px-2 py-1 ${
                      distributionMode === "allocation"
                        ? "bg-[#AFDDFF] text-black"
                        : "text-white/65 hover:text-white"
                    }`}
                  >
                    Share
                  </button>
                  <button
                    type="button"
                    onClick={() => setDistributionMode("assets")}
                    aria-pressed={distributionMode === "assets"}
                    className={`rounded-[3px] px-2 py-1 ${
                      distributionMode === "assets"
                        ? "bg-[#AFDDFF] text-black"
                        : "text-white/65 hover:text-white"
                    }`}
                  >
                    Assets
                  </button>
                </div>
              </div>

              {/* Stacked Allocation Bar */}
              <div className="mt-4">
                <div className="flex h-2.5 w-full overflow-hidden rounded-[3px] bg-white/10">
                  {hederaAlloc?.sharePct !== null &&
                    hederaAlloc?.sharePct !== undefined &&
                    hederaAlloc.sharePct > 0 && (
                      <div
                        className="bg-[#AFDDFF] transition-[width] duration-300"
                        style={{ width: `${hederaAlloc.sharePct}%` }}
                        title={`Hedera ${hederaAlloc.sharePct}%`}
                      />
                    )}
                  {unichainAlloc?.sharePct !== null &&
                    unichainAlloc?.sharePct !== undefined &&
                    unichainAlloc.sharePct > 0 && (
                      <div
                        className="bg-[var(--axiom-accent)] transition-[width] duration-300"
                        style={{ width: `${unichainAlloc.sharePct}%` }}
                        title={`Unichain ${unichainAlloc.sharePct}%`}
                      />
                    )}
                </div>
              </div>

              {/* Network Rows */}
              <div className="mt-4 space-y-2.5">
                {[hederaAlloc, unichainAlloc].map((alloc) => {
                  if (!alloc) return null;
                  const isHedera = alloc.id === "hedera";
                  return (
                    <div
                      key={alloc.id}
                      className="rounded-[4px] border border-white/10 bg-black/45 p-3"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <div className="flex min-w-0 items-center gap-2">
                          <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-[4px] border border-white/12 bg-black/60 text-white">
                            {isHedera ? (
                              <HederaMark className="h-4 w-4" />
                            ) : (
                              <UnichainMark className="h-4 w-4" />
                            )}
                          </span>
                          <div className="min-w-0">
                            <div className="truncate font-display text-xs font-semibold text-white">
                              {alloc.name}
                            </div>
                            <div className="font-mono-tabular text-[10px] text-[var(--axiom-ink-secondary)]">
                              {alloc.configured
                                ? isHedera
                                  ? "Settlement"
                                  : "Sourcing only"
                                : "Not configured"}
                            </div>
                          </div>
                        </div>

                        <div className="text-right font-mono-tabular">
                          {distributionMode === "allocation" ? (
                            <>
                              <div className="text-xs font-semibold text-white">
                                {alloc.valuedUsdMicro !== null
                                  ? formatMicroUsd(alloc.valuedUsdMicro)
                                  : alloc.status === "loading"
                                    ? "..."
                                    : "—"}
                              </div>
                              <div className="text-[10px] text-[#AFDDFF]">
                                {alloc.sharePct !== null
                                  ? `${alloc.sharePct}%`
                                  : alloc.configured
                                    ? alloc.status === "error" ||
                                      alloc.status === "unavailable"
                                      ? "Unavailable"
                                      : "Unvalued"
                                    : "Unlinked"}
                              </div>
                            </>
                          ) : (
                            <div className="space-y-0.5 text-[10px]">
                              <div className="flex items-center justify-end gap-1 text-white">
                                <UsdcMark className="h-3 w-3" />
                                <span>{alloc.usdcFormatted ?? "—"}</span>
                              </div>
                              <div className="flex items-center justify-end gap-1 text-[var(--axiom-ink-secondary)]">
                                {!isHedera && <EthMark className="h-3 w-3" />}
                                <span>{alloc.nativeFormatted ?? "—"}</span>
                              </div>
                            </div>
                          )}
                        </div>
                      </div>
                      <p className="mt-2 truncate text-[11px] text-[var(--axiom-ink-secondary)]">
                        {alloc.note}
                      </p>
                    </div>
                  );
                })}
              </div>
            </div>

            <div className="mt-4 flex items-center justify-between border-t border-white/10 pt-3">
              <span className="font-mono-tabular text-[10px] text-[var(--axiom-ink-secondary)]">
                {unichainAlloc?.configured ? `Chain: ${unichainNet.shortName}` : "Hedera-only"}
              </span>
              <Link
                href="/app/treasury"
                className="inline-flex items-center gap-1 font-manrope text-xs font-medium text-[#AFDDFF] hover:underline"
              >
                Treasury details
                <ArrowRight className="h-3 w-3" />
              </Link>
            </div>
          </section>
        </div>

        {/* 5. Signature Section: Liquidity & Upcoming Obligations */}
        <section
          aria-label="Liquidity and upcoming obligations"
          className="rounded-[6px] border border-white/12 bg-[#0B0E11]/76 p-5 backdrop-blur-md"
        >
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-white/10 pb-3.5">
            <div>
              <h2 className="font-display text-base font-semibold text-white">
                Liquidity &amp; Upcoming Obligations
              </h2>
              <p className="mt-0.5 text-xs text-[var(--axiom-ink-secondary)]">
                Destination settlement liquidity compared against scheduled
                payment commitments
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-3 font-mono-tabular text-xs">
              <span className="text-[var(--axiom-ink-secondary)]">
                Eligible Hedera:{" "}
                <strong className="text-white">{availableSettlementDisplay}</strong>
              </span>
              <span className="text-white/25">|</span>
              <span className="text-[var(--axiom-ink-secondary)]">
                Funding Gap:{" "}
                <strong
                  className={
                    model.projectedShortfallMicro &&
                    model.projectedShortfallMicro > BigInt(0)
                      ? "text-[var(--axiom-warn)]"
                      : "text-[var(--axiom-accent)]"
                  }
                >
                  {shortfallDisplay}
                </strong>
              </span>
              <Link
                href="/app/treasury/obligations"
                className="inline-flex items-center gap-1 font-manrope font-medium text-[#AFDDFF] hover:underline"
              >
                Manage
                <ArrowUpRight className="h-3.5 w-3.5" />
              </Link>
            </div>
          </div>

          {model.obligations.length === 0 ? (
            <div className="mt-4 flex flex-wrap items-center justify-between gap-4 rounded-[4px] border border-dashed border-white/12 bg-black/35 px-4 py-5">
              <div className="flex items-center gap-3">
                <Clock className="h-4 w-4 shrink-0 text-[#AFDDFF]" />
                <div>
                  <div className="font-display text-sm font-semibold text-white">
                    No upcoming obligations scheduled
                  </div>
                  <p className="text-xs text-[var(--axiom-ink-secondary)]">
                    Configure obligation targets in Treasury Obligations to monitor
                    projected shortfalls against Hedera liquidity.
                  </p>
                </div>
              </div>
              <Link
                href="/app/treasury/obligations"
                className="inline-flex items-center gap-1.5 rounded-[4px] border border-white/15 bg-black/60 px-3 py-1.5 font-manrope text-xs font-medium text-white hover:border-[#AFDDFF]/60 hover:text-[#AFDDFF]"
              >
                Open Obligations
                <ArrowRight className="h-3.5 w-3.5" />
              </Link>
            </div>
          ) : (
            <div className="mt-3 overflow-x-auto">
              <table className="w-full min-w-[640px] border-collapse text-left text-xs">
                <thead>
                  <tr className="border-b border-white/10 font-mono-tabular text-[10px] tracking-wider text-[var(--axiom-ink-secondary)]">
                    <th className="py-2.5 pr-4 font-medium">OBLIGATION</th>
                    <th className="py-2.5 px-3 font-medium">ASSET</th>
                    <th className="py-2.5 px-3 font-medium">AMOUNT</th>
                    <th className="py-2.5 px-3 font-medium">NETWORK</th>
                    <th className="py-2.5 px-3 font-medium">DEADLINE</th>
                    <th className="py-2.5 pl-3 text-right font-medium">STATUS</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-white/8">
                  {model.obligations.map((obl) => {
                    const badge = OBLIGATION_BADGE[obl.status];
                    return (
                      <tr key={obl.id} className="hover:bg-white/[0.02]">
                        <td className="py-3 pr-4 font-display font-medium text-white">
                          {obl.name}
                        </td>
                        <td className="py-3 px-3 font-mono-tabular text-white/85">
                          {obl.requiredAsset}
                        </td>
                        <td className="py-3 px-3 font-mono-tabular font-semibold text-white">
                          {formatObjectiveAmount({
                            amountMicro: obl.amountMicro,
                            asset: obl.requiredAsset,
                          })}
                        </td>
                        <td className="py-3 px-3 text-[var(--axiom-ink-secondary)]">
                          {obl.settlementNetwork}
                        </td>
                        <td className="py-3 px-3 font-mono-tabular text-white/80">
                          {formatObjectiveDeadline(obl.deadlineIso)}
                        </td>
                        <td className="py-3 pl-3 text-right">
                          <span
                            className={`inline-flex rounded-[3px] border px-2 py-0.5 font-mono-tabular text-[10px] font-medium ${badge.cls}`}
                          >
                            {badge.label}
                          </span>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </section>

        {/* 6 & 7. Active Financial Objectives + AXIOM Intelligence Summary */}
        <div className="grid grid-cols-1 gap-5 lg:grid-cols-12">
          {/* Active Financial Objectives */}
          <section
            aria-label="Active financial objectives"
            className="flex flex-col justify-between rounded-[6px] border border-white/12 bg-[#0B0E11]/76 p-5 backdrop-blur-md lg:col-span-7"
          >
            <div>
              <div className="flex items-center justify-between gap-3 border-b border-white/10 pb-3.5">
                <div>
                  <h2 className="font-display text-base font-semibold text-white">
                    Active Financial Objectives
                  </h2>
                  <p className="mt-0.5 text-xs text-[var(--axiom-ink-secondary)]">
                    Lifecycle state across configured treasury mandates
                  </p>
                </div>
                <Link
                  href="/app/intelligence"
                  className="inline-flex items-center gap-1 font-manrope text-xs font-medium text-[#AFDDFF] hover:underline"
                >
                  Intelligence
                  <ArrowRight className="h-3 w-3" />
                </Link>
              </div>

              {model.objectives.length === 0 ? (
                <div className="mt-4 flex flex-col items-start justify-between gap-3 rounded-[4px] border border-dashed border-white/12 bg-black/35 p-4 sm:flex-row sm:items-center">
                  <div className="space-y-1">
                    <div className="font-display text-sm font-semibold text-white">
                      No active financial objectives
                    </div>
                    <p className="text-xs text-[var(--axiom-ink-secondary)]">
                      Objective execution and autonomous evaluation launch in
                      Phase 03.04. Prepare objectives from the Intelligence route.
                    </p>
                  </div>
                  <Link
                    href="/app/intelligence/objectives/new"
                    className="inline-flex shrink-0 items-center gap-1.5 rounded-[4px] bg-[#AFDDFF] px-3 py-1.5 font-manrope text-xs font-medium text-black hover:bg-[#c8e8ff]"
                  >
                    <Plus className="h-3.5 w-3.5" />
                    New Objective
                  </Link>
                </div>
              ) : (
                <div className="mt-3 divide-y divide-white/10">
                  {model.objectives.map((obj) => (
                    <Link
                      key={obj.id}
                      href={`/app/intelligence?objective=${encodeURIComponent(obj.id)}`}
                      className="flex flex-wrap items-center justify-between gap-3 py-3 transition-colors hover:bg-white/[0.02]"
                    >
                      <div className="min-w-0">
                        <div className="font-display text-sm font-semibold text-white">
                          {obj.name}
                        </div>
                        <div className="mt-0.5 font-mono-tabular text-[11px] text-[var(--axiom-ink-secondary)]">
                          {formatObjectiveAmount(obj)} ·{" "}
                          {obj.targetNetwork} · Due{" "}
                          {formatObjectiveDeadline(obj.deadlineIso)}
                        </div>
                      </div>
                      <div className="text-right">
                        <span className="inline-flex rounded-[3px] border border-[#AFDDFF]/35 bg-[#AFDDFF]/10 px-2 py-0.5 font-mono-tabular text-[10px] font-medium text-[#AFDDFF]">
                          {OBJECTIVE_STATUS_LABELS[obj.status]}
                        </span>
                        {obj.progressLabel && (
                          <div className="mt-1 font-mono-tabular text-[10px] text-[var(--axiom-ink-secondary)]">
                            {obj.progressLabel}
                          </div>
                        )}
                      </div>
                    </Link>
                  ))}
                </div>
              )}
            </div>
          </section>

          {/* AXIOM Intelligence Summary */}
          <section
            aria-label="AXIOM intelligence summary"
            className="flex flex-col justify-between rounded-[6px] border border-white/12 bg-[#0B0E11]/76 p-5 backdrop-blur-md lg:col-span-5"
          >
            <div>
              <div className="flex items-center justify-between gap-2 border-b border-white/10 pb-3.5">
                <div className="flex items-center gap-2">
                  <Cpu className="h-4 w-4 text-[#AFDDFF]" />
                  <h2 className="font-display text-base font-semibold text-white">
                    AXIOM Summary
                  </h2>
                </div>
                <span className="rounded-[3px] border border-white/12 bg-black/50 px-2 py-0.5 font-mono-tabular text-[9px] tracking-wider text-[#AFDDFF]">
                  DETERMINISTIC INDICATORS
                </span>
              </div>

              <div className="mt-3 space-y-2">
                {model.indicators.map((ind) => (
                  <div
                    key={ind.id}
                    className={`rounded-[4px] border p-3 ${
                      ind.severity === "error"
                        ? "border-[var(--axiom-danger)]/40 bg-[var(--axiom-danger-dim)]"
                        : ind.severity === "warning"
                          ? "border-[var(--axiom-warn)]/35 bg-[var(--axiom-warn-dim)]"
                          : ind.severity === "ok"
                            ? "border-[var(--axiom-accent-border)] bg-[var(--axiom-accent-dim)]/50"
                            : "border-white/10 bg-black/45"
                    }`}
                  >
                    <div className="flex items-center gap-1.5 font-mono-tabular text-[10px] font-semibold">
                      {ind.severity === "ok" ? (
                        <CheckCircle2 className="h-3.5 w-3.5 text-[var(--axiom-accent)]" />
                      ) : ind.severity === "warning" || ind.severity === "error" ? (
                        <AlertTriangle
                          className={`h-3.5 w-3.5 ${
                            ind.severity === "error"
                              ? "text-[var(--axiom-danger)]"
                              : "text-[var(--axiom-warn)]"
                          }`}
                        />
                      ) : (
                        <Info className="h-3.5 w-3.5 text-[#AFDDFF]" />
                      )}
                      <span className="text-white/90">{ind.tag}</span>
                    </div>
                    <div className="mt-1 font-display text-xs font-semibold text-white">
                      {ind.title}
                    </div>
                    <p className="mt-0.5 text-[11px] leading-relaxed text-[var(--axiom-ink-secondary)]">
                      {ind.detail}
                    </p>
                  </div>
                ))}
              </div>
            </div>

            <div className="mt-4 flex items-center justify-between border-t border-white/10 pt-3">
              <span className="text-[11px] text-[var(--axiom-ink-secondary)]">
                Pre-agent status signals
              </span>
              <Link
                href="/app/intelligence"
                className="inline-flex items-center gap-1 font-manrope text-xs font-medium text-[#AFDDFF] hover:underline"
              >
                Open Intelligence
                <ArrowRight className="h-3 w-3" />
              </Link>
            </div>
          </section>
        </div>

        {/* 8. Recent Financial Activity */}
        <section
          aria-label="Recent financial activity"
          className="rounded-[6px] border border-white/12 bg-[#0B0E11]/76 p-5 backdrop-blur-md"
        >
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-white/10 pb-3.5">
            <div className="flex items-center gap-2">
              <History className="h-4 w-4 text-[#AFDDFF]" />
              <h2 className="font-display text-base font-semibold text-white">
                Recent Financial Activity
              </h2>
            </div>
            <Link
              href="/app/activity"
              className="inline-flex items-center gap-1 font-manrope text-xs font-medium text-[#AFDDFF] hover:underline"
            >
              View All Activity
              <ArrowRight className="h-3 w-3" />
            </Link>
          </div>

          <div className="mt-3 divide-y divide-white/8">
            {model.activity.map((ev) => (
              <div
                key={ev.id}
                className="flex flex-col justify-between gap-2 py-3 sm:flex-row sm:items-center"
              >
                <div className="flex min-w-0 items-start gap-2.5">
                  <span className="mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-[4px] border border-white/12 bg-black/50 text-[#AFDDFF]">
                    {ev.type === "wallet_connection" ? (
                      <Wallet className="h-3.5 w-3.5" />
                    ) : (
                      <ShieldCheck className="h-3.5 w-3.5" />
                    )}
                  </span>
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-display text-xs font-semibold text-white">
                        {ev.title}
                      </span>
                      {ev.simulated && (
                        <span className="rounded-[2px] border border-[var(--axiom-warn)]/40 bg-[var(--axiom-warn-dim)] px-1.5 py-0.5 font-mono-tabular text-[9px] text-[var(--axiom-warn)]">
                          SIMULATED
                        </span>
                      )}
                    </div>
                    <p className="truncate text-xs text-[var(--axiom-ink-secondary)]">
                      {ev.description}
                    </p>
                  </div>
                </div>

                <div className="flex shrink-0 items-center gap-3 pl-9 sm:pl-0">
                  <span className="font-mono-tabular text-[11px] text-[var(--axiom-ink-secondary)]">
                    {new Date(ev.timestampIso).toLocaleDateString("en-US", {
                      month: "short",
                      day: "numeric",
                    })}
                  </span>
                  <span className="rounded-[3px] border border-white/12 bg-black/50 px-2 py-0.5 font-mono-tabular text-[10px] text-[#AFDDFF]">
                    {ev.statusLabel}
                  </span>
                </div>
              </div>
            ))}
          </div>
        </section>
      </div>
    </PageContainer>
  );
}
