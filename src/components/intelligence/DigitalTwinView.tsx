"use client";

import {
  useCallback,
  useEffect,
  useMemo,
  useState,
  useSyncExternalStore,
} from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import {
  AlertTriangle,
  ArrowLeft,
  ChevronDown,
  ChevronUp,
  Cpu,
  FileSearch,
  Layers,
  Loader2,
  Play,
  RotateCcw,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
} from "lucide-react";
import { PageContainer } from "@/components/app-shell/PageScaffold";
import { WorldModelPanel } from "@/components/execution/WorldModelPanel";
import { IntelligenceDecisionPanel } from "@/components/intelligence/IntelligenceDecisionPanel";
import { useWallets } from "@/components/providers/WalletProvider";
import {
  CompactEmptyState,
  CompactErrorBanner,
  CompactLoadingSkeleton,
} from "@/components/ui/StatePanels";
import { StatusPill, TechnicalDisclosure } from "@/components/ui/TechnicalDisclosure";
import { SECTION_TABS } from "@/lib/app-navigation";
import {
  buildDigitalTwinModel,
  getScenarioPresetConditions,
  SCENARIO_PRESETS,
  type StressConditions,
  type StressScenarioPreset,
  type TwinConditionStatus,
} from "@/lib/digital-twin";
import { HEDERA_NETWORKS } from "@/lib/networks";
import {
  getAllObjectivesSnapshot,
  subscribeObjectivesStore,
  type StoredFinancialObjective,
} from "@/lib/objectives";
import {
  formatIntegerTokenUnits,
  formatMicroUsd,
  formatObjectiveAmount,
  formatObjectiveDeadline,
} from "@/lib/treasury-overview";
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
const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

const STATUS_BADGE: Record<TwinConditionStatus, string> = {
  Passed:
    "border-[var(--axiom-success)]/35 bg-[var(--axiom-success-dim)] text-[var(--axiom-success)]",
  Failed:
    "border-[var(--axiom-danger)]/35 bg-[var(--axiom-danger-dim)] text-[var(--axiom-danger)]",
  Pending:
    "border-[var(--axiom-warn)]/35 bg-[var(--axiom-warn-dim)] text-[var(--axiom-warn)]",
  Unknown: "border-white/15 bg-white/5 text-white/65",
};

const BASELINE_CONDITIONS: StressConditions =
  getScenarioPresetConditions("baseline");

function fmtBaseUsdc(units: string | null | undefined): string {
  if (units === null || units === undefined) return "Unavailable";
  if (!/^-?\d+$/.test(units)) return units;
  const neg = units.startsWith("-");
  const abs = BigInt(neg ? units.slice(1) : units);
  return `${neg ? "-" : ""}${formatIntegerTokenUnits(abs, 6, 2)} USDC`;
}

