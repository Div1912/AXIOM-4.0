"use client";

import { useCallback, useEffect, useMemo, useState, useSyncExternalStore } from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import {
  AlertTriangle,
  ArrowLeft,
  ArrowRight,
  ArrowUpDown,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Clock,
  Cpu,
  FileSearch,
  HelpCircle,
  Layers,
  Loader2,
  Plus,
  Sparkles,
  XCircle,
} from "lucide-react";
import { PageContainer } from "@/components/app-shell/PageScaffold";
import { ExecutionLifecyclePanel } from "@/components/execution/ExecutionLifecyclePanel";
import { HederaDefiStatus } from "@/components/execution/SwapPanel";
import { WorldModelPanel } from "@/components/execution/WorldModelPanel";
import { AgentRunPanel } from "@/components/intelligence/AgentRunPanel";
import { IntelligenceDecisionPanel } from "@/components/intelligence/IntelligenceDecisionPanel";
import { useWallets } from "@/components/providers/WalletProvider";
import {
  CompactEmptyState,
  CompactErrorBanner,
  CompactLoadingSkeleton,
} from "@/components/ui/StatePanels";
import { StatusPill, TechnicalDisclosure } from "@/components/ui/TechnicalDisclosure";
import { SECTION_TABS } from "@/lib/app-navigation";
import { HEDERA_NETWORKS } from "@/lib/networks";
import {
  getAllObjectivesSnapshot,
  subscribeObjectivesStore,
  type StoredFinancialObjective,
} from "@/lib/objectives";
import {
  buildStrategyLabModel,
  type FeasibilityCheckStatus,
  type StrategyCandidate,
  type StrategyCategory,
  type StrategyFeasibilityBadge,
  type StrategySelectionBadge,
  type StrategyVerificationBadge,
} from "@/lib/strategy-lab";
import {
  formatIntegerTokenUnits,
  formatMicroUsd,
  formatObjectiveAmount,
  formatObjectiveDeadline,
} from "@/lib/treasury-overview";
import {
  getAllStoredProvidersSnapshot,
  getRevokedProviderIdentities,
  subscribeTrustStore,
  type StoredTrustProvider,
} from "@/lib/trust-center";
import { useServerTreasury } from "@/lib/use-server-treasury";
import {
  evaluateWorkspaceObjectiveIntelligence,
  fetchWorkspaceDecisions,
} from "@/lib/workspace-api";
import {
  getActiveWorkspaceSnapshot,
  subscribeWorkspaceStore,
} from "@/lib/workspace-storage";
import type { FinancialDecisionRecord } from "@/types/intelligence";
import type { TreasuryWorkspace } from "@/types/onboarding";

const EMPTY_OBJECTIVES: StoredFinancialObjective[] = [];
const EMPTY_PROVIDERS: StoredTrustProvider[] = [];
const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

type SortField = "default" | "cost" | "time" | "settlement";

const CATEGORY_LABEL: Record<StrategyCategory, string> = {
  hedera_local: "Hedera-local",
  cross_chain: "Cross-chain",
  mixed: "Mixed",
};

const FEASIBILITY_TONE: Record<StrategyFeasibilityBadge, string> = {
  Feasible:
    "border-[var(--axiom-success)]/35 bg-[var(--axiom-success-dim)] text-[var(--axiom-success)]",
  Failed:
    "border-[var(--axiom-danger)]/35 bg-[var(--axiom-danger-dim)] text-[var(--axiom-danger)]",
  Blocked:
    "border-[var(--axiom-danger)]/35 bg-[var(--axiom-danger-dim)] text-[var(--axiom-danger)]",
  Pending:
    "border-[var(--axiom-warn)]/35 bg-[var(--axiom-warn-dim)] text-[var(--axiom-warn)]",
  Unknown: "border-white/15 bg-white/5 text-white/65",
};

const VERIFICATION_TONE: Record<StrategyVerificationBadge, string> = {
  Simulated:
    "border-[var(--axiom-warn)]/35 bg-[var(--axiom-warn-dim)] text-[var(--axiom-warn)]",
  Verified:
    "border-[var(--axiom-success)]/35 bg-[var(--axiom-success-dim)] text-[var(--axiom-success)]",
  Pending: "border-white/15 bg-white/5 text-[#AFDDFF]",
  Unverified: "border-white/15 bg-white/5 text-white/60",
  Rejected:
    "border-[var(--axiom-danger)]/35 bg-[var(--axiom-danger-dim)] text-[var(--axiom-danger)]",
};

const SELECTION_TONE: Record<StrategySelectionBadge, string> = {
  Selected: "border-[#AFDDFF]/45 bg-[#AFDDFF]/12 text-[#AFDDFF]",
  Standby: "border-white/15 bg-white/5 text-white/75",
  Rejected:
    "border-[var(--axiom-danger)]/35 bg-[var(--axiom-danger-dim)] text-[var(--axiom-danger)]",
  "Not evaluated": "border-white/10 bg-black/40 text-white/55",
};

const CHECK_TONE: Record<FeasibilityCheckStatus, string> = {
  Passed:
    "border-[var(--axiom-success)]/35 bg-[var(--axiom-success-dim)] text-[var(--axiom-success)]",
  Failed:
    "border-[var(--axiom-danger)]/35 bg-[var(--axiom-danger-dim)] text-[var(--axiom-danger)]",
  Pending:
    "border-[var(--axiom-warn)]/35 bg-[var(--axiom-warn-dim)] text-[var(--axiom-warn)]",
  Unknown: "border-white/15 bg-white/5 text-white/65",
};

const SLICE_COLOR: Record<"ice" | "accent" | "muted", string> = {
  ice: "bg-[#AFDDFF]",
  accent: "bg-emerald-400/80",
  muted: "bg-white/35",
};

function fmtBaseUsdc(units: string | null | undefined): string {
  if (units === null || units === undefined) return "Unavailable";
  if (!/^-?\d+$/.test(units)) return units;
  const neg = units.startsWith("-");
  const abs = BigInt(neg ? units.slice(1) : units);
  return `${neg ? "-" : ""}${formatIntegerTokenUnits(abs, 6, 2)} USDC`;
}

function explainEvsiOutcome(decision: string): string {
  switch (decision) {
    case "acquire_x402":
      return "Purchased — expected savings exceeded probe cost";
    case "use_free_source":
      return "Skipped paid probe — free on-chain data is sufficient";
    case "skip_negative_net_value":
      return "Skipped — probe cost exceeds expected benefit";
    case "skip_over_budget":
      return "Skipped — exceeds workspace intelligence cap";
    case "skip_past_deadline":
      return "Skipped — too close to deadline";
    case "skip_redundant_overlap":
      return "Skipped — covered by existing evidence";
    case "skip_no_decision_impact":
      return "Skipped — does not alter strategy choice";
    default:
      return "Skipped — insufficient probabilistic data";
  }
}

