"use client";

import { useCallback, useMemo, useState, useSyncExternalStore } from "react";
import Link from "next/link";
import {
  AlertTriangle,
  ArrowRight,
  CheckCircle2,
  Clock,
  History,
  Info,
  Loader2,
  Plus,
  RefreshCw,
  ShieldCheck,
  Sparkles,
  Wallet,
} from "lucide-react";
import { PageContainer } from "@/components/app-shell/PageScaffold";
import { PortfolioChart } from "@/components/charts/PortfolioChart";
import { ExecutionLifecyclePanel } from "@/components/execution/ExecutionLifecyclePanel";
import { WorldModelPanel } from "@/components/execution/WorldModelPanel";
import { HederaMark, UnichainMark } from "@/components/icons/BrandMarks";
import { EthMark, UsdcMark } from "@/components/icons/WalletMarks";
import { AgentRunPanel } from "@/components/intelligence/AgentRunPanel";
import { MonitoringStatus } from "@/components/monitoring/MonitoringStatus";
import { useWallets } from "@/components/providers/WalletProvider";
import { CompactErrorBanner, CompactLoadingSkeleton } from "@/components/ui/StatePanels";
import { StatusPill, TechnicalDisclosure } from "@/components/ui/TechnicalDisclosure";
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
const ZERO = BigInt(0);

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
    label: "Pending verification",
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
  const nextObjective = server.objectives.find(
    (o) => !["draft", "completed", "failed", "cancelled"].includes(o.status)
  );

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
    (server.status === "loading" ||
      (server.status === "ready" && (server.isRefreshing || model.hederaStatus === "loading")));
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
    ? "Updating..."
    : model.totalTreasuryUsdMicro !== null
      ? formatMicroUsd(model.totalTreasuryUsdMicro)
      : "Unavailable";

  const availableSettlementDisplay = hederaLoading
    ? "Updating..."
    : effectiveWorkspace.defaultSettlementAsset === "HBAR"
      ? (model.availableSettlementNativeLabel ?? "Unavailable")
      : model.availableSettlementUsdcMicro !== null
        ? `${formatMicroUsd(model.availableSettlementUsdcMicro).slice(1)} USDC`
        : "Unavailable";

  const hederaAlloc = model.allocations.find((a) => a.id === "hedera");
  const unichainAlloc = model.allocations.find((a) => a.id === "unichain");

  const fundingCapitalDisplay = !unichainAlloc?.configured
    ? "Not linked"
    : hederaLoading || unichainAlloc.status === "loading"
      ? "Updating..."
      : unichainAlloc.valuedUsdMicro !== null
        ? formatMicroUsd(unichainAlloc.valuedUsdMicro)
        : unichainAlloc.nativeFormatted ?? "Unavailable";

  const serverReservedMicro = server.summary
    ? BigInt(server.summary.metrics.reservedCapital || "0") +
      BigInt(server.summary.metrics.committedCapital || "0")
    : model.reservedLiquidityMicro;
  const policyReserveMicro = BigInt(
    Math.round((effectiveWorkspace.policy.minTreasuryReserveUsdc ?? 0) * 1_000_000)
  );
  const protectedReservesMicro =
    serverReservedMicro > policyReserveMicro ? serverReservedMicro : policyReserveMicro;

  const shortfallDisplay = hederaLoading
    ? "Calculating..."
    : model.projectedShortfallMicro !== null
      ? formatMicroUsd(model.projectedShortfallMicro)
      : "Pending";

  const primaryObjective = model.objectives[0] ?? null;

  // Recommended next action derived strictly from live/demo state
  const recommendedAction = (() => {
    if (hederaUnavailable) {
      return {
        title: "Restore network balance verification",
        detail:
          activeHederaInspection?.error ??
          `Live balances on ${hederaNet.name} could not be confirmed yet.`,
        ctaLabel: "Retry Balance Check",
        href: null as string | null,
        onAction: () => void handleRefresh(),
        tone: "danger" as const,
      };
    }
    if (model.usdcAssociated === false) {
      return {
        title: "Associate Circle USDC on Hedera",
        detail: `Account ${effectiveWorkspace.settlementAccountId} needs HTS USDC token association before receiving USDC settlements.`,
        ctaLabel: "Inspect Wallets",
        href: "/app/treasury/wallets",
        onAction: undefined,
        tone: "warn" as const,
      };
    }
    if (!primaryObjective) {
      return {
        title: "Define your first settlement objective",
        detail:
          "Set a target settlement balance and deadline so AXIOM can evaluate funding strategies and risk.",
        ctaLabel: "New Objective",
        href: "/app/intelligence/objectives/new",
        onAction: undefined,
        tone: "ice" as const,
      };
    }
    if (model.projectedShortfallMicro !== null && model.projectedShortfallMicro > ZERO) {
      return {
        title: `Evaluate funding routes for ${formatMicroUsd(model.projectedShortfallMicro)} gap`,
        detail: `Available Hedera liquidity is below your active requirement. Review strategy options in Intelligence.`,
        ctaLabel: "Review Strategies",
        href: `/app/intelligence?objective=${encodeURIComponent(primaryObjective.id)}`,
        onAction: undefined,
        tone: "warn" as const,
      };
    }
    return {
      title: `Monitor "${primaryObjective.name}"`,
      detail:
        "Settlement liquidity currently meets obligations. Open Intelligence to review strategy proof and execution readiness.",
      ctaLabel: "Open Intelligence",
      href: `/app/intelligence?objective=${encodeURIComponent(primaryObjective.id)}`,
      onAction: undefined,
      tone: "success" as const,
    };
  })();

  return (
    <PageContainer layout="overview">
      <div className="space-y-6">
        {/* 1. Calm Institutional Header + Single Primary CTA */}
        <div className="flex flex-col justify-between gap-4 border-b border-white/10 pb-5 sm:flex-row sm:items-end">
          <div className="min-w-0">
            <h1 className="font-graphik text-2xl tracking-tight text-white sm:text-[28px]">
              Treasury Overview
            </h1>
            <p className="mt-1 max-w-[66ch] text-sm text-[var(--axiom-ink-secondary)]">
              Real-time treasury liquidity, settlement coverage, active objectives, and next recommended actions.
            </p>
            <div className="mt-2.5 flex flex-wrap items-center gap-3 text-xs text-[var(--axiom-ink-secondary)]">
              <span>
                {model.isDemo
                  ? "Simulation snapshot"
                  : model.lastRefreshedAt
                    ? `Updated ${new Date(model.lastRefreshedAt).toLocaleTimeString("en-US", {
                        hour: "2-digit",
                        minute: "2-digit",
                      })}`
                    : "Awaiting network check"}
              </span>
              {!model.isDemo && (
                <button
                  type="button"
                  onClick={() => void handleRefresh()}
                  disabled={hederaLoading}
                  className="inline-flex items-center gap-1.5 font-manrope font-medium text-[#AFDDFF] hover:underline disabled:opacity-50"
                >
                  <RefreshCw
                    className={`h-3.5 w-3.5 ${hederaLoading ? "animate-spin" : ""}`}
                  />
                  Refresh balances
                </button>
              )}
              <Link
                href="/app/treasury"
                className="font-manrope text-white/75 transition-colors hover:text-[#AFDDFF]"
              >
                Manage treasury →
              </Link>
            </div>
          </div>

          <div className="flex shrink-0 items-center">
            <Link
              href="/app/intelligence/objectives/new"
              className="inline-flex min-h-[40px] items-center gap-2 rounded-[6px] bg-[#AFDDFF] px-4 font-manrope text-xs font-medium text-black transition-colors hover:bg-[#c8e8ff]"
            >
              <Plus className="h-4 w-4" />
              New Objective
            </Link>
          </div>
        </div>

        {server.isGenuine && server.status === "loading" && (
          <CompactLoadingSkeleton rows={2} label="Loading workspace treasury..." />
        )}

        {server.isGenuine &&
          (server.status === "unauthorized" || server.status === "error") && (
            <CompactErrorBanner
              title={
                server.status === "unauthorized"
                  ? "Sign in required"
                  : "Unable to load workspace"
              }
              message={server.error ?? "Server persistence check failed."}
              onRetry={() => void server.reload()}
              actionLabel={
                server.status === "unauthorized" ? "Sign in / Import" : undefined
              }
              actionHref={server.status === "unauthorized" ? "/app/onboarding" : undefined}
            />
          )}

        {refreshError && (
          <CompactErrorBanner
            title="Balance refresh interrupted"
            message={refreshError}
            errorContext="network"
            onRetry={() => void handleRefresh()}
          />
        )}

        {snapshotStale && (
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-[8px] border border-[var(--axiom-warn)]/35 bg-[var(--axiom-warn-dim)] px-4 py-3 text-xs">
            <div className="flex items-center gap-2 text-white/90">
              <Clock className="h-4 w-4 shrink-0 text-[var(--axiom-warn)]" />
              <span>
                Observed balances are older than 5 minutes. Refresh for up-to-date settlement coverage.
              </span>
            </div>
            <button
              type="button"
              onClick={() => void handleRefresh()}
              disabled={hederaLoading}
              className="rounded-[5px] border border-white/20 bg-black/55 px-3 py-1.5 font-manrope text-xs font-medium text-white hover:border-[#AFDDFF]/60 disabled:opacity-50"
            >
              Refresh balances
            </button>
          </div>
        )}

        {hederaUnavailable && server.status === "ready" && (
          <CompactErrorBanner
            title={`Unable to verify live balances on ${hederaNet.name}`}
            message={
              activeHederaInspection?.error ??
              "Mirror Node balance query did not complete."
            }
            errorContext="network"
            onRetry={() => void handleRefresh()}
          />
        )}

        {/* 2. Immediate Treasury Position (4-Column Hairline Ledger Band) */}
        <section aria-label="Treasury position summary">
          <div className="grid grid-cols-1 gap-px overflow-hidden rounded-[8px] border border-white/12 bg-white/10 backdrop-blur-md sm:grid-cols-2 xl:grid-cols-4">
            {/* Total Treasury Value */}
            <div className="bg-[#0B0E11]/90 p-5">
              <div className="flex items-center justify-between gap-2 text-xs font-medium text-[var(--axiom-ink-secondary)]">
                <span>Total Treasury Value</span>
                {model.totalValuationPartial && (
                  <StatusPill tone="neutral">Partial USD</StatusPill>
                )}
              </div>
              <div
                className={`mt-2.5 font-mono-tabular text-2xl font-semibold tracking-tight ${
                  hederaUnavailable ? "text-[var(--axiom-danger)]" : "text-white"
                }`}
              >
                {hederaLoading && (
                  <Loader2 className="mr-2 inline h-4 w-4 animate-spin text-[#AFDDFF]" />
                )}
                {totalValueDisplay}
              </div>
              <p className="mt-1.5 text-xs text-[var(--axiom-ink-secondary)]">
                {hederaUnavailable
                  ? "Balance query failed (never assumed zero)"
                  : model.totalValuationPartial
                    ? "USD-pegged USDC reserves (native gas listed separately)"
                    : "Across connected treasury accounts"}
              </p>
            </div>

            {/* Available Settlement Balance */}
            <div className="bg-[#0B0E11]/90 p-5">
              <div className="flex items-center justify-between gap-2 text-xs font-medium text-[var(--axiom-ink-secondary)]">
                <span>Available Settlement Balance</span>
                <span className="text-[11px] font-medium text-[#AFDDFF]">
                  {hederaNet.shortName}
                </span>
              </div>
              <div
                className={`mt-2.5 font-mono-tabular text-2xl font-semibold tracking-tight ${
                  hederaUnavailable
                    ? "text-[var(--axiom-danger)]"
                    : model.availableSettlementUsdcMicro !== null &&
                        model.availableSettlementUsdcMicro > ZERO
                      ? "text-[#AFDDFF]"
                      : "text-white"
                }`}
              >
                {availableSettlementDisplay}
              </div>
              <p className="mt-1.5 text-xs text-[var(--axiom-ink-secondary)]">
                {model.usdcAssociated === false
                  ? "HTS USDC not associated"
                  : model.availableSettlementNativeLabel
                    ? `Native gas & swap reserve: ${model.availableSettlementNativeLabel}`
                    : "Finalized settlement liquidity on Hedera"}
              </p>
            </div>

            {/* Available Funding Capital */}
            <div className="bg-[#0B0E11]/90 p-5">
              <div className="flex items-center justify-between gap-2 text-xs font-medium text-[var(--axiom-ink-secondary)]">
                <span>Available Funding Capital</span>
                <span className="text-[11px] text-white/60">
                  {unichainAlloc?.configured ? unichainNet.shortName : "External"}
                </span>
              </div>
              <div className="mt-2.5 font-mono-tabular text-2xl font-semibold tracking-tight text-white">
                {fundingCapitalDisplay}
              </div>
              <p className="mt-1.5 text-xs text-[var(--axiom-ink-secondary)]">
                {unichainAlloc?.configured
                  ? `${unichainAlloc.usdcFormatted ?? "0.00 USDC"}${
                      unichainAlloc.nativeFormatted
                        ? ` · ${unichainAlloc.nativeFormatted}`
                        : ""
                    }`
                  : "Optional external sourcing wallet not linked"}
              </p>
            </div>

            {/* Protected Reserves */}
            <div className="bg-[#0B0E11]/90 p-5">
              <div className="flex items-center justify-between gap-2 text-xs font-medium text-[var(--axiom-ink-secondary)]">
                <span>Protected Reserves</span>
                <span
                  className={`text-[11px] font-medium ${
                    model.projectedShortfallMicro !== null &&
                    model.projectedShortfallMicro > ZERO
                      ? "text-[var(--axiom-warn)]"
                      : "text-[var(--axiom-success)]"
                  }`}
                >
                  {model.projectedShortfallMicro !== null &&
                  model.projectedShortfallMicro > ZERO
                    ? `Gap ${shortfallDisplay}`
                    : "Protected"}
                </span>
              </div>
              <div className="mt-2.5 font-mono-tabular text-2xl font-semibold tracking-tight text-white">
                {formatMicroUsd(protectedReservesMicro)}
              </div>
              <p className="mt-1.5 text-xs text-[var(--axiom-ink-secondary)]">
                {model.obligations.length > 0
                  ? `${formatMicroUsd(model.upcomingObligationsMicro)} across ${model.obligations.length} active obligation${model.obligations.length === 1 ? "" : "s"}`
                  : `Minimum policy floor: $${(effectiveWorkspace.policy.minTreasuryReserveUsdc ?? 0).toFixed(2)}`}
              </p>
            </div>
          </div>
        </section>

        {/* 3. Active Objective + Recommended Next Action */}
        <div className="grid grid-cols-1 gap-5 lg:grid-cols-12">
          {/* Active Objective */}
          <section
            aria-label="Active objective"
            className="flex flex-col justify-between rounded-[8px] border border-white/12 bg-[#0B0E11]/78 p-5 backdrop-blur-md lg:col-span-7"
          >
            <div>
              <div className="flex items-center justify-between gap-3 border-b border-white/10 pb-3.5">
                <div>
                  <h2 className="font-display text-base font-semibold text-white">
                    Active Objective
                  </h2>
                  <p className="mt-0.5 text-xs text-[var(--axiom-ink-secondary)]">
                    Current treasury target and settlement progress
                  </p>
                </div>
                <Link
                  href="/app/intelligence/objectives"
                  className="inline-flex items-center gap-1 font-manrope text-xs font-medium text-[#AFDDFF] hover:underline"
                >
                  All Objectives
                  <ArrowRight className="h-3.5 w-3.5" />
                </Link>
              </div>

              {model.objectives.length === 0 ? (
                <div className="mt-4 flex flex-col items-start justify-between gap-3 rounded-[6px] border border-dashed border-white/12 bg-black/30 p-4 sm:flex-row sm:items-center">
                  <div className="space-y-1">
                    <div className="font-display text-sm font-semibold text-white">
                      No active financial objectives
                    </div>
                    <p className="text-xs text-[var(--axiom-ink-secondary)]">
                      Create an objective to let AXIOM plan liquidity and stress-test funding paths.
                    </p>
                  </div>
                  <Link
                    href="/app/intelligence/objectives/new"
                    className="inline-flex shrink-0 items-center gap-1.5 rounded-[5px] border border-[#AFDDFF]/40 bg-[#AFDDFF]/12 px-3 py-1.5 font-manrope text-xs font-medium text-[#AFDDFF] hover:bg-[#AFDDFF]/20"
                  >
                    Create Objective
                    <ArrowRight className="h-3.5 w-3.5" />
                  </Link>
                </div>
              ) : (
                <div className="mt-3 divide-y divide-white/8">
                  {model.objectives.slice(0, 3).map((obj) => (
                    <Link
                      key={obj.id}
                      href={`/app/intelligence?objective=${encodeURIComponent(obj.id)}`}
                      className="flex flex-wrap items-center justify-between gap-3 py-3 transition-colors hover:bg-white/[0.02]"
                    >
                      <div className="min-w-0">
                        <div className="font-display text-sm font-semibold text-white">
                          {obj.name}
                        </div>
                        <div className="mt-1 flex flex-wrap items-center gap-2 text-xs text-[var(--axiom-ink-secondary)]">
                          <span className="font-mono-tabular text-white/85">
                            {formatObjectiveAmount(obj)}
                          </span>
                          <span>·</span>
                          <span>{obj.targetNetwork}</span>
                          <span>·</span>
                          <span>Due {formatObjectiveDeadline(obj.deadlineIso)}</span>
                        </div>
                      </div>
                      <div className="text-right">
                        <StatusPill tone="ice">
                          {OBJECTIVE_STATUS_LABELS[obj.status]}
                        </StatusPill>
                        {obj.progressLabel && (
                          <div className="mt-1 text-[11px] text-[var(--axiom-ink-secondary)]">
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

          {/* Recommended Next Action */}
          <section
            aria-label="Recommended next action"
            className="flex flex-col justify-between rounded-[8px] border border-white/12 bg-[#0B0E11]/78 p-5 backdrop-blur-md lg:col-span-5"
          >
            <div>
              <div className="flex items-center justify-between gap-2 border-b border-white/10 pb-3.5">
                <div className="flex items-center gap-2">
                  <Sparkles className="h-4 w-4 text-[#AFDDFF]" />
                  <h2 className="font-display text-base font-semibold text-white">
                    Recommended Next Action
                  </h2>
                </div>
                <StatusPill tone={recommendedAction.tone}>
                  {recommendedAction.tone === "success"
                    ? "On track"
                    : recommendedAction.tone === "warn"
                      ? "Attention"
                      : recommendedAction.tone === "danger"
                        ? "Action needed"
                        : "Ready"}
                </StatusPill>
              </div>

              <div className="mt-4 rounded-[6px] border border-white/10 bg-black/40 p-4">
                <div className="font-display text-sm font-semibold text-white">
                  {recommendedAction.title}
                </div>
                <p className="mt-1.5 text-xs leading-relaxed text-[var(--axiom-ink-secondary)]">
                  {recommendedAction.detail}
                </p>
                <div className="mt-4">
                  {recommendedAction.href ? (
                    <Link
                      href={recommendedAction.href}
                      className="inline-flex min-h-[36px] items-center gap-1.5 rounded-[5px] border border-[#AFDDFF]/45 bg-[#AFDDFF]/12 px-3.5 font-manrope text-xs font-medium text-[#AFDDFF] transition-colors hover:bg-[#AFDDFF]/20"
                    >
                      {recommendedAction.ctaLabel}
                      <ArrowRight className="h-3.5 w-3.5" />
                    </Link>
                  ) : (
                    <button
                      type="button"
                      onClick={recommendedAction.onAction}
                      className="inline-flex min-h-[36px] items-center gap-1.5 rounded-[5px] border border-[#AFDDFF]/45 bg-[#AFDDFF]/12 px-3.5 font-manrope text-xs font-medium text-[#AFDDFF] transition-colors hover:bg-[#AFDDFF]/20"
                    >
                      {recommendedAction.ctaLabel}
                    </button>
                  )}
                </div>
              </div>

              {model.indicators.length > 0 && (
                <div className="mt-3 space-y-2">
                  {model.indicators.slice(0, 2).map((ind) => (
                    <div
                      key={ind.id}
                      className="flex items-start gap-2.5 rounded-[6px] border border-white/8 bg-black/30 px-3 py-2.5 text-xs"
                    >
                      {ind.severity === "ok" ? (
                        <CheckCircle2 className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[var(--axiom-accent)]" />
                      ) : ind.severity === "warning" || ind.severity === "error" ? (
                        <AlertTriangle
                          className={`mt-0.5 h-3.5 w-3.5 shrink-0 ${
                            ind.severity === "error"
                              ? "text-[var(--axiom-danger)]"
                              : "text-[var(--axiom-warn)]"
                          }`}
                        />
                      ) : (
                        <Info className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[#AFDDFF]" />
                      )}
                      <div className="min-w-0">
                        <div className="font-medium text-white">{ind.title}</div>
                        <div className="mt-0.5 text-[11px] text-[var(--axiom-ink-secondary)]">
                          {ind.detail}
                        </div>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>

            <div className="mt-4 flex items-center justify-between border-t border-white/10 pt-3 text-xs">
              <span className="text-[var(--axiom-ink-secondary)]">
                Non-custodial guardrails active
              </span>
              <Link
                href="/app/intelligence"
                className="inline-flex items-center gap-1 font-manrope font-medium text-[#AFDDFF] hover:underline"
              >
                Open Intelligence
                <ArrowRight className="h-3.5 w-3.5" />
              </Link>
            </div>
          </section>
        </div>

        {/* 4. Portfolio Valuation + Capital Distribution */}
        <div className="grid grid-cols-1 gap-5 xl:grid-cols-12">
          <section
            aria-label="Portfolio valuation history"
            className="rounded-[8px] border border-white/12 bg-[#0B0E11]/78 p-5 backdrop-blur-md xl:col-span-8"
          >
            <div className="mb-4 flex flex-wrap items-center justify-between gap-3 border-b border-white/10 pb-3.5">
              <div>
                <div className="flex items-center gap-2">
                  <h2 className="font-display text-base font-semibold text-white">
                    Treasury Valuation
                  </h2>
                  {model.isDemo && <StatusPill tone="warn">Simulated</StatusPill>}
                </div>
                <p className="mt-0.5 text-xs text-[var(--axiom-ink-secondary)]">
                  Observed balance trajectory across connected settlement and sourcing accounts
                </p>
              </div>

              <div
                role="group"
                aria-label="Portfolio time range"
                className="inline-flex rounded-[5px] border border-white/12 bg-black/45 p-0.5"
              >
                {RANGES.map((item) => (
                  <button
                    key={item}
                    type="button"
                    onClick={() => setRange(item)}
                    aria-pressed={range === item}
                    className={`rounded-[4px] px-2.5 py-1 font-mono-tabular text-xs font-medium transition-colors ${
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

          <section
            aria-label="Capital distribution"
            className="flex flex-col justify-between rounded-[8px] border border-white/12 bg-[#0B0E11]/78 p-5 backdrop-blur-md xl:col-span-4"
          >
            <div>
              <div className="flex items-center justify-between gap-2 border-b border-white/10 pb-3.5">
                <div>
                  <h2 className="font-display text-base font-semibold text-white">
                    Capital Distribution
                  </h2>
                  <p className="mt-0.5 text-xs text-[var(--axiom-ink-secondary)]">
                    {model.allocationsPartial
                      ? "USDC valuation by network"
                      : "By configured network"}
                  </p>
                </div>

                <div className="inline-flex rounded-[5px] border border-white/12 bg-black/45 p-0.5 font-manrope text-[11px]">
                  <button
                    type="button"
                    onClick={() => setDistributionMode("allocation")}
                    aria-pressed={distributionMode === "allocation"}
                    className={`rounded-[4px] px-2.5 py-1 font-medium transition-colors ${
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
                    className={`rounded-[4px] px-2.5 py-1 font-medium transition-colors ${
                      distributionMode === "assets"
                        ? "bg-[#AFDDFF] text-black"
                        : "text-white/65 hover:text-white"
                    }`}
                  >
                    Assets
                  </button>
                </div>
              </div>

              <div className="mt-4 flex h-2.5 w-full overflow-hidden rounded-[4px] bg-white/10">
                {hederaAlloc?.sharePct !== null &&
                  hederaAlloc?.sharePct !== undefined &&
                  hederaAlloc.sharePct > 0 && (
                    <div
                      className="bg-[#AFDDFF]"
                      style={{ width: `${hederaAlloc.sharePct}%` }}
                      title={`Hedera ${hederaAlloc.sharePct}%`}
                    />
                  )}
                {unichainAlloc?.sharePct !== null &&
                  unichainAlloc?.sharePct !== undefined &&
                  unichainAlloc.sharePct > 0 && (
                    <div
                      className="bg-[var(--axiom-accent)]"
                      style={{ width: `${unichainAlloc.sharePct}%` }}
                      title={`Unichain ${unichainAlloc.sharePct}%`}
                    />
                  )}
              </div>

              <div className="mt-4 space-y-2.5">
                {[hederaAlloc, unichainAlloc].map((alloc) => {
                  if (!alloc) return null;
                  const isHedera = alloc.id === "hedera";
                  return (
                    <div
                      key={alloc.id}
                      className="rounded-[6px] border border-white/10 bg-black/40 p-3.5"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <div className="flex min-w-0 items-center gap-2.5">
                          <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-[5px] border border-white/12 bg-black/60 text-white">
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
                            <div className="text-[11px] text-[var(--axiom-ink-secondary)]">
                              {alloc.configured
                                ? isHedera
                                  ? "Settlement account"
                                  : "External funding"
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
                              <div className="text-[11px] text-[#AFDDFF]">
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
                            <div className="space-y-0.5 text-[11px]">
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

            <div className="mt-4 flex items-center justify-between border-t border-white/10 pt-3 text-xs">
              <span className="text-[var(--axiom-ink-secondary)]">
                {unichainAlloc?.configured ? `Sourcing: ${unichainNet.shortName}` : "Hedera-only"}
              </span>
              <Link
                href="/app/treasury"
                className="inline-flex items-center gap-1 font-manrope font-medium text-[#AFDDFF] hover:underline"
              >
                Treasury details
                <ArrowRight className="h-3.5 w-3.5" />
              </Link>
            </div>
          </section>
        </div>

        {/* 5. Upcoming Obligations */}
        <section
          aria-label="Upcoming obligations"
          className="rounded-[8px] border border-white/12 bg-[#0B0E11]/78 p-5 backdrop-blur-md"
        >
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-white/10 pb-3.5">
            <div>
              <h2 className="font-display text-base font-semibold text-white">
                Upcoming Obligations
              </h2>
              <p className="mt-0.5 text-xs text-[var(--axiom-ink-secondary)]">
                Scheduled settlement commitments compared against available Hedera liquidity
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-3 text-xs">
              <span className="text-[var(--axiom-ink-secondary)]">
                Available:{" "}
                <strong className="font-mono-tabular text-white">
                  {availableSettlementDisplay}
                </strong>
              </span>
              <span className="text-white/25">|</span>
              <span className="text-[var(--axiom-ink-secondary)]">
                Gap:{" "}
                <strong
                  className={`font-mono-tabular ${
                    model.projectedShortfallMicro &&
                    model.projectedShortfallMicro > ZERO
                      ? "text-[var(--axiom-warn)]"
                      : "text-[var(--axiom-accent)]"
                  }`}
                >
                  {shortfallDisplay}
                </strong>
              </span>
              <Link
                href="/app/treasury/obligations"
                className="inline-flex items-center gap-1 font-manrope font-medium text-[#AFDDFF] hover:underline"
              >
                Manage obligations
                <ArrowRight className="h-3.5 w-3.5" />
              </Link>
            </div>
          </div>

          {model.obligations.length === 0 ? (
            <div className="mt-4 flex flex-wrap items-center justify-between gap-4 rounded-[6px] border border-dashed border-white/12 bg-black/30 px-4 py-5">
              <div className="flex items-center gap-3">
                <Clock className="h-4 w-4 shrink-0 text-[#AFDDFF]" />
                <div>
                  <div className="font-display text-sm font-semibold text-white">
                    No upcoming obligations scheduled
                  </div>
                  <p className="text-xs text-[var(--axiom-ink-secondary)]">
                    Add payment commitments in Treasury Obligations to track settlement coverage automatically.
                  </p>
                </div>
              </div>
              <Link
                href="/app/treasury/obligations"
                className="inline-flex items-center gap-1.5 rounded-[5px] border border-white/15 bg-black/55 px-3 py-1.5 font-manrope text-xs font-medium text-white hover:border-[#AFDDFF]/60 hover:text-[#AFDDFF]"
              >
                Open Obligations
                <ArrowRight className="h-3.5 w-3.5" />
              </Link>
            </div>
          ) : (
            <div className="mt-3 overflow-x-auto">
              <table className="w-full min-w-[640px] border-collapse text-left text-xs">
                <thead>
                  <tr className="border-b border-white/10 font-manrope text-[11px] font-medium text-[var(--axiom-ink-secondary)]">
                    <th className="py-2.5 pr-4">Obligation</th>
                    <th className="px-3 py-2.5">Asset</th>
                    <th className="px-3 py-2.5">Amount</th>
                    <th className="px-3 py-2.5">Network</th>
                    <th className="px-3 py-2.5">Deadline</th>
                    <th className="py-2.5 pl-3 text-right">Status</th>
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
                        <td className="px-3 py-3 font-mono-tabular text-white/85">
                          {obl.requiredAsset}
                        </td>
                        <td className="px-3 py-3 font-mono-tabular font-semibold text-white">
                          {formatObjectiveAmount({
                            amountMicro: obl.amountMicro,
                            asset: obl.requiredAsset,
                          })}
                        </td>
                        <td className="px-3 py-3 text-[var(--axiom-ink-secondary)]">
                          {obl.settlementNetwork}
                        </td>
                        <td className="px-3 py-3 font-mono-tabular text-white/80">
                          {formatObjectiveDeadline(obl.deadlineIso)}
                        </td>
                        <td className="py-3 pl-3 text-right">
                          <span
                            className={`inline-flex rounded-[4px] border px-2 py-0.5 font-manrope text-[11px] font-medium ${badge.cls}`}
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

        {/* 6. Recent Financial Activity */}
        <section
          aria-label="Recent financial activity"
          className="rounded-[8px] border border-white/12 bg-[#0B0E11]/78 p-5 backdrop-blur-md"
        >
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-white/10 pb-3.5">
            <div className="flex items-center gap-2">
              <History className="h-4 w-4 text-[#AFDDFF]" />
              <h2 className="font-display text-base font-semibold text-white">
                Recent Activity
              </h2>
            </div>
            <Link
              href="/app/activity"
              className="inline-flex items-center gap-1 font-manrope text-xs font-medium text-[#AFDDFF] hover:underline"
            >
              View All Activity
              <ArrowRight className="h-3.5 w-3.5" />
            </Link>
          </div>

          <div className="mt-3 divide-y divide-white/8">
            {model.activity.map((ev) => (
              <div
                key={ev.id}
                className="flex flex-col justify-between gap-2 py-3 sm:flex-row sm:items-center"
              >
                <div className="flex min-w-0 items-start gap-3">
                  <span className="mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-[5px] border border-white/12 bg-black/50 text-[#AFDDFF]">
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
                      {ev.simulated && <StatusPill tone="warn">Simulated</StatusPill>}
                    </div>
                    <p className="truncate text-xs text-[var(--axiom-ink-secondary)]">
                      {ev.description}
                    </p>
                  </div>
                </div>

                <div className="flex shrink-0 items-center gap-3 pl-10 sm:pl-0">
                  <span className="font-mono-tabular text-xs text-[var(--axiom-ink-secondary)]">
                    {new Date(ev.timestampIso).toLocaleDateString("en-US", {
                      month: "short",
                      day: "numeric",
                    })}
                  </span>
                  <StatusPill tone="ice">{ev.statusLabel}</StatusPill>
                </div>
              </div>
            ))}
          </div>
        </section>

        {/* 7. Progressive Disclosure: System & Engine Diagnostics (hidden by default) */}
        {server.isGenuine && server.serverId && (
          <TechnicalDisclosure
            title="Advanced Technical Details"
            subtitle="World model state, background monitoring, orchestration runs, and execution engine diagnostics"
          >
            <MonitoringStatus workspaceId={server.serverId} />
            <WorldModelPanel
              workspaceId={server.serverId}
              objectiveId={nextObjective?.id}
              focus="overview"
              compact
            />
            {nextObjective && (
              <AgentRunPanel
                workspaceId={server.serverId}
                objectiveId={nextObjective.id}
                compact
              />
            )}
            <ExecutionLifecyclePanel
              workspaceId={server.serverId}
              objectiveId={nextObjective?.id}
              focus="overview"
              compact
            />
          </TechnicalDisclosure>
        )}
      </div>
    </PageContainer>
  );
}