export function DigitalTwinView() {
  const searchParams = useSearchParams();
  const urlObjectiveId = searchParams.get("objective");
  const urlStrategyId = searchParams.get("strategy");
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

  const [overrideObjectiveId, setOverrideObjectiveId] = useState<string | null>(null);
  const [overrideStrategyId, setOverrideStrategyId] = useState<string | null>(null);
  const [conditions, setConditions] =
    useState<StressConditions>(BASELINE_CONDITIONS);
  const [simSeq, setSimSeq] = useState(1);
  const [lastSimAtIso, setLastSimAtIso] = useState<string | null>(null);
  const [referenceNowMs, setReferenceNowMs] = useState<number | undefined>(undefined);
  const [failureOpen, setFailureOpen] = useState(false);
  const [detailsOpen, setDetailsOpen] = useState(false);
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

  useEffect(() => {
    let cancelled = false;
    Promise.resolve(Date.now()).then((now) => {
      if (!cancelled) setReferenceNowMs(now);
    });
    return () => {
      cancelled = true;
    };
  }, []);

  const effectiveWorkspace = server.isGenuine ? (server.workspace ?? workspace) : workspace;
  const activeHedera = server.isGenuine ? server.hederaInspection : null;
  const activeUnichain = server.isGenuine ? server.unichainInspection : null;
  const effectiveObjectives = server.isGenuine ? server.objectives : storedObjectives;
  const liveLoading = server.isGenuine && (server.status === "loading" || server.isRefreshing);
  const isRetryingLive = server.isRefreshing;

  const model = useMemo(() => {
    if (!effectiveWorkspace) return null;
    return buildDigitalTwinModel({
      workspace: effectiveWorkspace,
      wallets,
      hederaInspection: activeHedera,
      unichainInspection: activeUnichain,
      selectedObjectiveId: overrideObjectiveId ?? urlObjectiveId,
      selectedStrategyId: overrideStrategyId ?? urlStrategyId,
      storedObjectives: effectiveObjectives,
      conditions,
      referenceNowMs,
    });
  }, [
    activeHedera,
    activeUnichain,
    conditions,
    effectiveObjectives,
    effectiveWorkspace,
    overrideObjectiveId,
    overrideStrategyId,
    referenceNowMs,
    urlObjectiveId,
    urlStrategyId,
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

  const runLiveStressAnalysis = useCallback(async () => {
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

  if (workspace === undefined) {
    return (
      <PageContainer layout="intelligence">
        <CompactLoadingSkeleton rows={4} label="Loading risk and stress testing..." />
      </PageContainer>
    );
  }

  if (!effectiveWorkspace || !model) return null;

  const hederaNet = HEDERA_NETWORKS[effectiveWorkspace.environment];
  const objQuery = model.selectedObjective
    ? `?objective=${encodeURIComponent(model.selectedObjective.id)}`
    : "";

  const runSimulation = () => {
    setSimSeq((n) => n + 1);
    const now = Date.now();
    setReferenceNowMs(now);
    setLastSimAtIso(new Date(now).toISOString());
    document
      .getElementById("simulation-results")
      ?.scrollIntoView({ behavior: "smooth", block: "nearest" });
  };

  const resetParameters = () => {
    setConditions(BASELINE_CONDITIONS);
    setSimSeq((n) => n + 1);
    const now = Date.now();
    setReferenceNowMs(now);
    setLastSimAtIso(new Date(now).toISOString());
  };

  const applyPreset = (preset: StressScenarioPreset) => {
    if (preset === "custom") {
      setConditions((prev) => ({ ...prev, preset: "custom" }));
      return;
    }
    setConditions(getScenarioPresetConditions(preset));
  };

  const patchCustom = (patch: Partial<Omit<StressConditions, "preset">>) => {
    setConditions((prev) => ({ ...prev, ...patch, preset: "custom" }));
  };

  const eligibleDisplay = liveLoading
    ? "Updating..."
    : model.eligibleHederaMicro !== null
      ? `${formatMicroUsd(model.eligibleHederaMicro).slice(1)} USDC`
      : "Unavailable";

  const gapDisplay = liveLoading
    ? "Updating..."
    : model.remainingGapMicro !== null
      ? model.selectedObjective?.asset === "HBAR"
        ? formatObjectiveAmount({
            amountMicro: model.remainingGapMicro,
            asset: "HBAR",
          })
        : `${formatMicroUsd(model.remainingGapMicro).slice(1)} USDC`
      : "Unavailable";

  const evalSel = model.selectedEvaluation;
  const ctrl = model.applicableControls;
  const liveSims = liveDecision?.simulations ?? [];

  return (
    <PageContainer layout="intelligence">
      <div className="space-y-5">
        {/* 1. Page Header + Objective / Strategy Selectors */}
        <div className="border-b border-white/10 pb-5">
          <div className="flex flex-col justify-between gap-4 lg:flex-row lg:items-end">
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2.5">
                <h1 className="font-graphik text-2xl tracking-tight text-white sm:text-[28px]">
                  Risk &amp; Stress Testing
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
                    ? "Simulation Model"
                    : server.status === "ready"
                      ? "Live Risk Engine"
                      : "Engine Standby"}
                </StatusPill>
              </div>
              <p className="mt-1 text-sm text-[var(--axiom-ink-secondary)]">
                Test how liquidity contraction, slippage shocks, and relay delays affect settlement before execution.
              </p>
            </div>

            <div className="flex shrink-0 flex-wrap items-center gap-2">
              <label htmlFor="twin-objective-select" className="sr-only">
                Select financial objective
              </label>
              <select
                id="twin-objective-select"
                disabled={model.objectives.length === 0}
                value={model.selectedObjective?.id ?? ""}
                onChange={(e) => {
                  setOverrideObjectiveId(e.target.value || null);
                  setOverrideStrategyId(null);
                }}
                className="min-h-[38px] max-w-[220px] rounded-[6px] border border-white/15 bg-black/55 px-3 font-manrope text-xs text-white focus:border-[#AFDDFF] disabled:cursor-not-allowed disabled:opacity-55"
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

              {model.isDemo && (
                <>
                  <label htmlFor="twin-strategy-select" className="sr-only">
                    Select strategy candidate
                  </label>
                  <select
                    id="twin-strategy-select"
                    disabled={model.candidates.length === 0}
                    value={model.selectedCandidate?.id ?? ""}
                    onChange={(e) => setOverrideStrategyId(e.target.value || null)}
                    className="min-h-[38px] max-w-[220px] rounded-[6px] border border-white/15 bg-black/55 px-3 font-manrope text-xs text-white focus:border-[#AFDDFF] disabled:cursor-not-allowed disabled:opacity-55"
                  >
                    {model.candidates.length === 0 ? (
                      <option value="">No strategies available</option>
                    ) : (
                      model.candidates.map((c) => (
                        <option key={c.id} value={c.id}>
                          {c.name}
                        </option>
                      ))
                    )}
                  </select>

                  <button
                    type="button"
                    disabled={!model.engineAvailable || !evalSel}
                    onClick={runSimulation}
                    className="inline-flex min-h-[38px] items-center gap-1.5 rounded-[6px] bg-[#AFDDFF] px-3.5 font-manrope text-xs font-medium text-black transition-colors hover:bg-[#c8e8ff] disabled:cursor-not-allowed disabled:opacity-45"
                  >
                    <Play className="h-3.5 w-3.5" />
                    Run Stress Test
                  </button>
                </>
              )}

              {validLiveObjectiveId && (
                <button
                  type="button"
                  disabled={evaluating}
                  onClick={() => void runLiveStressAnalysis()}
                  className="inline-flex min-h-[38px] items-center gap-1.5 rounded-[6px] bg-[#AFDDFF] px-3.5 font-manrope text-xs font-medium text-black transition-colors hover:bg-[#c8e8ff] disabled:opacity-50"
                >
                  {evaluating ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <Sparkles className="h-3.5 w-3.5" />
                  )}
                  {evaluating ? "Running Stress Tests..." : "Run Stress Analysis"}
                </button>
              )}
            </div>
          </div>

          <nav
            aria-label="Intelligence sections"
            className="mt-5 -mb-[21px] flex items-center gap-1 overflow-x-auto pb-px"
          >
            {SECTION_TABS.intelligence.map((tab) => {
              const active = tab.href === "/app/intelligence/digital-twin";
              const href =
                tab.href === "/app/intelligence" ||
                tab.href === "/app/intelligence/strategies"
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
            title="Stress analysis interrupted"
            message={evalError}
            errorContext="analysis"
            onRetry={() => void runLiveStressAnalysis()}
          />
        )}

        {!model.isDemo &&
          server.status === "ready" &&
          (activeHedera?.status === "error" ||
            activeUnichain?.status === "error") && (
            <CompactErrorBanner
              title="Live baseline query incomplete"
              message="Risk baseline could not verify all Mirror/RPC liquidity inputs."
              technicalDetail={
                [activeHedera?.error, activeUnichain?.error]
                  .filter(Boolean)
                  .join(" · ") || null
              }
              errorContext="network"
              onRetry={isRetryingLive ? undefined : () => void refreshLive()}
            />
          )}

        {/* 2. Baseline Scenario */}
        <section
          aria-label="Baseline financial scenario"
          className="rounded-[8px] border border-white/12 bg-[#0B0E11]/78 px-5 py-4 backdrop-blur-md"
        >
          {model.selectedObjective ? (
            <div className="grid grid-cols-2 gap-4 sm:grid-cols-3 lg:grid-cols-6">
              <div>
                <div className="text-xs text-[var(--axiom-ink-secondary)]">
                  Target Settlement
                </div>
                <div className="mt-1 font-mono-tabular text-sm font-semibold text-white">
                  {formatObjectiveAmount(model.selectedObjective)}
                </div>
              </div>
              <div>
                <div className="text-xs text-[var(--axiom-ink-secondary)]">
                  Eligible Liquidity
                </div>
                <div className="mt-1 font-mono-tabular text-sm font-semibold text-white">
                  {eligibleDisplay}
                </div>
              </div>
              <div>
                <div className="text-xs text-[var(--axiom-ink-secondary)]">
                  Remaining Gap
                </div>
                <div className="mt-1 font-mono-tabular text-sm font-semibold text-[#AFDDFF]">
                  {gapDisplay}
                </div>
              </div>
              <div>
                <div className="text-xs text-[var(--axiom-ink-secondary)]">
                  Selected Strategy
                </div>
                <div className="mt-1 truncate text-xs font-medium text-white">
                  {liveDecision
                    ? liveDecision.searchResult.candidates.find(
                        (c) => c.strategyId === liveDecision.selectedStrategyId
                      )?.label ?? "Evaluated"
                    : model.selectedCandidate?.name ?? "None evaluated"}
                </div>
              </div>
              <div>
                <div className="text-xs text-[var(--axiom-ink-secondary)]">
                  Estimation Mode
                </div>
                <div className="mt-1 text-xs font-medium text-white">
                  {liveSims[0]?.empiricalMode === "empirical"
                    ? "Empirical History"
                    : "Conservative Fallback"}
                </div>
              </div>
              <div>
                <div className="text-xs text-[var(--axiom-ink-secondary)]">
                  Deadline ({hederaNet.shortName})
                </div>
                <div className="mt-1 text-xs font-medium text-white">
                  {formatObjectiveDeadline(model.selectedObjective.deadlineIso)}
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
                Create Objective →
              </Link>
            </div>
          )}
        </section>

        {/* 3A. Live Server Stress Test Results */}
        {!model.isDemo && (
          <section
            aria-label="Live risk and stress test results"
            className="space-y-4 rounded-[8px] border border-white/12 bg-[#0B0E11]/78 p-5 backdrop-blur-md"
          >
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-white/10 pb-3">
              <div>
                <h2 className="font-display text-sm font-semibold text-white">
                  7-Scenario Adversarial Stress Matrix
                </h2>
                <p className="mt-0.5 text-xs text-[var(--axiom-ink-secondary)]">
                  Plain-English stress thresholds and failure boundaries computed against live liquidity and policy caps.
                </p>
              </div>
              {liveSims.length > 0 && (
                <StatusPill
                  tone={
                    liveSims.every((s) => s.robustFeasible) ? "success" : "warn"
                  }
                >
                  {liveSims.every((s) => s.robustFeasible)
                    ? "All strategies robust"
                    : "Sensitivity warnings present"}
                </StatusPill>
              )}
            </div>

            {liveSims.length === 0 ? (
              <CompactEmptyState
                icon={<Cpu className="h-4 w-4 text-[#AFDDFF]" />}
                message={
                  validLiveObjectiveId
                    ? "No stress tests have been run for this objective yet."
                    : "Select or create an objective to run adversarial stress tests."
                }
                actionLabel={validLiveObjectiveId ? "Run Stress Analysis" : "Create Objective"}
                actionHref={validLiveObjectiveId ? undefined : "/app/intelligence/objectives/new"}
                onAction={validLiveObjectiveId ? () => void runLiveStressAnalysis() : undefined}
              />
            ) : (
              <div className="space-y-4">
                {liveSims.map((sim) => {
                  const candLabel =
                    liveDecision?.searchResult.candidates.find(
                      (c) => c.strategyId === sim.strategyId
                    )?.label ?? sim.strategyId;
                  const failed = sim.scenarios.filter((s) => !s.feasibleUnderScenario);
                  return (
                    <div
                      key={sim.strategyId}
                      className="space-y-3 rounded-[6px] border border-white/10 bg-black/40 p-4 text-xs"
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="font-display text-sm font-semibold text-white">
                          {candLabel}
                        </div>
                        <div className="flex flex-wrap items-center gap-2">
                          <StatusPill tone={sim.robustFeasible ? "success" : "warn"}>
                            {sim.robustFeasible
                              ? "Passed 7/7 scenarios"
                              : `${failed.length}/7 stress breaks`}
                          </StatusPill>
                          <span className="font-mono-tabular text-xs text-white/80">
                            Worst-case shortfall: {fmtBaseUsdc(sim.worstCaseShortfallUsdc)}
                          </span>
                        </div>
                      </div>

                      {sim.reverseStressBoundaries.length > 0 && (
                        <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                          {sim.reverseStressBoundaries.map((b, idx) => (
                            <div
                              key={`${b.dimension}-${idx}`}
                              className="rounded-[5px] border border-white/8 bg-black/45 px-3 py-2"
                            >
                              <div className="font-medium text-[#AFDDFF]">
                                {b.dimension.replace(/_/g, " ")}
                              </div>
                              <div className="mt-0.5 text-white/85">
                                {b.smallestAdversePerturbation}
                              </div>
                              <div className="mt-0.5 font-mono-tabular text-[11px] text-[var(--axiom-ink-secondary)]">
                                Threshold: {b.thresholdValue}
                              </div>
                            </div>
                          ))}
                        </div>
                      )}

                      {sim.failureBoundaries.length > 0 && (
                        <p className="text-[var(--axiom-ink-secondary)]">
                          Risk notes: {sim.failureBoundaries.join(" · ")}
                        </p>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </section>
        )}

        {/* 3B & 4. Interactive Stress-Test Controls + Results (Demo Simulation Mode) */}
        {model.isDemo && (
          <>
            <div className="grid grid-cols-1 gap-4 lg:grid-cols-12">
              <section
                aria-label="Stress-test controls"
                className="space-y-3 rounded-[8px] border border-white/12 bg-[#0B0E11]/78 p-5 backdrop-blur-md lg:col-span-5"
              >
                <div className="flex items-center justify-between gap-2 border-b border-white/10 pb-3">
                  <h2 className="font-display text-sm font-semibold text-white">
                    Stress-Test Controls
                  </h2>
                  <button
                    type="button"
                    disabled={!model.engineAvailable}
                    onClick={resetParameters}
                    className="inline-flex items-center gap-1 rounded-[4px] border border-white/15 bg-black/50 px-2.5 py-1 font-manrope text-xs text-white/80 hover:border-[#AFDDFF]/50 hover:text-[#AFDDFF] disabled:opacity-45"
                  >
                    <RotateCcw className="h-3 w-3" />
                    Reset
                  </button>
                </div>

                <div>
                  <div className="mb-1.5 flex items-center justify-between text-xs">
                    <span className="font-medium text-white">Scenario Presets</span>
                    <span className="text-[11px] text-[var(--axiom-ink-secondary)]">
                      Simulation presets
                    </span>
                  </div>
                  <div className="flex flex-wrap gap-1.5">
                    {SCENARIO_PRESETS.map((preset) => {
                      const active = conditions.preset === preset.id;
                      return (
                        <button
                          key={preset.id}
                          type="button"
                          disabled={!model.engineAvailable}
                          onClick={() => applyPreset(preset.id)}
                          className={`rounded-[4px] border px-2.5 py-1 font-manrope text-xs transition-colors disabled:opacity-45 ${
                            active
                              ? "border-[#AFDDFF]/60 bg-[#AFDDFF]/15 text-[#AFDDFF]"
                              : "border-white/12 bg-black/45 text-white/75 hover:border-white/25 hover:text-white"
                          }`}
                        >
                          {preset.label}
                        </button>
                      );
                    })}
                  </div>
                </div>

                {model.engineAvailable && model.selectedCandidate && (
                  <div className="space-y-3 pt-1 text-xs">
                    {ctrl.crossChainDelay && (
                      <label className="block space-y-1">
                        <div className="flex justify-between">
                          <span className="text-[var(--axiom-ink-secondary)]">
                            Cross-chain delivery delay
                          </span>
                          <span className="font-mono-tabular text-white">
                            +{conditions.crossChainDelaySec}s
                          </span>
                        </div>
                        <input
                          type="range"
                          min={0}
                          max={18000}
                          step={30}
                          value={conditions.crossChainDelaySec}
                          onChange={(e) =>
                            patchCustom({
                              crossChainDelaySec: Number(e.target.value),
                            })
                          }
                          className="h-1.5 w-full cursor-pointer accent-[#AFDDFF]"
                        />
                      </label>
                    )}

                    {ctrl.swapSlippage && (
                      <label className="block space-y-1">
                        <div className="flex justify-between">
                          <span className="text-[var(--axiom-ink-secondary)]">
                            Swap slippage shock
                          </span>
                          <span className="font-mono-tabular text-white">
                            {conditions.swapSlippageBps} bps
                          </span>
                        </div>
                        <input
                          type="range"
                          min={0}
                          max={500}
                          step={5}
                          value={conditions.swapSlippageBps}
                          onChange={(e) =>
                            patchCustom({ swapSlippageBps: Number(e.target.value) })
                          }
                          className="h-1.5 w-full cursor-pointer accent-[#AFDDFF]"
                        />
                      </label>
                    )}

                    {ctrl.liquidityReduction && (
                      <label className="block space-y-1">
                        <div className="flex justify-between">
                          <span className="text-[var(--axiom-ink-secondary)]">
                            Liquidity depth reduction
                          </span>
                          <span className="font-mono-tabular text-white">
                            -{conditions.liquidityReductionPct}%
                          </span>
                        </div>
                        <input
                          type="range"
                          min={0}
                          max={80}
                          step={5}
                          value={conditions.liquidityReductionPct}
                          onChange={(e) =>
                            patchCustom({
                              liquidityReductionPct: Number(e.target.value),
                            })
                          }
                          className="h-1.5 w-full cursor-pointer accent-[#AFDDFF]"
                        />
                      </label>
                    )}

                    {ctrl.executionCostIncrease && (
                      <label className="block space-y-1">
                        <div className="flex justify-between">
                          <span className="text-[var(--axiom-ink-secondary)]">
                            Execution cost increase
                          </span>
                          <span className="font-mono-tabular text-white">
                            +{conditions.executionCostIncreasePct}%
                          </span>
                        </div>
                        <input
                          type="range"
                          min={0}
                          max={400}
                          step={10}
                          value={conditions.executionCostIncreasePct}
                          onChange={(e) =>
                            patchCustom({
                              executionCostIncreasePct: Number(e.target.value),
                            })
                          }
                          className="h-1.5 w-full cursor-pointer accent-[#AFDDFF]"
                        />
                      </label>
                    )}

                    <div className="space-y-1.5 border-t border-white/10 pt-2">
                      {ctrl.localFundingToggle && (
                        <label className="flex cursor-pointer items-center justify-between gap-2 rounded-[5px] border border-white/10 bg-black/45 px-3 py-2">
                          <span className="text-xs text-white">
                            Local Hedera funding available
                          </span>
                          <input
                            type="checkbox"
                            checked={conditions.localFundingAvailable}
                            onChange={(e) =>
                              patchCustom({
                                localFundingAvailable: e.target.checked,
                              })
                            }
                            className="h-3.5 w-3.5 accent-[#AFDDFF]"
                          />
                        </label>
                      )}

                      {ctrl.evidenceToggle && (
                        <label className="flex cursor-pointer items-center justify-between gap-2 rounded-[5px] border border-white/10 bg-black/45 px-3 py-2">
                          <span className="text-xs text-white">
                            Quote &amp; route evidence valid
                          </span>
                          <input
                            type="checkbox"
                            checked={conditions.evidenceValid}
                            onChange={(e) =>
                              patchCustom({ evidenceValid: e.target.checked })
                            }
                            className="h-3.5 w-3.5 accent-[#AFDDFF]"
                          />
                        </label>
                      )}

                      {ctrl.partialFailureToggle && (
                        <label className="flex cursor-pointer items-center justify-between gap-2 rounded-[5px] border border-white/10 bg-black/45 px-3 py-2">
                          <span className="text-xs text-white">
                            Simulate partial execution failure
                          </span>
                          <input
                            type="checkbox"
                            checked={conditions.partialExecutionFailure}
                            onChange={(e) =>
                              patchCustom({
                                partialExecutionFailure: e.target.checked,
                              })
                            }
                            className="h-3.5 w-3.5 accent-[#AFDDFF]"
                          />
                        </label>
                      )}
                    </div>
                  </div>
                )}
              </section>

              <section
                id="simulation-results"
                aria-label="Simulation results"
                className="space-y-4 rounded-[8px] border border-white/12 bg-[#0B0E11]/78 p-5 backdrop-blur-md lg:col-span-7"
              >
                <div className="flex flex-wrap items-center justify-between gap-2 border-b border-white/10 pb-3">
                  <div>
                    <h2 className="font-display text-sm font-semibold text-white">
                      Stress Test Results
                    </h2>
                    <p className="text-xs text-[var(--axiom-ink-secondary)]">
                      Isolated simulation results — no transactions submitted.
                    </p>
                  </div>
                  {evalSel && (
                    <div className="flex items-center gap-2">
                      <StatusPill tone="neutral">Run #{simSeq}</StatusPill>
                      <span
                        className={`rounded-[4px] border px-2 py-0.5 font-manrope text-[11px] font-medium ${STATUS_BADGE[evalSel.overallFeasibility]}`}
                      >
                        {evalSel.overallFeasibility}
                      </span>
                    </div>
                  )}
                </div>

                {evalSel && (
                  <>
                    <div>
                      <div className="mb-1.5 flex items-center justify-between text-xs">
                        <span className="font-medium text-white">
                          Modeled Hedera Settlement Coverage
                        </span>
                        <span className="font-mono-tabular text-white">
                          {evalSel.settlementProgressPct}%
                        </span>
                      </div>
                      <div className="h-2 w-full overflow-hidden rounded-[3px] bg-white/10">
                        <div
                          style={{ width: `${evalSel.settlementProgressPct}%` }}
                          className={
                            evalSel.overallFeasibility === "Passed"
                              ? "h-full bg-[var(--axiom-success)]"
                              : evalSel.overallFeasibility === "Failed"
                                ? "h-full bg-[var(--axiom-danger)]"
                                : "h-full bg-[var(--axiom-warn)]"
                          }
                        />
                      </div>
                    </div>

                    <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 md:grid-cols-3">
                      <div className="rounded-[6px] border border-white/10 bg-black/40 p-3">
                        <div className="text-[11px] text-[var(--axiom-ink-secondary)]">
                          Modeled Settlement
                        </div>
                        <div className="mt-1 font-mono-tabular text-sm font-semibold text-white">
                          {evalSel.modeledSettlementLabel}
                        </div>
                        <div className="mt-0.5 font-mono-tabular text-[11px] text-[var(--axiom-ink-secondary)]">
                          Baseline: {evalSel.baselineSettlementLabel}
                        </div>
                      </div>

                      <div className="rounded-[6px] border border-white/10 bg-black/40 p-3">
                        <div className="text-[11px] text-[var(--axiom-ink-secondary)]">
                          Remaining Shortfall
                        </div>
                        <div className="mt-1 font-mono-tabular text-sm font-semibold text-[#AFDDFF]">
                          {evalSel.modeledShortfallLabel}
                        </div>
                        <div className="mt-0.5 text-[11px] text-[var(--axiom-ink-secondary)]">
                          Under active stress
                        </div>
                      </div>

                      <div className="rounded-[6px] border border-white/10 bg-black/40 p-3">
                        <div className="text-[11px] text-[var(--axiom-ink-secondary)]">
                          Stressed Total Cost
                        </div>
                        <div className="mt-1 font-mono-tabular text-sm font-semibold text-white">
                          {evalSel.modeledCostLabel}
                        </div>
                        <div className="mt-0.5 font-mono-tabular text-[11px] text-[var(--axiom-ink-secondary)]">
                          Baseline: {evalSel.baselineCostLabel}
                        </div>
                      </div>

                      <div className="rounded-[6px] border border-white/10 bg-black/40 p-3">
                        <div className="text-[11px] text-[var(--axiom-ink-secondary)]">
                          Modeled Delivery Time
                        </div>
                        <div className="mt-1 font-mono-tabular text-sm font-semibold text-white">
                          {evalSel.modeledDeliveryLabel}
                        </div>
                        <div className="mt-0.5 font-mono-tabular text-[11px] text-[var(--axiom-ink-secondary)]">
                          Baseline: {evalSel.baselineDeliveryLabel}
                        </div>
                      </div>

                      <div className="rounded-[6px] border border-white/10 bg-black/40 p-3">
                        <div className="text-[11px] text-[var(--axiom-ink-secondary)]">
                          Deadline Compliance
                        </div>
                        <div className="mt-1.5 flex items-center gap-1.5">
                          <span
                            className={`rounded-[4px] border px-2 py-0.5 font-manrope text-[11px] font-medium ${STATUS_BADGE[evalSel.deadlineCompliance]}`}
                          >
                            {evalSel.deadlineCompliance}
                          </span>
                        </div>
                      </div>

                      <div className="rounded-[6px] border border-white/10 bg-black/40 p-3">
                        <div className="text-[11px] text-[var(--axiom-ink-secondary)]">
                          Policy Compliance
                        </div>
                        <div className="mt-1.5 flex items-center gap-1.5">
                          <span
                            className={`rounded-[4px] border px-2 py-0.5 font-manrope text-[11px] font-medium ${STATUS_BADGE[evalSel.policyCompliance]}`}
                          >
                            {evalSel.policyCompliance}
                          </span>
                        </div>
                      </div>
                    </div>

                    <div
                      className={`flex items-start gap-2.5 rounded-[6px] border px-3.5 py-2.5 text-xs ${
                        evalSel.overallFeasibility === "Failed"
                          ? "border-[var(--axiom-danger)]/35 bg-[var(--axiom-danger-dim)]/60 text-white"
                          : "border-white/12 bg-black/45 text-white/90"
                      }`}
                    >
                      {evalSel.overallFeasibility === "Failed" ? (
                        <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0 text-[var(--axiom-danger)]" />
                      ) : (
                        <ShieldCheck className="mt-0.5 h-4 w-4 shrink-0 text-[#AFDDFF]" />
                      )}
                      <span>
                        <strong>Primary Stress Finding:</strong> {evalSel.failureCondition}
                      </span>
                    </div>
                  </>
                )}
              </section>
            </div>

            {model.evaluations.length > 0 && (
              <section
                id="stress-comparison"
                aria-label="Strategy comparison under identical stress"
                className="rounded-[8px] border border-white/12 bg-[#0B0E11]/78 backdrop-blur-md"
              >
                <div className="flex flex-wrap items-center justify-between gap-2 border-b border-white/10 px-5 py-3.5">
                  <h2 className="font-display text-sm font-semibold text-white">
                    Strategy Comparison Under Stress
                  </h2>
                  <span className="text-xs text-[var(--axiom-ink-secondary)]">
                    Evaluated under identical stress conditions
                  </span>
                </div>

                <div className="overflow-x-auto">
                  <table className="w-full min-w-[720px] border-collapse text-left text-xs">
                    <thead>
                      <tr className="border-b border-white/10 font-manrope text-[11px] font-medium text-[var(--axiom-ink-secondary)]">
                        <th className="px-5 py-2.5">Strategy</th>
                        <th className="px-3 py-2.5">Modeled Settlement</th>
                        <th className="px-3 py-2.5">Execution Cost</th>
                        <th className="px-3 py-2.5">Delivery Time</th>
                        <th className="px-3 py-2.5">Feasibility</th>
                        <th className="px-5 py-2.5">Failure Condition</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-white/8">
                      {model.evaluations.map((ev) => {
                        const active = ev.candidate.id === evalSel?.candidate.id;
                        return (
                          <tr
                            key={ev.candidate.id}
                            onClick={() => setOverrideStrategyId(ev.candidate.id)}
                            className={`cursor-pointer transition-colors ${
                              active ? "bg-[#AFDDFF]/8" : "hover:bg-white/[0.03]"
                            }`}
                          >
                            <td className="px-5 py-3 font-medium text-white">
                              {ev.candidate.name}
                            </td>
                            <td className="px-3 py-3 font-mono-tabular text-white">
                              {ev.modeledSettlementLabel}
                            </td>
                            <td className="px-3 py-3 font-mono-tabular text-white">
                              {ev.modeledCostLabel}
                            </td>
                            <td className="px-3 py-3 font-mono-tabular text-white/85">
                              {ev.modeledDeliveryLabel}
                            </td>
                            <td className="px-3 py-3">
                              <span
                                className={`inline-block rounded-[4px] border px-2 py-0.5 font-manrope text-[11px] font-medium ${STATUS_BADGE[ev.overallFeasibility]}`}
                              >
                                {ev.overallFeasibility}
                              </span>
                            </td>
                            <td className="px-5 py-3 text-[var(--axiom-ink-secondary)]">
                              {ev.failureCondition}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              </section>
            )}

            {evalSel && (
              <div className="grid grid-cols-1 gap-4 lg:grid-cols-12">
                <section
                  aria-label="Adversarial failure threshold analysis"
                  className="rounded-[8px] border border-white/12 bg-[#0B0E11]/78 backdrop-blur-md lg:col-span-6"
                >
                  <button
                    type="button"
                    aria-expanded={failureOpen}
                    onClick={() => setFailureOpen((v) => !v)}
                    className="flex w-full items-center justify-between gap-3 p-5 text-left transition-colors hover:bg-white/[0.02]"
                  >
                    <div className="min-w-0">
                      <div className="text-xs font-medium text-[#AFDDFF]">
                        Failure Threshold Analysis
                      </div>
                      <div className="mt-1 text-xs font-medium text-white">
                        Smallest adverse change that causes failure
                      </div>
                      <p className="mt-0.5 truncate text-xs text-[var(--axiom-ink-secondary)]">
                        {evalSel.thresholdAnalysis.criticalFailureCondition}
                      </p>
                    </div>
                    <span className="inline-flex shrink-0 items-center gap-1 font-manrope text-xs font-medium text-[#AFDDFF]">
                      {failureOpen ? "Hide" : "Expand"}
                      {failureOpen ? (
                        <ChevronUp className="h-3.5 w-3.5" />
                      ) : (
                        <ChevronDown className="h-3.5 w-3.5" />
                      )}
                    </span>
                  </button>

                  {failureOpen && (
                    <div className="space-y-3 border-t border-white/10 bg-black/35 p-5 text-xs">
                      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                        <div>
                          <div className="text-[var(--axiom-ink-secondary)]">
                            Critical Failure Condition
                          </div>
                          <div className="mt-0.5 text-white">
                            {evalSel.thresholdAnalysis.criticalFailureCondition}
                          </div>
                        </div>
                        <div>
                          <div className="text-[var(--axiom-ink-secondary)]">
                            Max Tolerable Delay
                          </div>
                          <div className="mt-0.5 font-mono-tabular text-white">
                            {evalSel.thresholdAnalysis.maxTolerableDelayLabel}
                          </div>
                        </div>
                        <div>
                          <div className="text-[var(--axiom-ink-secondary)]">
                            Max Tolerable Loss
                          </div>
                          <div className="mt-0.5 font-mono-tabular text-white">
                            {evalSel.thresholdAnalysis.maxTolerableLossLabel}
                          </div>
                        </div>
                        <div>
                          <div className="text-[var(--axiom-ink-secondary)]">
                            Min Required Liquidity
                          </div>
                          <div className="mt-0.5 font-mono-tabular text-white">
                            {evalSel.thresholdAnalysis.minRequiredLiquidityLabel}
                          </div>
                        </div>
                      </div>
                      <p className="border-t border-white/10 pt-2 text-[11px] text-[var(--axiom-ink-secondary)]">
                        {evalSel.thresholdAnalysis.modelBasisLabel}
                      </p>
                    </div>
                  )}
                </section>

                <section
                  aria-label="Recovery alternatives"
                  className="rounded-[8px] border border-white/12 bg-[#0B0E11]/78 p-5 backdrop-blur-md lg:col-span-6"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2 border-b border-white/10 pb-3">
                    <h2 className="font-display text-sm font-semibold text-white">
                      Recovery Alternatives
                    </h2>
                    <StatusPill tone="warn">Never Auto-Executed</StatusPill>
                  </div>

                  <div className="mt-3 space-y-2.5">
                    {evalSel.recoveryAlternatives.map((rec) => (
                      <div
                        key={rec.id}
                        className="space-y-1.5 rounded-[6px] border border-white/10 bg-black/40 p-3.5 text-xs"
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className="font-medium text-white">{rec.title}</span>
                          <StatusPill tone="ice">{rec.status}</StatusPill>
                        </div>
                        <div className="text-[var(--axiom-ink-secondary)]">
                          Route: <span className="text-white">{rec.replacementRoute}</span> · Gap:{" "}
                          <span className="font-mono-tabular text-white">
                            {rec.remainingGapLabel}
                          </span>
                        </div>
                      </div>
                    ))}
                  </div>
                </section>
              </div>
            )}

            <section
              aria-label="Assumptions and limitations"
              className="rounded-[8px] border border-white/12 bg-[#0B0E11]/78 backdrop-blur-md"
            >
              <button
                type="button"
                aria-expanded={detailsOpen}
                onClick={() => setDetailsOpen((v) => !v)}
                className="flex w-full items-center justify-between gap-2 px-5 py-3 text-left text-xs transition-colors hover:bg-white/[0.02]"
              >
                <div className="flex items-center gap-2">
                  <AlertTriangle className="h-3.5 w-3.5 text-[var(--axiom-warn)]" />
                  <span className="font-medium text-white">
                    Simulation Assumptions, Inputs &amp; Limitations
                  </span>
                </div>
                <span className="inline-flex items-center gap-1 font-manrope text-xs font-medium text-[#AFDDFF]">
                  {detailsOpen ? "Hide" : "Show Details"}
                  {detailsOpen ? (
                    <ChevronUp className="h-3.5 w-3.5" />
                  ) : (
                    <ChevronDown className="h-3.5 w-3.5" />
                  )}
                </span>
              </button>

              {detailsOpen && (
                <div className="grid grid-cols-1 gap-4 border-t border-white/10 bg-black/35 p-5 text-xs md:grid-cols-2">
                  <div>
                    <div className="font-medium text-[var(--axiom-ink-secondary)]">
                      Financial Assumptions
                    </div>
                    <ul className="mt-1 list-disc space-y-0.5 pl-4 text-white/85">
                      {model.assumptions.map((item) => (
                        <li key={item}>{item}</li>
                      ))}
                    </ul>
                  </div>
                  <div>
                    <div className="font-medium text-[var(--axiom-ink-secondary)]">
                      Model Limitations
                    </div>
                    <ul className="mt-1 list-disc space-y-0.5 pl-4 text-white/85">
                      {model.limitations.map((item) => (
                        <li key={item}>{item}</li>
                      ))}
                    </ul>
                  </div>
                  {lastSimAtIso && (
                    <div className="text-[11px] text-[var(--axiom-ink-secondary)] md:col-span-2">
                      Last stress run: {lastSimAtIso}
                    </div>
                  )}
                </div>
              )}
            </section>
          </>
        )}

        {/* Contextual Navigation */}
        <section
          aria-label="Contextual actions"
          className="flex flex-wrap items-center justify-between gap-2 rounded-[8px] border border-white/12 bg-[#0B0E11]/78 px-5 py-3.5 backdrop-blur-md"
        >
          <div className="flex flex-wrap items-center gap-2">
            {model.isDemo && model.evaluations.length > 0 && (
              <button
                type="button"
                onClick={() =>
                  document
                    .getElementById("stress-comparison")
                    ?.scrollIntoView({ behavior: "smooth", block: "nearest" })
                }
                className="inline-flex min-h-[34px] items-center gap-1.5 rounded-[5px] border border-white/15 bg-black/50 px-3 font-manrope text-xs font-medium text-white transition-colors hover:border-[#AFDDFF]/60 hover:text-[#AFDDFF]"
              >
                <Layers className="h-3.5 w-3.5" />
                Compare Strategies
              </button>
            )}
            <Link
              href="/app/intelligence/evidence"
              className="inline-flex min-h-[34px] items-center gap-1.5 rounded-[5px] border border-white/15 bg-black/50 px-3 font-manrope text-xs font-medium text-white transition-colors hover:border-[#AFDDFF]/60 hover:text-[#AFDDFF]"
            >
              <FileSearch className="h-3.5 w-3.5" />
              Evidence Review
            </Link>
          </div>

          <Link
            href={`/app/intelligence/strategies${objQuery}`}
            className="inline-flex min-h-[34px] items-center gap-1.5 rounded-[5px] bg-[#AFDDFF] px-3 font-manrope text-xs font-medium text-black transition-colors hover:bg-[#c8e8ff]"
          >
            <ArrowLeft className="h-3.5 w-3.5" />
            Return to Strategy Comparison
          </Link>
        </section>

        {/* Progressive Disclosure: World Model & Decision Internals */}
        {server.isGenuine && server.serverId && (
          <TechnicalDisclosure
            title="Advanced Technical Details"
            subtitle="World Model uncertainty fallback, empirical sample counts, and raw simulation traces"
          >
            <WorldModelPanel
              workspaceId={server.serverId}
              objectiveId={model.selectedObjective?.id}
              focus="twin"
              compact
            />
            <IntelligenceDecisionPanel
              workspaceId={server.serverId}
              objectiveId={model.selectedObjective?.id}
              focus="twin"
              compact
            />
          </TechnicalDisclosure>
        )}
      </div>
    </PageContainer>
  );
}