function CheckStatusIcon({ status }: { status: FeasibilityCheckStatus }) {
  if (status === "Passed") {
    return <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-[var(--axiom-success)]" />;
  }
  if (status === "Failed") {
    return <XCircle className="h-3.5 w-3.5 shrink-0 text-[var(--axiom-danger)]" />;
  }
  if (status === "Pending") {
    return <Clock className="h-3.5 w-3.5 shrink-0 text-[var(--axiom-warn)]" />;
  }
  return <HelpCircle className="h-3.5 w-3.5 shrink-0 text-white/55" />;
}

export function StrategyLabView() {
  const searchParams = useSearchParams();
  const urlObjectiveId = searchParams.get("objective");
  const { wallets } = useWallets();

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
  const storedProviders = useSyncExternalStore<StoredTrustProvider[]>(
    subscribeTrustStore,
    getAllStoredProvidersSnapshot,
    () => EMPTY_PROVIDERS
  );

  const [overrideObjectiveId, setOverrideObjectiveId] = useState<string | null>(null);
  const [overrideStrategyId, setOverrideStrategyId] = useState<string | null>(null);
  const [sortField, setSortField] = useState<SortField>("default");
  const [sortAsc, setSortAsc] = useState(true);
  const [evaluationOpen, setEvaluationOpen] = useState(false);
  const [evsiOpen, setEvsiOpen] = useState(false);
  const [liveDecisionState, setLiveDecisionState] = useState<{
    objectiveId: string;
    decision: FinancialDecisionRecord | null;
  } | null>(null);
  const [evaluating, setEvaluating] = useState(false);
  const [evalError, setEvalError] = useState<string | null>(null);

  const server = useServerTreasury(workspace);

  const refreshLive = useCallback(async () => {
    if (!server.isGenuine) return;
    await server.refreshBalances();
  }, [server]);

  const effectiveWorkspace = server.isGenuine ? (server.workspace ?? workspace) : workspace;
  const activeHedera = server.isGenuine ? server.hederaInspection : null;
  const activeUnichain = server.isGenuine ? server.unichainInspection : null;
  const effectiveObjectives = server.isGenuine ? server.objectives : storedObjectives;
  const liveLoading = server.isGenuine && (server.status === "loading" || server.isRefreshing);
  const isRetryingLive = server.isRefreshing;

  const model = useMemo(() => {
    if (!effectiveWorkspace) return null;
    return buildStrategyLabModel({
      workspace: effectiveWorkspace,
      wallets,
      hederaInspection: activeHedera,
      unichainInspection: activeUnichain,
      selectedObjectiveId: overrideObjectiveId ?? urlObjectiveId,
      storedObjectives: effectiveObjectives,
      trustRevokedIdentities: getRevokedProviderIdentities(
        effectiveWorkspace,
        storedProviders
      ),
    });
  }, [
    activeHedera,
    activeUnichain,
    effectiveObjectives,
    effectiveWorkspace,
    overrideObjectiveId,
    storedProviders,
    urlObjectiveId,
    wallets,
  ]);

  const selectedObjId = model?.selectedObjective?.id ?? null;
  const validLiveObjectiveId =
    server.isGenuine && server.serverId && selectedObjId && UUID_RE.test(selectedObjId)
      ? selectedObjId
      : null;

  const liveDecision =
    validLiveObjectiveId && liveDecisionState?.objectiveId === validLiveObjectiveId
      ? liveDecisionState.decision
      : null;

  useEffect(() => {
    if (!server.isGenuine || !server.serverId || !validLiveObjectiveId) {
      return;
    }
    const targetObjectiveId = validLiveObjectiveId;
    let cancelled = false;
    void fetchWorkspaceDecisions(server.serverId, {
      objectiveId: targetObjectiveId,
      limit: 1,
    }).then((res) => {
      if (cancelled) return;
      if ("data" in res) {
        setLiveDecisionState({
          objectiveId: targetObjectiveId,
          decision: res.data.decisions[0] ?? null,
        });
      }
    });
    return () => {
      cancelled = true;
    };
  }, [server.isGenuine, server.serverId, validLiveObjectiveId]);

  const runLiveEvaluation = useCallback(async () => {
    if (!server.isGenuine || !server.serverId || !validLiveObjectiveId || evaluating) {
      return;
    }
    setEvaluating(true);
    setEvalError(null);
    const res = await evaluateWorkspaceObjectiveIntelligence(server.serverId, {
      objectiveId: validLiveObjectiveId,
      persist: true,
    });
    setEvaluating(false);
    if ("error" in res) {
      setEvalError(res.error.message);
      return;
    }
    setLiveDecisionState({
      objectiveId: validLiveObjectiveId,
      decision: res.data.decision,
    });
  }, [evaluating, server.isGenuine, server.serverId, validLiveObjectiveId]);

  const sortedCandidates = useMemo<StrategyCandidate[]>(() => {
    if (!model) return [];
    const list = [...model.candidates];
    if (sortField === "default") {
      return sortAsc ? list : list.reverse();
    }
    const dir = sortAsc ? 1 : -1;
    return list.sort((a, b) => {
      if (sortField === "cost") {
        return (a.costs.estimatedCostMicro - b.costs.estimatedCostMicro) * dir;
      }
      if (sortField === "time") {
        return (a.estimatedDeliverySec - b.estimatedDeliverySec) * dir;
      }
      const diff = a.expectedSettlementMicro - b.expectedSettlementMicro;
      return (diff > BigInt(0) ? 1 : diff < BigInt(0) ? -1 : 0) * dir;
    });
  }, [model, sortAsc, sortField]);

  const inspectedCandidate = useMemo(() => {
    if (!model || model.candidates.length === 0) return null;
    if (overrideStrategyId) {
      const explicit = model.candidates.find((c) => c.id === overrideStrategyId);
      if (explicit) return explicit;
    }
    return (
      model.candidates.find((c) => c.selectionStatus === "Selected") ??
      sortedCandidates[0] ??
      null
    );
  }, [model, overrideStrategyId, sortedCandidates]);

  if (workspace === undefined) {
    return (
      <PageContainer layout="intelligence">
        <CompactLoadingSkeleton rows={4} label="Loading strategy comparison..." />
      </PageContainer>
    );
  }

  if (!effectiveWorkspace || !model) return null;

  const hederaNet = HEDERA_NETWORKS[effectiveWorkspace.environment];
  const isTestnet = effectiveWorkspace.environment === "testnet";
  const objQuery = model.selectedObjective
    ? `?objective=${encodeURIComponent(model.selectedObjective.id)}`
    : "";

  const handleSort = (field: SortField) => {
    if (sortField === field) {
      setSortAsc((prev) => !prev);
      return;
    }
    setSortField(field);
    setSortAsc(field !== "settlement");
  };

  const eligibleDisplay = liveLoading
    ? "Updating..."
    : model.eligibleHederaMicro !== null
      ? `${formatMicroUsd(model.eligibleHederaMicro)} USDC`
      : "Unavailable";

  const gapDisplay = liveLoading
    ? "Updating..."
    : model.remainingShortfallMicro !== null
      ? model.selectedObjective?.asset === "HBAR"
        ? formatObjectiveAmount({
            amountMicro: model.remainingShortfallMicro,
            asset: "HBAR",
          })
        : `${formatMicroUsd(model.remainingShortfallMicro)} USDC`
      : "Unavailable";

  const liveCandidates = liveDecision?.searchResult.candidates ?? [];

  return (
    <PageContainer layout="intelligence">
      <div className="space-y-5">
        {/* 1. Page Header + Intelligence Section Tabs */}
        <div className="border-b border-white/10 pb-5">
          <div className="flex flex-col justify-between gap-4 lg:flex-row lg:items-end">
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2.5">
                <h1 className="font-graphik text-2xl tracking-tight text-white sm:text-[28px]">
                  Strategy Comparison
                </h1>
                <StatusPill
                  tone={
                    model.isDemo
                      ? "warn"
                      : server.status === "ready"
                        ? "success"
                        : "neutral"
                  }
                >
                  {model.isDemo
                    ? "Simulated Planner"
                    : server.status === "ready"
                      ? "Live Strategy Engine"
                      : "Engine Standby"}
                </StatusPill>
              </div>
              <p className="mt-1 text-sm text-[var(--axiom-ink-secondary)]">
                Compare execution routes, costs, delivery windows, and policy checks before approving capital movement.
              </p>
            </div>

            <div className="flex shrink-0 flex-wrap items-center gap-2">
              <label htmlFor="strategy-objective-select" className="sr-only">
                Select financial objective
              </label>
              <select
                id="strategy-objective-select"
                disabled={model.objectives.length === 0}
                value={model.selectedObjective?.id ?? ""}
                onChange={(e) => {
                  setOverrideObjectiveId(e.target.value || null);
                  setOverrideStrategyId(null);
                  setEvaluationOpen(false);
                  setEvsiOpen(false);
                }}
                className="min-h-[38px] max-w-[240px] rounded-[6px] border border-white/15 bg-black/55 px-3 font-manrope text-xs text-white focus:border-[#AFDDFF] disabled:cursor-not-allowed disabled:opacity-55"
              >
                {model.objectives.length === 0 ? (
                  <option value="">No active objectives</option>
                ) : (
                  model.objectives.map((obj) => (
                    <option key={obj.id} value={obj.id}>
                      {obj.name}
                    </option>
                  ))
                )}
              </select>

              {validLiveObjectiveId && (
                <button
                  type="button"
                  disabled={evaluating}
                  onClick={() => void runLiveEvaluation()}
                  className="inline-flex min-h-[38px] items-center gap-1.5 rounded-[6px] bg-[#AFDDFF] px-3.5 font-manrope text-xs font-medium text-black transition-colors hover:bg-[#c8e8ff] disabled:opacity-50"
                >
                  {evaluating ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <Sparkles className="h-3.5 w-3.5" />
                  )}
                  {evaluating ? "Evaluating..." : "Evaluate Strategies"}
                </button>
              )}

              <Link
                href="/app/intelligence/objectives/new"
                className="inline-flex min-h-[38px] items-center gap-1.5 rounded-[6px] border border-white/15 bg-black/45 px-3 font-manrope text-xs font-medium text-white transition-colors hover:border-[#AFDDFF]/60 hover:text-[#AFDDFF]"
              >
                <Plus className="h-3.5 w-3.5" />
                New Objective
              </Link>
            </div>
          </div>

          <nav
            aria-label="Intelligence sections"
            className="mt-5 -mb-[21px] flex items-center gap-1 overflow-x-auto pb-px"
          >
            {SECTION_TABS.intelligence.map((tab) => {
              const active = tab.href === "/app/intelligence/strategies";
              const href =
                tab.href === "/app/intelligence" ||
                tab.href === "/app/intelligence/digital-twin"
                  ? `${tab.href}${objQuery}`
                  : tab.href;
              return (
                <Link
                  key={tab.href}
                  href={href}
                  aria-current={active ? "page" : undefined}
                  className={`whitespace-nowrap border-b-2 px-3.5 py-2.5 font-manrope text-xs font-medium transition-colors ${
                    active
                      ? "border-[#AFDDFF] text-white"
                      : "border-transparent text-[var(--axiom-ink-secondary)] hover:border-white/20 hover:text-white"
                  }`}
                >
                  {tab.label}
                </Link>
              );
            })}
          </nav>
        </div>

        {server.isGenuine &&
          (server.status === "unauthorized" || server.status === "error") && (
            <CompactErrorBanner
              title={
                server.status === "unauthorized"
                  ? "Workspace authentication required"
                  : "Unable to load workspace"
              }
              message={server.error ?? "Server check failed."}
              onRetry={() => void server.reload()}
              actionLabel={server.status === "unauthorized" ? "Sign in / Import" : undefined}
              actionHref={server.status === "unauthorized" ? "/app/onboarding" : undefined}
            />
          )}

        {evalError && (
          <CompactErrorBanner
            title="Strategy evaluation interrupted"
            message={evalError}
            errorContext="analysis"
            onRetry={() => void runLiveEvaluation()}
          />
        )}

        {!model.isDemo &&
          server.status === "ready" &&
          (activeHedera?.status === "error" ||
            activeUnichain?.status === "error") && (
            <CompactErrorBanner
              title="Live balance query incomplete"
              message="Strategy feasibility could not verify all Mirror/RPC balances."
              technicalDetail={
                [activeHedera?.error, activeUnichain?.error]
                  .filter(Boolean)
                  .join(" · ") || null
              }
              errorContext="network"
              onRetry={isRetryingLive ? undefined : () => void refreshLive()}
            />
          )}

        {/* 2. Selected Objective Context */}
        <section
          aria-label="Selected objective context"
          className="rounded-[8px] border border-white/12 bg-[#0B0E11]/78 px-5 py-4 backdrop-blur-md"
        >
          {model.selectedObjective ? (
            <div className="grid grid-cols-2 gap-4 sm:grid-cols-3 lg:grid-cols-6">
              <div>
                <div className="text-xs text-[var(--axiom-ink-secondary)]">
                  Target Balance
                </div>
                <div className="mt-1 font-mono-tabular text-sm font-semibold text-white">
                  {formatObjectiveAmount(model.selectedObjective)}
                </div>
              </div>
              <div>
                <div className="text-xs text-[var(--axiom-ink-secondary)]">
                  Available Hedera
                </div>
                <div className="mt-1 font-mono-tabular text-sm font-semibold text-white">
                  {eligibleDisplay}
                </div>
              </div>
              <div>
                <div className="text-xs text-[var(--axiom-ink-secondary)]">
                  Funding Gap
                </div>
                <div className="mt-1 font-mono-tabular text-sm font-semibold text-[#AFDDFF]">
                  {gapDisplay}
                </div>
              </div>
              <div>
                <div className="text-xs text-[var(--axiom-ink-secondary)]">
                  Network
                </div>
                <div className="mt-1 text-xs font-medium text-white">
                  {hederaNet.name}
                </div>
              </div>
              <div>
                <div className="text-xs text-[var(--axiom-ink-secondary)]">
                  Deadline
                </div>
                <div className="mt-1 text-xs font-medium text-white">
                  {formatObjectiveDeadline(model.selectedObjective.deadlineIso)}
                </div>
              </div>
              <div>
                <div className="text-xs text-[var(--axiom-ink-secondary)]">
                  Execution Budget
                </div>
                <div className="mt-1 font-mono-tabular text-xs font-medium text-white">
                  {model.executionBudgetLabel}
                </div>
              </div>
            </div>
          ) : (
            <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
              <span className="text-[var(--axiom-ink-secondary)]">
                No financial objective selected for {effectiveWorkspace.name}.
              </span>
              <Link
                href="/app/intelligence/objectives/new"
                className="font-manrope font-medium text-[#AFDDFF] hover:underline"
              >
                Define Objective →
              </Link>
            </div>
          )}
        </section>

        {/* Explicit Testnet Route Notice */}
        {isTestnet && (
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-[8px] border border-white/10 bg-black/35 px-4 py-3 text-xs">
            <div className="flex items-center gap-2.5 text-[var(--axiom-ink-secondary)]">
              <StatusPill tone="neutral">Testnet Route Boundary</StatusPill>
              <span>
                Cross-chain USDT0 LayerZero OFT bridging is available on Mainnet only; Testnet evaluates Hedera-local SaucerSwap routes safely.
              </span>
            </div>
          </div>
        )}

        {/* 3A. Live Server Decision Candidates (when live workspace is active) */}
        {!model.isDemo && (
          <section
            aria-label="Live strategy evaluation"
            className="rounded-[8px] border border-white/12 bg-[#0B0E11]/78 backdrop-blur-md"
          >
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-white/10 px-5 py-3.5">
              <div className="flex items-center gap-2.5">
                <h2 className="font-display text-sm font-semibold text-white">
                  Evaluated Funding Strategies
                </h2>
                {liveDecision && (
                  <StatusPill
                    tone={liveDecision.executionEligible ? "success" : "warn"}
                  >
                    {liveDecision.executionEligible
                      ? "Verified & Eligible"
                      : "Needs Review"}
                  </StatusPill>
                )}
              </div>
              {liveDecision && (
                <span className="text-xs text-[var(--axiom-ink-secondary)]">
                  {liveCandidates.length} feasible option
                  {liveCandidates.length === 1 ? "" : "s"}
                </span>
              )}
            </div>

            {!liveDecision ? (
              <div className="p-5">
                <CompactEmptyState
                  icon={<Cpu className="h-4 w-4 text-[#AFDDFF]" />}
                  message={
                    validLiveObjectiveId
                      ? "No strategy evaluation has been run for this objective yet."
                      : "Create or select an objective to evaluate funding strategies."
                  }
                  actionLabel={validLiveObjectiveId ? "Evaluate Strategies" : "New Objective"}
                  actionHref={validLiveObjectiveId ? undefined : "/app/intelligence/objectives/new"}
                  onAction={validLiveObjectiveId ? () => void runLiveEvaluation() : undefined}
                />
              </div>
            ) : (
              <div className="space-y-4 p-5">
                <p className="text-xs leading-relaxed text-white/85">
                  {liveDecision.selectedTradeoffReason}
                </p>

                {liveCandidates.length > 0 ? (
                  <div className="overflow-x-auto">
                    <table className="w-full min-w-[680px] border-collapse text-left text-xs">
                      <thead>
                        <tr className="border-b border-white/10 font-manrope text-[11px] font-medium text-[var(--axiom-ink-secondary)]">
                          <th className="py-2.5 pr-4">Strategy</th>
                          <th className="px-3 py-2.5">Funding Mode</th>
                          <th className="px-3 py-2.5">Est. Settlement</th>
                          <th className="px-3 py-2.5">Est. Cost</th>
                          <th className="px-3 py-2.5">Delivery</th>
                          <th className="pl-3 py-2.5 text-right">Status</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-white/8">
                        {liveCandidates.map((cand) => {
                          const selected =
                            cand.strategyId === liveDecision.selectedStrategyId;
                          const isCrossChainUnsupported =
                            isTestnet &&
                            (cand.category === "cross_chain" ||
                              cand.category === "mixed");
                          return (
                            <tr key={cand.strategyId} className="hover:bg-white/[0.02]">
                              <td className="py-3 pr-4">
                                <div className="font-medium text-white">
                                  {cand.label}
                                </div>
                                <div className="mt-0.5 text-[11px] text-[var(--axiom-ink-secondary)]">
                                  {cand.tradeoffSummary}
                                </div>
                              </td>
                              <td className="px-3 py-3 text-[var(--axiom-ink-secondary)]">
                                {cand.fundingMode}
                              </td>
                              <td className="px-3 py-3 font-mono-tabular text-white">
                                {fmtBaseUsdc(cand.estimatedSettlement)}
                              </td>
                              <td className="px-3 py-3 font-mono-tabular text-white">
                                {fmtBaseUsdc(cand.estimatedCostUsdc)}
                              </td>
                              <td className="px-3 py-3 font-mono-tabular text-white/85">
                                ~{cand.conservativeDurationSeconds}s
                              </td>
                              <td className="pl-3 py-3 text-right">
                                <div className="inline-flex flex-wrap justify-end gap-1.5">
                                  {selected && (
                                    <StatusPill tone="ice">Selected</StatusPill>
                                  )}
                                  {cand.paretoOptimal && (
                                    <StatusPill tone="success">Optimal</StatusPill>
                                  )}
                                  {isCrossChainUnsupported && (
                                    <StatusPill tone="warn">
                                      Unsupported on Testnet
                                    </StatusPill>
                                  )}
                                </div>
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                ) : (
                  <div className="rounded-[6px] border border-[var(--axiom-warn)]/35 bg-[var(--axiom-warn-dim)] p-4 text-xs text-white/90">
                    <div className="font-medium text-[var(--axiom-warn)]">
                      No feasible strategy found under current constraints
                    </div>
                    <p className="mt-1 text-[var(--axiom-ink-secondary)]">
                      {liveDecision.searchResult.infeasibilityReasons.join(" · ") ||
                        "No qualified routes meet policy and liquidity constraints."}
                    </p>
                    {liveDecision.searchResult.minimumFeasibilityChanges.length > 0 && (
                      <p className="mt-1.5 text-white">
                        Suggested adjustment:{" "}
                        {liveDecision.searchResult.minimumFeasibilityChanges[0]}
                      </p>
                    )}
                  </div>
                )}

                {liveDecision.evidencePortfolio && liveDecision.evidencePortfolio.evaluations.length > 0 && (
                  <div className="rounded-[6px] border border-white/10 bg-black/35 p-4 text-xs">
                    <div className="font-medium text-white">
                      Evidence Value Assessment
                    </div>
                    <div className="mt-2 space-y-1.5">
                      {liveDecision.evidencePortfolio.evaluations.map((ev) => (
                        <div
                          key={`${ev.gapId}-${ev.providerId ?? "free"}`}
                          className="flex flex-wrap items-center justify-between gap-2 text-[var(--axiom-ink-secondary)]"
                        >
                          <span>
                            {ev.providerEns ?? "On-chain source"} — {ev.reason}
                          </span>
                          <StatusPill
                            tone={ev.decision === "acquire_x402" ? "ice" : "neutral"}
                          >
                            {explainEvsiOutcome(ev.decision)}
                          </StatusPill>
                        </div>
                      ))}
                    </div>
                  </div>
                )}
              </div>
            )}
          </section>
        )}

        {/* 3B. Demo Strategy Comparison Table (unchanged deterministic simulation) */}
        {model.isDemo && (
          <section
            aria-label="Strategy comparison"
            className="rounded-[8px] border border-white/12 bg-[#0B0E11]/78 backdrop-blur-md"
          >
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-white/10 px-5 py-3.5">
              <div className="flex flex-wrap items-center gap-2">
                <h2 className="font-display text-sm font-semibold text-white">
                  Strategy Comparison
                </h2>
                <span className="text-xs text-[var(--axiom-ink-secondary)]">
                  {sortedCandidates.length}{" "}
                  {sortedCandidates.length === 1 ? "candidate" : "candidates"}
                </span>
              </div>

              {sortedCandidates.length > 0 && (
                <div className="flex flex-wrap items-center gap-1.5 text-xs">
                  <span className="mr-1 text-[var(--axiom-ink-secondary)]">Sort:</span>
                  {(
                    [
                      ["default", "Recommended"],
                      ["cost", "Cost"],
                      ["time", "Delivery Time"],
                      ["settlement", "Settlement"],
                    ] as const
                  ).map(([field, label]) => {
                    const active = sortField === field;
                    return (
                      <button
                        key={field}
                        type="button"
                        onClick={() => handleSort(field)}
                        className={`inline-flex items-center gap-1 rounded-[4px] border px-2.5 py-1 transition-colors ${
                          active
                            ? "border-[#AFDDFF]/45 bg-[#AFDDFF]/12 text-[#AFDDFF]"
                            : "border-white/12 bg-black/45 text-white/70 hover:text-white"
                        }`}
                      >
                        {label}
                        {active && <ArrowUpDown className="h-3 w-3" />}
                      </button>
                    );
                  })}
                </div>
              )}
            </div>

            {sortedCandidates.length > 0 && (
              <div className="flex items-center gap-2 border-b border-white/10 bg-[var(--axiom-warn-dim)]/35 px-5 py-2 text-xs text-[var(--axiom-warn)]">
                <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
                <span>
                  Simulated comparison dataset illustrating cost vs. slippage and relay reliability trade-offs.
                </span>
              </div>
            )}

            <div className="overflow-x-auto">
              <table className="w-full min-w-[760px] border-collapse text-left text-xs">
                <thead>
                  <tr className="border-b border-white/10 font-manrope text-[11px] font-medium text-[var(--axiom-ink-secondary)]">
                    <th className="px-5 py-2.5">Strategy</th>
                    <th className="px-3 py-2.5">Funding Source</th>
                    <th className="px-3 py-2.5">Expected Settlement</th>
                    <th className="px-3 py-2.5">Est. Cost</th>
                    <th className="px-3 py-2.5">Delivery</th>
                    <th className="px-3 py-2.5">Feasibility</th>
                    <th className="px-3 py-2.5">Verification</th>
                    <th className="px-3 py-2.5">Status</th>
                    <th className="px-5 py-2.5 text-right">Action</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-white/8">
                  {sortedCandidates.map((cand) => {
                    const active = inspectedCandidate?.id === cand.id;
                    return (
                      <tr
                        key={cand.id}
                        onClick={() => setOverrideStrategyId(cand.id)}
                        className={`cursor-pointer transition-colors ${
                          active ? "bg-[#AFDDFF]/8" : "hover:bg-white/[0.03]"
                        }`}
                      >
                        <td className="px-5 py-3">
                          <div className="font-medium text-white">{cand.name}</div>
                          <div className="mt-0.5 text-[11px] text-[var(--axiom-ink-secondary)]">
                            {CATEGORY_LABEL[cand.category]}
                          </div>
                        </td>
                        <td className="px-3 py-3 text-[var(--axiom-ink-secondary)]">
                          {cand.fundingSource}
                        </td>
                        <td className="px-3 py-3 font-mono-tabular text-white">
                          {cand.expectedSettlementLabel}
                        </td>
                        <td className="px-3 py-3 font-mono-tabular text-white">
                          {cand.estimatedCostLabel}
                        </td>
                        <td className="px-3 py-3 font-mono-tabular text-white/85">
                          {cand.estimatedDeliveryLabel}
                        </td>
                        <td className="px-3 py-3">
                          <span
                            className={`inline-block rounded-[4px] border px-2 py-0.5 font-manrope text-[11px] font-medium ${FEASIBILITY_TONE[cand.feasibility]}`}
                          >
                            {cand.feasibility}
                          </span>
                        </td>
                        <td className="px-3 py-3">
                          <span
                            className={`inline-block rounded-[4px] border px-2 py-0.5 font-manrope text-[11px] font-medium ${VERIFICATION_TONE[cand.verification]}`}
                          >
                            {cand.verification}
                          </span>
                        </td>
                        <td className="px-3 py-3">
                          <span
                            className={`inline-block rounded-[4px] border px-2 py-0.5 font-manrope text-[11px] font-medium ${SELECTION_TONE[cand.selectionStatus]}`}
                          >
                            {cand.selectionStatus}
                          </span>
                        </td>
                        <td className="px-5 py-3 text-right">
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              setOverrideStrategyId(cand.id);
                            }}
                            className={`rounded-[4px] border px-2.5 py-1 font-manrope text-[11px] font-medium transition-colors ${
                              active
                                ? "border-[#AFDDFF] bg-[#AFDDFF] text-black"
                                : "border-white/15 bg-black/50 text-white hover:border-[#AFDDFF]/60"
                            }`}
                          >
                            {active ? "Inspecting" : "Inspect"}
                          </button>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </section>
        )}

        {/* 4 & 5. Demo Candidate Breakdown */}
        {inspectedCandidate && (
          <>
            <section
              id="strategy-details"
              aria-label="Selected strategy details"
              className="grid grid-cols-1 gap-4 lg:grid-cols-12"
            >
              <div className="space-y-4 rounded-[8px] border border-white/12 bg-[#0B0E11]/78 p-5 backdrop-blur-md lg:col-span-7">
                <div className="flex flex-wrap items-center justify-between gap-2 border-b border-white/10 pb-3">
                  <div>
                    <h2 className="font-display text-sm font-semibold text-white">
                      {inspectedCandidate.name}
                    </h2>
                    <p className="text-xs text-[var(--axiom-ink-secondary)]">
                      {inspectedCandidate.authorizationLabel}
                    </p>
                  </div>
                  <div className="flex items-center gap-1.5">
                    <span
                      className={`rounded-[4px] border px-2 py-0.5 font-manrope text-[11px] font-medium ${SELECTION_TONE[inspectedCandidate.selectionStatus]}`}
                    >
                      {inspectedCandidate.selectionStatus}
                    </span>
                    <span
                      className={`rounded-[4px] border px-2 py-0.5 font-manrope text-[11px] font-medium ${VERIFICATION_TONE[inspectedCandidate.verification]}`}
                    >
                      {inspectedCandidate.verification}
                    </span>
                  </div>
                </div>

                <div>
                  <div className="mb-1.5 flex items-center justify-between text-xs">
                    <span className="font-medium text-white">
                      Capital Source Allocation
                    </span>
                    <span className="text-[var(--axiom-ink-secondary)]">
                      Target on {hederaNet.name}
                    </span>
                  </div>
                  {inspectedCandidate.allocations.length > 0 ? (
                    <>
                      <div className="flex h-2 w-full overflow-hidden rounded-[3px] bg-white/10">
                        {inspectedCandidate.allocations.map((slice) => (
                          <div
                            key={slice.label}
                            style={{ width: `${slice.sharePct}%` }}
                            className={SLICE_COLOR[slice.tone]}
                            title={`${slice.label}: ${slice.sharePct}%`}
                          />
                        ))}
                      </div>
                      <div className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-xs">
                        {inspectedCandidate.allocations.map((slice) => (
                          <div
                            key={slice.label}
                            className="flex items-center gap-1.5 text-[var(--axiom-ink-secondary)]"
                          >
                            <span
                              className={`h-2 w-2 rounded-[2px] ${SLICE_COLOR[slice.tone]}`}
                            />
                            <span className="text-white">{slice.network}</span>
                            <span>
                              · {slice.asset} ({slice.sharePct}% · {slice.amountLabel})
                            </span>
                          </div>
                        ))}
                      </div>
                    </>
                  ) : (
                    <p className="text-xs text-[var(--axiom-ink-secondary)]">
                      No capital allocation available under current workspace policy.
                    </p>
                  )}
                </div>

                <div>
                  <div className="mb-2 text-xs font-medium text-white">
                    Execution Sequence
                  </div>
                  <ol className="space-y-2">
                    {inspectedCandidate.operations.map((op) => (
                      <li
                        key={op.step}
                        className="rounded-[6px] border border-white/10 bg-black/40 px-3.5 py-2.5 text-xs"
                      >
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <span className="font-medium text-white">
                            {op.step}. {op.label}
                          </span>
                          <div className="flex items-center gap-1.5">
                            <StatusPill tone="neutral">{op.network}</StatusPill>
                            <StatusPill
                              tone={op.routeKind === "verified" ? "success" : "warn"}
                            >
                              {op.routeKind === "verified"
                                ? "Verified route"
                                : "Proposed route"}
                            </StatusPill>
                          </div>
                        </div>
                        <p className="mt-1 text-xs text-[var(--axiom-ink-secondary)]">
                          {op.detail}
                        </p>
                      </li>
                    ))}
                  </ol>
                </div>
              </div>

              <div className="flex flex-col justify-between rounded-[8px] border border-white/12 bg-[#0B0E11]/78 p-5 backdrop-blur-md lg:col-span-5">
                <div>
                  <div className="flex items-center justify-between gap-2 border-b border-white/10 pb-3">
                    <h3 className="font-display text-sm font-semibold text-white">
                      Cost Breakdown
                    </h3>
                    <span className="text-xs text-[var(--axiom-warn)]">
                      {inspectedCandidate.costs.isEstimate
                        ? "Estimated"
                        : "Verified"}
                    </span>
                  </div>

                  <dl className="mt-3 space-y-2.5 text-xs">
                    <div className="flex items-center justify-between gap-2">
                      <dt className="text-[var(--axiom-ink-secondary)]">
                        Gross Capital Required
                      </dt>
                      <dd className="font-mono-tabular text-white">
                        {inspectedCandidate.costs.grossCapitalLabel}
                      </dd>
                    </div>
                    <div className="flex items-center justify-between gap-2">
                      <dt className="text-[var(--axiom-ink-secondary)]">
                        Network Fees
                      </dt>
                      <dd className="font-mono-tabular text-white">
                        {inspectedCandidate.costs.networkFeeLabel}
                      </dd>
                    </div>
                    <div className="flex items-center justify-between gap-2">
                      <dt className="text-[var(--axiom-ink-secondary)]">
                        Swap Fees
                      </dt>
                      <dd className="font-mono-tabular text-white">
                        {inspectedCandidate.costs.swapFeeLabel}
                      </dd>
                    </div>
                    <div className="flex items-center justify-between gap-2">
                      <dt className="text-[var(--axiom-ink-secondary)]">
                        Estimated Slippage / Loss
                      </dt>
                      <dd className="font-mono-tabular text-white">
                        {inspectedCandidate.costs.estimatedLossLabel}
                      </dd>
                    </div>
                    {inspectedCandidate.costs.crossChainFeeLabel !== null && (
                      <div className="flex items-center justify-between gap-2">
                        <dt className="text-[var(--axiom-ink-secondary)]">
                          Cross-Chain Transfer Fees
                        </dt>
                        <dd className="font-mono-tabular text-white">
                          {inspectedCandidate.costs.crossChainFeeLabel}
                        </dd>
                      </div>
                    )}
                    <div className="flex items-center justify-between gap-2 border-t border-white/10 pt-2.5 font-medium">
                      <dt className="text-white">Total Execution Cost</dt>
                      <dd className="font-mono-tabular text-[#AFDDFF]">
                        {inspectedCandidate.costs.totalExecutionCostLabel}
                      </dd>
                    </div>
                  </dl>
                </div>

                <div className="mt-4 rounded-[6px] border border-white/10 bg-black/40 px-3.5 py-2.5 text-xs">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[var(--axiom-ink-secondary)]">
                      Intelligence Cost (Separate)
                    </span>
                    <span className="font-mono-tabular font-medium text-white">
                      {inspectedCandidate.costs.intelligenceCostLabel}
                    </span>
                  </div>
                </div>
              </div>
            </section>

            {/* Feasibility Checks & Collapsible Rationale / EVSI */}
            <section
              id="financial-evaluation"
              aria-label="Financial evaluation"
              className="rounded-[8px] border border-white/12 bg-[#0B0E11]/78 backdrop-blur-md"
            >
              <div className="p-5">
                <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
                  <h2 className="font-display text-sm font-semibold text-white">
                    Feasibility &amp; Policy Checks
                  </h2>
                  <span className="text-xs text-[var(--axiom-ink-secondary)]">
                    Unverified requirements remain Unknown or Pending
                  </span>
                </div>

                <div className="grid grid-cols-1 gap-2 md:grid-cols-2">
                  {inspectedCandidate.checks.map((chk) => (
                    <div
                      key={chk.id}
                      className="flex items-center justify-between gap-2 rounded-[6px] border border-white/10 bg-black/40 px-3.5 py-2.5 text-xs"
                    >
                      <div className="flex min-w-0 items-center gap-2">
                        <CheckStatusIcon status={chk.status} />
                        <div className="min-w-0">
                          <div className="truncate font-medium text-white">
                            {chk.label}
                          </div>
                          <div className="truncate text-[11px] text-[var(--axiom-ink-secondary)]">
                            {chk.detail}
                          </div>
                        </div>
                      </div>
                      <span
                        className={`shrink-0 rounded-[4px] border px-2 py-0.5 font-manrope text-[11px] font-medium ${CHECK_TONE[chk.status]}`}
                      >
                        {chk.status}
                      </span>
                    </div>
                  ))}
                </div>
              </div>

              <div className="border-t border-white/10">
                <button
                  type="button"
                  aria-expanded={evaluationOpen}
                  onClick={() => setEvaluationOpen((v) => !v)}
                  className="flex w-full items-center justify-between gap-3 px-5 py-3 text-left transition-colors hover:bg-white/[0.02]"
                >
                  <div className="min-w-0">
                    <div className="text-xs font-medium text-[#AFDDFF]">
                      Strategy Evaluation Rationale
                    </div>
                    <div className="mt-0.5 truncate text-xs text-white">
                      {inspectedCandidate.evaluation.whySelectedOrStatus}
                    </div>
                  </div>
                  <span className="inline-flex shrink-0 items-center gap-1 font-manrope text-xs font-medium text-[#AFDDFF]">
                    {evaluationOpen ? "Hide Details" : "Expand Rationale"}
                    {evaluationOpen ? (
                      <ChevronUp className="h-3.5 w-3.5" />
                    ) : (
                      <ChevronDown className="h-3.5 w-3.5" />
                    )}
                  </span>
                </button>

                {evaluationOpen && (
                  <div className="grid grid-cols-1 gap-4 border-t border-white/10 bg-black/35 p-5 text-xs md:grid-cols-2">
                    <div>
                      <div className="font-medium text-[var(--axiom-ink-secondary)]">
                        Why Selected / Status
                      </div>
                      <p className="mt-1 text-white">
                        {inspectedCandidate.evaluation.whySelectedOrStatus}
                      </p>
                    </div>
                    <div>
                      <div className="font-medium text-[var(--axiom-ink-secondary)]">
                        Why Alternatives Rejected
                      </div>
                      <p className="mt-1 text-white">
                        {inspectedCandidate.evaluation.whyAlternativesRejected}
                      </p>
                    </div>
                    <div>
                      <div className="font-medium text-[var(--axiom-ink-secondary)]">
                        Deadline Feasibility
                      </div>
                      <p className="mt-1 text-white/90">
                        {inspectedCandidate.evaluation.deadlineFeasibility}
                      </p>
                    </div>
                    <div>
                      <div className="font-medium text-[var(--axiom-ink-secondary)]">
                        Policy Compliance
                      </div>
                      <p className="mt-1 text-white/90">
                        {inspectedCandidate.evaluation.policyCompliance}
                      </p>
                    </div>
                    <div>
                      <div className="font-medium text-[var(--axiom-ink-secondary)]">
                        Key Assumptions
                      </div>
                      <ul className="mt-1 list-disc space-y-0.5 pl-4 text-white/85">
                        {inspectedCandidate.evaluation.assumptions.map((item) => (
                          <li key={item}>{item}</li>
                        ))}
                      </ul>
                    </div>
                    <div>
                      <div className="font-medium text-[var(--axiom-ink-secondary)]">
                        Missing Evidence
                      </div>
                      <ul className="mt-1 list-disc space-y-0.5 pl-4 text-white/85">
                        {inspectedCandidate.evaluation.missingEvidence.map((item) => (
                          <li key={item}>{item}</li>
                        ))}
                      </ul>
                    </div>
                  </div>
                )}
              </div>

              {inspectedCandidate.evsi && (
                <div className="border-t border-white/10">
                  <button
                    type="button"
                    aria-expanded={evsiOpen}
                    onClick={() => setEvsiOpen((v) => !v)}
                    className="flex w-full items-center justify-between gap-2 px-5 py-3 text-left text-xs transition-colors hover:bg-white/[0.02]"
                  >
                    <div className="flex items-center gap-2">
                      <span className="font-medium text-white">
                        Intelligence Value &amp; Information Requirements
                      </span>
                      <StatusPill tone="warn">
                        {inspectedCandidate.evsi.decisionLabel}
                      </StatusPill>
                    </div>
                    <span className="inline-flex items-center gap-1 font-manrope text-xs font-medium text-[#AFDDFF]">
                      {evsiOpen ? "Hide" : "Show Details"}
                      {evsiOpen ? (
                        <ChevronUp className="h-3.5 w-3.5" />
                      ) : (
                        <ChevronDown className="h-3.5 w-3.5" />
                      )}
                    </span>
                  </button>

                  {evsiOpen && (
                    <div className="grid grid-cols-1 gap-3 border-t border-white/10 bg-black/35 p-5 text-xs sm:grid-cols-2 lg:grid-cols-3">
                      <div>
                        <div className="text-[var(--axiom-ink-secondary)]">
                          Information Gap
                        </div>
                        <div className="mt-0.5 text-white">
                          {inspectedCandidate.evsi.informationGap}
                        </div>
                      </div>
                      <div>
                        <div className="text-[var(--axiom-ink-secondary)]">
                          Proposed Source
                        </div>
                        <div className="mt-0.5 text-white">
                          {inspectedCandidate.evsi.proposedSource}
                        </div>
                      </div>
                      <div>
                        <div className="text-[var(--axiom-ink-secondary)]">
                          Acquisition Cost
                        </div>
                        <div className="mt-0.5 font-mono-tabular text-white">
                          {inspectedCandidate.evsi.acquisitionCostLabel}
                        </div>
                      </div>
                      <div>
                        <div className="text-[var(--axiom-ink-secondary)]">
                          Estimated EVSI Value
                        </div>
                        <div className="mt-0.5 font-mono-tabular text-[var(--axiom-success)]">
                          {inspectedCandidate.evsi.estimatedValueLabel}
                        </div>
                      </div>
                      <div>
                        <div className="text-[var(--axiom-ink-secondary)]">
                          Remaining Budget
                        </div>
                        <div className="mt-0.5 font-mono-tabular text-white">
                          {inspectedCandidate.evsi.remainingBudgetLabel}
                        </div>
                      </div>
                      <div>
                        <div className="text-[var(--axiom-ink-secondary)]">
                          Decision
                        </div>
                        <div className="mt-0.5 text-[var(--axiom-warn)]">
                          {inspectedCandidate.evsi.decisionLabel}
                        </div>
                      </div>
                    </div>
                  )}
                </div>
              )}
            </section>
          </>
        )}

        {/* 6. Contextual Navigation */}
        <section
          aria-label="Contextual actions"
          className="flex flex-wrap items-center justify-between gap-2.5 rounded-[8px] border border-white/12 bg-[#0B0E11]/78 px-5 py-3.5 backdrop-blur-md"
        >
          <span className="text-xs text-[var(--axiom-ink-secondary)]">
            {inspectedCandidate
              ? `Inspecting: ${inspectedCandidate.name}`
              : model.selectedObjective
                ? `Objective: ${model.selectedObjective.name}`
                : "Select an objective to compare strategies."}
          </span>

          <div className="flex flex-wrap items-center gap-2">
            {inspectedCandidate && (
              <button
                type="button"
                onClick={() => {
                  setEvaluationOpen(true);
                  document
                    .getElementById("financial-evaluation")
                    ?.scrollIntoView({ behavior: "smooth", block: "nearest" });
                }}
                className="inline-flex min-h-[34px] items-center gap-1.5 rounded-[5px] border border-white/15 bg-black/50 px-3 font-manrope text-xs font-medium text-white transition-colors hover:border-[#AFDDFF]/60 hover:text-[#AFDDFF]"
              >
                <Layers className="h-3.5 w-3.5" />
                Inspect Rationale
              </button>
            )}
            <Link
              href="/app/intelligence/evidence"
              className="inline-flex min-h-[34px] items-center gap-1.5 rounded-[5px] border border-white/15 bg-black/50 px-3 font-manrope text-xs font-medium text-white transition-colors hover:border-[#AFDDFF]/60 hover:text-[#AFDDFF]"
            >
              <FileSearch className="h-3.5 w-3.5" />
              Evidence Review
            </Link>
            <Link
              href={
                inspectedCandidate
                  ? `/app/intelligence/digital-twin?objective=${encodeURIComponent(
                      inspectedCandidate.objectiveId
                    )}&strategy=${encodeURIComponent(inspectedCandidate.id)}`
                  : `/app/intelligence/digital-twin${objQuery}`
              }
              className="inline-flex min-h-[34px] items-center gap-1.5 rounded-[5px] border border-white/15 bg-black/50 px-3 font-manrope text-xs font-medium text-white transition-colors hover:border-[#AFDDFF]/60 hover:text-[#AFDDFF]"
            >
              Risk &amp; Stress Testing
              <ArrowRight className="h-3.5 w-3.5" />
            </Link>
            <Link
              href={`/app/intelligence${objQuery}`}
              className="inline-flex min-h-[34px] items-center gap-1.5 rounded-[5px] bg-[#AFDDFF] px-3 font-manrope text-xs font-medium text-black transition-colors hover:bg-[#c8e8ff]"
            >
              <ArrowLeft className="h-3.5 w-3.5" />
              Back to Intelligence
            </Link>
          </div>
        </section>

        {/* 7. Progressive Disclosure: Advanced Technical Details */}
        {server.isGenuine && server.serverId && (
          <TechnicalDisclosure
            title="Advanced Technical Details"
            subtitle="Search stats, SaucerSwap pool reserves, World Model state, and execution graph"
          >
            {model.selectedObjective && (
              <AgentRunPanel
                workspaceId={server.serverId}
                objectiveId={model.selectedObjective.id}
                compact
              />
            )}
            <HederaDefiStatus workspaceId={server.serverId} />
            <WorldModelPanel
              workspaceId={server.serverId}
              objectiveId={model.selectedObjective?.id}
              focus="strategies"
              compact
            />
            <IntelligenceDecisionPanel
              workspaceId={server.serverId}
              objectiveId={model.selectedObjective?.id}
              focus="strategies"
              compact
            />
            <ExecutionLifecyclePanel
              workspaceId={server.serverId}
              objectiveId={model.selectedObjective?.id}
              focus="strategies"
              compact
            />
          </TechnicalDisclosure>
        )}
      </div>
    </PageContainer>
  );
}
