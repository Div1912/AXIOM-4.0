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
  Clock,
  Cpu,
  FileSearch,
  Layers,
  Play,
  RotateCcw,
  ShieldAlert,
  ShieldCheck,
} from "lucide-react";
import { PageContainer } from "@/components/app-shell/PageScaffold";
import { useWallets } from "@/components/providers/WalletProvider";
import {
  CompactEmptyState,
  CompactErrorBanner,
  CompactLoadingSkeleton,
} from "@/components/ui/StatePanels";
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
  formatMicroUsd,
  formatObjectiveAmount,
  formatObjectiveDeadline,
} from "@/lib/treasury-overview";
import { inspectHederaAccount } from "@/lib/wallets/hedera-mirror";
import { inspectUnichainAccount } from "@/lib/wallets/unichain-rpc";
import {
  getActiveWorkspaceSnapshot,
  subscribeWorkspaceStore,
} from "@/lib/workspace-storage";
import type {
  HederaAccountInspection,
  TreasuryWorkspace,
  UnichainAccountInspection,
} from "@/types/onboarding";

const EMPTY_OBJECTIVES: StoredFinancialObjective[] = [];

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

  const [overrideObjectiveId, setOverrideObjectiveId] = useState<string | null>(
    null
  );
  const [overrideStrategyId, setOverrideStrategyId] = useState<string | null>(
    null
  );
  const [conditions, setConditions] =
    useState<StressConditions>(BASELINE_CONDITIONS);
  const [simSeq, setSimSeq] = useState(1);
  const [lastSimAtIso, setLastSimAtIso] = useState<string | null>(null);
  const [referenceNowMs, setReferenceNowMs] = useState<number | undefined>(
    undefined
  );

  const [failureOpen, setFailureOpen] = useState(false);
  const [detailsOpen, setDetailsOpen] = useState(false);

  const [liveInspect, setLiveInspect] = useState<{
    key: string;
    hedera: HederaAccountInspection | null;
    unichain: UnichainAccountInspection | null;
  } | null>(null);
  const [isRetryingLive, setIsRetryingLive] = useState(false);

  const liveInspectKey =
    workspace && workspace.mode !== "demo"
      ? `${workspace.settlementAccountId}:${workspace.environment}:${
          workspace.externalFundingAccountAddress ?? ""
        }:${workspace.externalFundingEnvironment ?? "unichain-sepolia"}`
      : null;

  const refreshLive = useCallback(async () => {
    if (!workspace || workspace.mode === "demo" || !liveInspectKey) return;
    setIsRetryingLive(true);
    try {
      const unichainAddress = workspace.externalFundingAccountAddress;
      const unichainEnv =
        workspace.externalFundingEnvironment ?? "unichain-sepolia";
      const [hRes, uRes] = await Promise.all([
        inspectHederaAccount(
          workspace.settlementAccountId,
          workspace.environment
        ),
        unichainAddress
          ? inspectUnichainAccount(unichainAddress, unichainEnv)
          : Promise.resolve(null),
      ]);
      setLiveInspect({ key: liveInspectKey, hedera: hRes, unichain: uRes });
    } finally {
      setIsRetryingLive(false);
    }
  }, [liveInspectKey, workspace]);

  useEffect(() => {
    let cancelled = false;
    Promise.resolve(Date.now()).then((now) => {
      if (!cancelled) setReferenceNowMs(now);
    });
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    if (!workspace || workspace.mode === "demo" || !liveInspectKey) return;
    let cancelled = false;
    const unichainAddress = workspace.externalFundingAccountAddress;
    const unichainEnv =
      workspace.externalFundingEnvironment ?? "unichain-sepolia";

    Promise.all([
      inspectHederaAccount(workspace.settlementAccountId, workspace.environment),
      unichainAddress
        ? inspectUnichainAccount(unichainAddress, unichainEnv)
        : Promise.resolve(null),
    ]).then(([hRes, uRes]) => {
      if (cancelled) return;
      setLiveInspect({
        key: liveInspectKey,
        hedera: hRes,
        unichain: uRes,
      });
    });

    return () => {
      cancelled = true;
    };
  }, [liveInspectKey, workspace]);

  const activeHedera =
    liveInspectKey && liveInspect?.key === liveInspectKey
      ? liveInspect.hedera
      : null;
  const activeUnichain =
    liveInspectKey && liveInspect?.key === liveInspectKey
      ? liveInspect.unichain
      : null;
  const liveLoading =
    liveInspectKey !== null && liveInspect?.key !== liveInspectKey;

  const model = useMemo(() => {
    if (!workspace) return null;
    return buildDigitalTwinModel({
      workspace,
      wallets,
      hederaInspection: activeHedera,
      unichainInspection: activeUnichain,
      selectedObjectiveId: overrideObjectiveId ?? urlObjectiveId,
      selectedStrategyId: overrideStrategyId ?? urlStrategyId,
      storedObjectives,
      conditions,
      referenceNowMs,
    });
  }, [
    activeHedera,
    activeUnichain,
    conditions,
    overrideObjectiveId,
    overrideStrategyId,
    referenceNowMs,
    storedObjectives,
    urlObjectiveId,
    urlStrategyId,
    wallets,
    workspace,
  ]);

  if (workspace === undefined) {
    return (
      <PageContainer layout="intelligence">
        <CompactLoadingSkeleton rows={4} label="Loading digital twin..." />
      </PageContainer>
    );
  }

  if (!workspace || !model) return null;

  const hederaNet = HEDERA_NETWORKS[workspace.environment];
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
    ? "Querying..."
    : model.eligibleHederaMicro !== null
      ? `${formatMicroUsd(model.eligibleHederaMicro).slice(1)} USDC`
      : "Unavailable";

  const gapDisplay = liveLoading
    ? "Querying..."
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

  return (
    <PageContainer layout="intelligence">
      <div className="space-y-4">
        {/* 1. Page Header + Objective / Strategy Selectors */}
        <div className="border-b border-white/10 pb-4">
          <div className="flex flex-col justify-between gap-3 lg:flex-row lg:items-end">
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2 font-mono-tabular text-[11px]">
                <span className="text-[#AFDDFF]">
                  [ INTELLIGENCE // DIGITAL TWIN ]
                </span>
                <span className="text-white/30">·</span>
                <span className="font-medium text-white">{workspace.name}</span>
                <span
                  className={`rounded-[3px] border px-1.5 py-0.5 text-[10px] ${
                    model.engineAvailable
                      ? "border-[var(--axiom-warn)]/40 bg-[var(--axiom-warn-dim)] text-[var(--axiom-warn)]"
                      : "border-white/15 bg-black/50 text-white/75"
                  }`}
                >
                  {model.engineAvailable
                    ? "SIMULATION MODEL (DEMO)"
                    : "SIMULATION ENGINE OFFLINE"}
                </span>
              </div>
              <h1 className="mt-1 font-graphik text-2xl tracking-tight text-white sm:text-[28px]">
                Digital Twin
              </h1>
              <p className="mt-0.5 text-xs text-[var(--axiom-ink-secondary)]">
                Discover failure before execution.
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
                className="min-h-[36px] max-w-[210px] rounded-[4px] border border-white/15 bg-black/60 px-2.5 font-manrope text-xs text-white focus:border-[#AFDDFF] disabled:cursor-not-allowed disabled:opacity-55"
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

              <label htmlFor="twin-strategy-select" className="sr-only">
                Select strategy candidate
              </label>
              <select
                id="twin-strategy-select"
                disabled={model.candidates.length === 0}
                value={model.selectedCandidate?.id ?? ""}
                onChange={(e) => setOverrideStrategyId(e.target.value || null)}
                className="min-h-[36px] max-w-[220px] rounded-[4px] border border-white/15 bg-black/60 px-2.5 font-manrope text-xs text-white focus:border-[#AFDDFF] disabled:cursor-not-allowed disabled:opacity-55"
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
                className="inline-flex min-h-[36px] items-center gap-1.5 rounded-[4px] bg-[#AFDDFF] px-3.5 font-manrope text-xs font-medium text-black transition-colors hover:bg-[#c8e8ff] disabled:cursor-not-allowed disabled:opacity-45"
              >
                <Play className="h-3.5 w-3.5" />
                Run Simulation
              </button>
            </div>
          </div>

          <nav
            aria-label="Intelligence sections"
            className="mt-4 -mb-[17px] flex items-center gap-1 overflow-x-auto pb-px"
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

        {/* Live Network Failure Banner */}
        {!model.isDemo &&
          (activeHedera?.status === "error" ||
            activeUnichain?.status === "error") && (
            <CompactErrorBanner
              title="Live baseline query failed"
              message="Digital twin baseline could not retrieve Mirror/RPC liquidity."
              technicalDetail={
                [activeHedera?.error, activeUnichain?.error]
                  .filter(Boolean)
                  .join(" · ") || null
              }
              onRetry={isRetryingLive ? undefined : () => void refreshLive()}
            />
          )}

        {/* 2. Baseline Scenario */}
        <section
          aria-label="Baseline financial scenario"
          className="rounded-[6px] border border-white/12 bg-[#0B0E11]/78 px-4 py-3 backdrop-blur-md"
        >
          {model.selectedObjective ? (
            <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-6">
              <div>
                <div className="font-mono-tabular text-[10px] uppercase text-[var(--axiom-ink-secondary)]">
                  Target Settlement
                </div>
                <div className="mt-0.5 font-mono-tabular text-sm font-medium text-white">
                  {formatObjectiveAmount(model.selectedObjective)}
                </div>
              </div>
              <div>
                <div className="font-mono-tabular text-[10px] uppercase text-[var(--axiom-ink-secondary)]">
                  Eligible Liquidity
                </div>
                <div className="mt-0.5 font-mono-tabular text-sm font-medium text-white">
                  {eligibleDisplay}
                </div>
              </div>
              <div>
                <div className="font-mono-tabular text-[10px] uppercase text-[var(--axiom-ink-secondary)]">
                  Remaining Gap
                </div>
                <div className="mt-0.5 font-mono-tabular text-sm font-medium text-[#AFDDFF]">
                  {gapDisplay}
                </div>
              </div>
              <div>
                <div className="font-mono-tabular text-[10px] uppercase text-[var(--axiom-ink-secondary)]">
                  Selected Strategy
                </div>
                <div className="mt-0.5 truncate text-xs font-medium text-white">
                  {model.selectedCandidate?.name ?? "None synthesized"}
                </div>
              </div>
              <div>
                <div className="font-mono-tabular text-[10px] uppercase text-[var(--axiom-ink-secondary)]">
                  Baseline Exec Cost
                </div>
                <div className="mt-0.5 font-mono-tabular text-xs font-medium text-white">
                  {model.selectedCandidate?.estimatedCostLabel ?? "Unavailable"}
                </div>
              </div>
              <div>
                <div className="font-mono-tabular text-[10px] uppercase text-[var(--axiom-ink-secondary)]">
                  Deadline ({hederaNet.shortName})
                </div>
                <div className="mt-0.5 text-xs font-medium text-white">
                  {formatObjectiveDeadline(model.selectedObjective.deadlineIso)}
                </div>
              </div>
            </div>
          ) : (
            <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
              <span className="text-[var(--axiom-ink-secondary)]">
                No financial objective selected for {workspace.name}.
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

        {/* 3 & 4. Stress-Test Controls + Simulation Results */}
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-12">
          {/* Stress-Test Controls */}
          <section
            aria-label="Stress-test controls"
            className="space-y-3 rounded-[6px] border border-white/12 bg-[#0B0E11]/78 p-4 backdrop-blur-md lg:col-span-5"
          >
            <div className="flex items-center justify-between gap-2 border-b border-white/10 pb-2.5">
              <h2 className="font-display text-sm font-semibold text-white">
                Stress-Test Controls
              </h2>
              <button
                type="button"
                disabled={!model.engineAvailable}
                onClick={resetParameters}
                className="inline-flex items-center gap-1 rounded-[3px] border border-white/15 bg-black/50 px-2 py-1 font-mono-tabular text-[10px] text-white/80 hover:border-[#AFDDFF]/50 hover:text-[#AFDDFF] disabled:opacity-45"
              >
                <RotateCcw className="h-3 w-3" />
                Reset
              </button>
            </div>

            {/* Scenario Presets */}
            <div>
              <div className="mb-1.5 flex items-center justify-between text-[11px]">
                <span className="font-medium text-white">Scenario Presets</span>
                <span className="font-mono-tabular text-[10px] text-[var(--axiom-ink-secondary)]">
                  Modeled presets only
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
                      className={`rounded-[3px] border px-2 py-1 font-mono-tabular text-[10px] transition-colors disabled:opacity-45 ${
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

            {/* Applicable Dynamic Controls */}
            {!model.engineAvailable || !model.selectedCandidate ? (
              <p className="rounded-[4px] border border-white/10 bg-black/45 px-3 py-2.5 text-xs text-[var(--axiom-ink-secondary)]">
                Interactive stress sliders apply to synthesized strategies. Enable Demo Simulation in workspace controls or await Phase 04.03 backend wiring.
              </p>
            ) : (
              <div className="space-y-2.5 pt-1 text-xs">
                {ctrl.crossChainDelay && (
                  <label className="block space-y-1">
                    <div className="flex justify-between font-mono-tabular text-[11px]">
                      <span className="text-[var(--axiom-ink-secondary)]">
                        Cross-chain delivery delay
                      </span>
                      <span className="text-white">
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
                    <div className="flex justify-between font-mono-tabular text-[11px]">
                      <span className="text-[var(--axiom-ink-secondary)]">
                        Swap slippage shock
                      </span>
                      <span className="text-white">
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
                    <div className="flex justify-between font-mono-tabular text-[11px]">
                      <span className="text-[var(--axiom-ink-secondary)]">
                        Liquidity depth reduction
                      </span>
                      <span className="text-white">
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
                    <div className="flex justify-between font-mono-tabular text-[11px]">
                      <span className="text-[var(--axiom-ink-secondary)]">
                        Execution cost increase
                      </span>
                      <span className="text-white">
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
                    <label className="flex cursor-pointer items-center justify-between gap-2 rounded-[4px] border border-white/10 bg-black/45 px-2.5 py-1.5">
                      <span className="text-[11px] text-white">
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
                    <label className="flex cursor-pointer items-center justify-between gap-2 rounded-[4px] border border-white/10 bg-black/45 px-2.5 py-1.5">
                      <span className="text-[11px] text-white">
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
                    <label className="flex cursor-pointer items-center justify-between gap-2 rounded-[4px] border border-white/10 bg-black/45 px-2.5 py-1.5">
                      <span className="text-[11px] text-white">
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

          {/* Simulation Results */}
          <section
            id="simulation-results"
            aria-label="Simulation results"
            className="space-y-3.5 rounded-[6px] border border-white/12 bg-[#0B0E11]/78 p-4 backdrop-blur-md lg:col-span-7"
          >
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-white/10 pb-2.5">
              <div>
                <h2 className="font-display text-sm font-semibold text-white">
                  Simulation Results
                </h2>
                <p className="text-[11px] text-[var(--axiom-ink-secondary)]">
                  Modeled outcomes remain isolated from actual blockchain execution.
                </p>
              </div>
              {evalSel ? (
                <div className="flex items-center gap-1.5 font-mono-tabular text-[10px]">
                  <span className="rounded-[3px] border border-white/12 bg-black/50 px-2 py-0.5 text-white/75">
                    Run #{simSeq}
                  </span>
                  <span
                    className={`rounded-[3px] border px-2 py-0.5 ${STATUS_BADGE[evalSel.overallFeasibility]}`}
                  >
                    {evalSel.overallFeasibility}
                  </span>
                </div>
              ) : (
                <span className="rounded-[3px] border border-white/15 bg-black/50 px-2 py-0.5 font-mono-tabular text-[10px] text-white/70">
                  Engine Offline
                </span>
              )}
            </div>

            {!evalSel ? (
              <CompactEmptyState
                icon={<Cpu className="h-4 w-4 text-[#AFDDFF]" />}
                message="Adversarial simulation engine is offline for live treasuries."
                actionLabel={
                  model.selectedObjective
                    ? "View Strategy Lab"
                    : "Create Objective"
                }
                actionHref={
                  model.selectedObjective
                    ? `/app/intelligence/strategies${objQuery}`
                    : "/app/intelligence/objectives/new"
                }
              />
            ) : (
              <>
                {/* Settlement Progress Bar */}
                <div>
                  <div className="mb-1 flex items-center justify-between text-[11px]">
                    <span className="font-medium text-white">
                      Modeled Hedera Settlement Coverage
                    </span>
                    <span className="font-mono-tabular text-white">
                      {evalSel.settlementProgressPct}%
                    </span>
                  </div>
                  <div className="h-2 w-full overflow-hidden rounded-[2px] bg-white/10">
                    <div
                      style={{ width: `${evalSel.settlementProgressPct}%` }}
                      className={
                        evalSel.overallFeasibility === "Passed"
                          ? "h-full bg-[var(--axiom-success)] transition-all"
                          : evalSel.overallFeasibility === "Failed"
                            ? "h-full bg-[var(--axiom-danger)] transition-all"
                            : "h-full bg-[var(--axiom-warn)] transition-all"
                      }
                    />
                  </div>
                </div>

                {/* Stressed vs Baseline Metrics Grid */}
                <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2 md:grid-cols-3">
                  <div className="rounded-[4px] border border-white/10 bg-black/45 p-3">
                    <div className="font-mono-tabular text-[10px] uppercase text-[var(--axiom-ink-secondary)]">
                      Modeled Settlement
                    </div>
                    <div className="mt-1 font-mono-tabular text-sm font-medium text-white">
                      {evalSel.modeledSettlementLabel}
                    </div>
                    <div className="mt-0.5 font-mono-tabular text-[10px] text-[var(--axiom-ink-secondary)]">
                      Baseline: {evalSel.baselineSettlementLabel}
                    </div>
                  </div>

                  <div className="rounded-[4px] border border-white/10 bg-black/45 p-3">
                    <div className="font-mono-tabular text-[10px] uppercase text-[var(--axiom-ink-secondary)]">
                      Remaining Shortfall
                    </div>
                    <div className="mt-1 font-mono-tabular text-sm font-medium text-[#AFDDFF]">
                      {evalSel.modeledShortfallLabel}
                    </div>
                    <div className="mt-0.5 font-mono-tabular text-[10px] text-[var(--axiom-ink-secondary)]">
                      Destination delta under stress
                    </div>
                  </div>

                  <div className="rounded-[4px] border border-white/10 bg-black/45 p-3">
                    <div className="font-mono-tabular text-[10px] uppercase text-[var(--axiom-ink-secondary)]">
                      Stressed Total Cost
                    </div>
                    <div className="mt-1 font-mono-tabular text-sm font-medium text-white">
                      {evalSel.modeledCostLabel}
                    </div>
                    <div className="mt-0.5 font-mono-tabular text-[10px] text-[var(--axiom-ink-secondary)]">
                      Baseline: {evalSel.baselineCostLabel}
                    </div>
                  </div>

                  <div className="rounded-[4px] border border-white/10 bg-black/45 p-3">
                    <div className="font-mono-tabular text-[10px] uppercase text-[var(--axiom-ink-secondary)]">
                      Modeled Delivery Time
                    </div>
                    <div className="mt-1 font-mono-tabular text-sm font-medium text-white">
                      {evalSel.modeledDeliveryLabel}
                    </div>
                    <div className="mt-0.5 font-mono-tabular text-[10px] text-[var(--axiom-ink-secondary)]">
                      Baseline: {evalSel.baselineDeliveryLabel}
                    </div>
                  </div>

                  <div className="rounded-[4px] border border-white/10 bg-black/45 p-3">
                    <div className="font-mono-tabular text-[10px] uppercase text-[var(--axiom-ink-secondary)]">
                      Deadline Compliance
                    </div>
                    <div className="mt-1.5 flex items-center gap-1.5">
                      <span
                        className={`rounded-[3px] border px-2 py-0.5 font-mono-tabular text-[10px] ${STATUS_BADGE[evalSel.deadlineCompliance]}`}
                      >
                        {evalSel.deadlineCompliance}
                      </span>
                      <span className="font-mono-tabular text-[10px] text-[var(--axiom-ink-secondary)]">
                        {model.deadlineBudgetSec !== null
                          ? `vs ${model.deadlineBudgetSec}s window`
                          : "Unparsed"}
                      </span>
                    </div>
                  </div>

                  <div className="rounded-[4px] border border-white/10 bg-black/45 p-3">
                    <div className="font-mono-tabular text-[10px] uppercase text-[var(--axiom-ink-secondary)]">
                      Policy Compliance
                    </div>
                    <div className="mt-1.5 flex items-center gap-1.5">
                      <span
                        className={`rounded-[3px] border px-2 py-0.5 font-mono-tabular text-[10px] ${STATUS_BADGE[evalSel.policyCompliance]}`}
                      >
                        {evalSel.policyCompliance}
                      </span>
                      <span className="font-mono-tabular text-[10px] text-[var(--axiom-ink-secondary)]">
                        Simulated check
                      </span>
                    </div>
                  </div>
                </div>

                {/* Trigger / Failure Banner */}
                <div
                  className={`flex items-start gap-2 rounded-[4px] border px-3 py-2 text-xs ${
                    evalSel.overallFeasibility === "Failed"
                      ? "border-[var(--axiom-danger)]/35 bg-[var(--axiom-danger-dim)]/60 text-white"
                      : "border-white/12 bg-black/50 text-white/90"
                  }`}
                >
                  {evalSel.overallFeasibility === "Failed" ? (
                    <ShieldAlert className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[var(--axiom-danger)]" />
                  ) : (
                    <ShieldCheck className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[#AFDDFF]" />
                  )}
                  <span>
                    <strong>Primary Stress Finding:</strong>{" "}
                    {evalSel.failureCondition}
                  </span>
                </div>
              </>
            )}
          </section>
        </div>

        {/* 5. Strategy Comparison Under Stress */}
        {model.evaluations.length > 0 && (
          <section
            id="stress-comparison"
            aria-label="Strategy comparison under identical stress"
            className="rounded-[6px] border border-white/12 bg-[#0B0E11]/78 backdrop-blur-md"
          >
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-white/10 px-4 py-3">
              <h2 className="font-display text-sm font-semibold text-white">
                Strategy Comparison Under Stress
              </h2>
              <span className="font-mono-tabular text-[11px] text-[var(--axiom-ink-secondary)]">
                Identical stress inputs · No fabricated risk scores
              </span>
            </div>

            <div className="overflow-x-auto">
              <table className="w-full min-w-[720px] border-collapse text-left text-xs">
                <thead>
                  <tr className="border-b border-white/10 font-mono-tabular text-[10px] uppercase text-[var(--axiom-ink-secondary)]">
                    <th className="px-4 py-2.5 font-medium">Strategy</th>
                    <th className="px-3 py-2.5 font-medium">
                      Modeled Settlement
                    </th>
                    <th className="px-3 py-2.5 font-medium">Execution Cost</th>
                    <th className="px-3 py-2.5 font-medium">Delivery Time</th>
                    <th className="px-3 py-2.5 font-medium">Feasibility</th>
                    <th className="px-4 py-2.5 font-medium">
                      Failure Condition
                    </th>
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
                        <td className="px-4 py-2.5 font-medium text-white">
                          {ev.candidate.name}
                        </td>
                        <td className="px-3 py-2.5 font-mono-tabular text-white">
                          {ev.modeledSettlementLabel}
                        </td>
                        <td className="px-3 py-2.5 font-mono-tabular text-white">
                          {ev.modeledCostLabel}
                        </td>
                        <td className="px-3 py-2.5 font-mono-tabular text-white/85">
                          {ev.modeledDeliveryLabel}
                        </td>
                        <td className="px-3 py-2.5">
                          <span
                            className={`inline-block rounded-[3px] border px-1.5 py-0.5 font-mono-tabular text-[10px] ${STATUS_BADGE[ev.overallFeasibility]}`}
                          >
                            {ev.overallFeasibility}
                          </span>
                        </td>
                        <td className="px-4 py-2.5 text-[var(--axiom-ink-secondary)]">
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

        {/* 6. Adversarial Failure Thresholds (Expandable) & Recovery Alternatives */}
        {evalSel ? (
          <div className="grid grid-cols-1 gap-4 lg:grid-cols-12">
            {/* Adversarial Reverse Stress-Testing Thresholds */}
            <section
              aria-label="Adversarial failure threshold analysis"
              className="rounded-[6px] border border-white/12 bg-[#0B0E11]/78 backdrop-blur-md lg:col-span-6"
            >
              <button
                type="button"
                aria-expanded={failureOpen}
                onClick={() => setFailureOpen((v) => !v)}
                className="flex w-full items-center justify-between gap-3 p-4 text-left transition-colors hover:bg-white/[0.02]"
              >
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-mono-tabular text-[10px] uppercase text-[#AFDDFF]">
                      Adversarial Failure Analysis
                    </span>
                    <span className="rounded-[2px] border border-white/15 bg-black/50 px-1.5 py-0.5 font-mono-tabular text-[9px] text-[var(--axiom-warn)]">
                      Deterministic Demo Bounds
                    </span>
                  </div>
                  <div className="mt-1 text-xs font-medium text-white">
                    What is the smallest adverse change that causes this strategy to fail?
                  </div>
                  <p className="mt-0.5 truncate text-[11px] text-[var(--axiom-ink-secondary)]">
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
                <div className="space-y-2.5 border-t border-white/10 bg-black/35 p-4 text-xs">
                  <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                    <div>
                      <div className="font-mono-tabular text-[10px] uppercase text-[var(--axiom-ink-secondary)]">
                        Critical Failure Condition
                      </div>
                      <div className="mt-0.5 text-white">
                        {evalSel.thresholdAnalysis.criticalFailureCondition}
                      </div>
                    </div>
                    <div>
                      <div className="font-mono-tabular text-[10px] uppercase text-[var(--axiom-ink-secondary)]">
                        Max Tolerable Delivery Delay
                      </div>
                      <div className="mt-0.5 font-mono-tabular text-white">
                        {evalSel.thresholdAnalysis.maxTolerableDelayLabel}
                      </div>
                    </div>
                    <div>
                      <div className="font-mono-tabular text-[10px] uppercase text-[var(--axiom-ink-secondary)]">
                        Max Tolerable Execution Loss
                      </div>
                      <div className="mt-0.5 font-mono-tabular text-white">
                        {evalSel.thresholdAnalysis.maxTolerableLossLabel}
                      </div>
                    </div>
                    <div>
                      <div className="font-mono-tabular text-[10px] uppercase text-[var(--axiom-ink-secondary)]">
                        Min Required Liquidity
                      </div>
                      <div className="mt-0.5 font-mono-tabular text-white">
                        {evalSel.thresholdAnalysis.minRequiredLiquidityLabel}
                      </div>
                    </div>
                    <div>
                      <div className="font-mono-tabular text-[10px] uppercase text-[var(--axiom-ink-secondary)]">
                        Budget Breach Threshold
                      </div>
                      <div className="mt-0.5 font-mono-tabular text-white">
                        {evalSel.thresholdAnalysis.budgetBreachThresholdLabel}
                      </div>
                    </div>
                    <div>
                      <div className="font-mono-tabular text-[10px] uppercase text-[var(--axiom-ink-secondary)]">
                        Evidence Invalidation
                      </div>
                      <div className="mt-0.5 text-white/90">
                        {evalSel.thresholdAnalysis.evidenceInvalidationCondition}
                      </div>
                    </div>
                  </div>
                  <p className="border-t border-white/10 pt-2 text-[11px] text-[var(--axiom-ink-secondary)]">
                    {evalSel.thresholdAnalysis.modelBasisLabel}
                  </p>
                </div>
              )}
            </section>

            {/* Recovery Alternatives */}
            <section
              aria-label="Recovery alternatives"
              className="rounded-[6px] border border-white/12 bg-[#0B0E11]/78 p-4 backdrop-blur-md lg:col-span-6"
            >
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-white/10 pb-2.5">
                <h2 className="font-display text-sm font-semibold text-white">
                  Recovery Alternatives
                </h2>
                <span className="rounded-[2px] border border-white/15 bg-black/50 px-1.5 py-0.5 font-mono-tabular text-[9px] text-[var(--axiom-warn)]">
                  Simulated · Never Auto-Executed
                </span>
              </div>

              <div className="mt-3 space-y-2.5">
                {evalSel.recoveryAlternatives.map((rec) => (
                  <div
                    key={rec.id}
                    className="space-y-1.5 rounded-[4px] border border-white/10 bg-black/45 p-3 text-xs"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-medium text-white">{rec.title}</span>
                      <span className="font-mono-tabular text-[10px] text-[#AFDDFF]">
                        {rec.status}
                      </span>
                    </div>
                    <div className="grid grid-cols-1 gap-1.5 text-[11px] sm:grid-cols-2">
                      <div>
                        <span className="text-[var(--axiom-ink-secondary)]">
                          Allocation:{" "}
                        </span>
                        <span className="text-white">
                          {rec.alternativeAllocation}
                        </span>
                      </div>
                      <div>
                        <span className="text-[var(--axiom-ink-secondary)]">
                          Buffer:{" "}
                        </span>
                        <span className="text-white">
                          {rec.additionalBufferLabel}
                        </span>
                      </div>
                      <div>
                        <span className="text-[var(--axiom-ink-secondary)]">
                          Route:{" "}
                        </span>
                        <span className="text-white">{rec.replacementRoute}</span>
                      </div>
                      <div>
                        <span className="text-[var(--axiom-ink-secondary)]">
                          Remaining Gap:{" "}
                        </span>
                        <span className="font-mono-tabular text-white">
                          {rec.remainingGapLabel} ({rec.remainingDeadlineLabel})
                        </span>
                      </div>
                    </div>
                    <div className="text-[11px] text-[var(--axiom-warn)]">
                      Authorization: {rec.requiredAuthorization}
                    </div>
                  </div>
                ))}
              </div>
            </section>
          </div>
        ) : (
          <section
            aria-label="Recovery standby"
            className="flex items-center gap-2 rounded-[6px] border border-white/12 bg-[#0B0E11]/78 px-4 py-3 text-xs text-[var(--axiom-ink-secondary)] backdrop-blur-md"
          >
            <Clock className="h-3.5 w-3.5 shrink-0 text-[#AFDDFF]" />
            <span>
              Reverse stress-testing and Objective-Level Recovery recommendations remain pending until strategy simulation completes.
            </span>
          </section>
        )}

        {/* 7. Evidence, Assumptions & Limitations (Collapsed by Default) */}
        <section
          aria-label="Evidence and assumptions"
          className="rounded-[6px] border border-white/12 bg-[#0B0E11]/78 backdrop-blur-md"
        >
          <button
            type="button"
            aria-expanded={detailsOpen}
            onClick={() => setDetailsOpen((v) => !v)}
            className="flex w-full items-center justify-between gap-2 px-4 py-3 text-left text-xs transition-colors hover:bg-white/[0.02]"
          >
            <div className="flex items-center gap-2">
              <AlertTriangle className="h-3.5 w-3.5 text-[var(--axiom-warn)]" />
              <span className="font-medium text-white">
                Details: Simulation Inputs, Evidence &amp; Model Limitations
              </span>
            </div>
            <span className="inline-flex items-center gap-1 font-manrope text-[11px] font-medium text-[#AFDDFF]">
              {detailsOpen ? "Hide Details" : "Show Details"}
              {detailsOpen ? (
                <ChevronUp className="h-3.5 w-3.5" />
              ) : (
                <ChevronDown className="h-3.5 w-3.5" />
              )}
            </span>
          </button>

          {detailsOpen && (
            <div className="grid grid-cols-1 gap-3 border-t border-white/10 bg-black/35 p-4 text-xs md:grid-cols-2">
              <div>
                <div className="font-mono-tabular text-[10px] uppercase text-[var(--axiom-ink-secondary)]">
                  Simulation Inputs &amp; Timestamps
                </div>
                <div className="mt-1 space-y-0.5 font-mono-tabular text-[11px] text-white/85">
                  <div>
                    Preset: {conditions.preset} · Delay: +
                    {conditions.crossChainDelaySec}s · Slippage:{" "}
                    {conditions.swapSlippageBps} bps
                  </div>
                  <div>
                    Liquidity Cut: -{conditions.liquidityReductionPct}% · Cost
                    Delta: +{conditions.executionCostIncreasePct}%
                  </div>
                  <div>
                    Workspace Timestamp: {workspace.updatedAt}
                    {lastSimAtIso ? ` · Last Sim: ${lastSimAtIso}` : ""}
                  </div>
                </div>
              </div>

              <div>
                <div className="font-mono-tabular text-[10px] uppercase text-[var(--axiom-ink-secondary)]">
                  Verification &amp; Evidence Refs
                </div>
                <div className="mt-1 text-[11px] text-white/85">
                  <div>
                    Status:{" "}
                    {model.engineAvailable
                      ? "Simulated Model Only (No blockchain-fork or live protocol testing performed)"
                      : "Unverified (Simulation engine offline)"}
                  </div>
                  <div className="mt-0.5 font-mono-tabular text-[var(--axiom-ink-secondary)]">
                    Refs:{" "}
                    {model.evidenceRefs.length > 0
                      ? model.evidenceRefs.join(", ")
                      : "None"}
                  </div>
                </div>
              </div>

              <div>
                <div className="font-mono-tabular text-[10px] uppercase text-[var(--axiom-ink-secondary)]">
                  Financial Assumptions
                </div>
                <ul className="mt-1 list-disc space-y-0.5 pl-4 text-[11px] text-white/85">
                  {model.assumptions.map((item) => (
                    <li key={item}>{item}</li>
                  ))}
                </ul>
              </div>

              <div>
                <div className="font-mono-tabular text-[10px] uppercase text-[var(--axiom-ink-secondary)]">
                  Model Limitations
                </div>
                <ul className="mt-1 list-disc space-y-0.5 pl-4 text-[11px] text-white/85">
                  {model.limitations.map((item) => (
                    <li key={item}>{item}</li>
                  ))}
                </ul>
              </div>
            </div>
          )}
        </section>

        {/* 8. Contextual Actions */}
        <section
          aria-label="Contextual actions"
          className="flex flex-wrap items-center justify-between gap-2 rounded-[6px] border border-white/12 bg-[#0B0E11]/78 px-4 py-3 backdrop-blur-md"
        >
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={!model.engineAvailable || !evalSel}
              onClick={runSimulation}
              className="inline-flex min-h-[34px] items-center gap-1.5 rounded-[4px] border border-white/15 bg-black/55 px-3 font-manrope text-xs font-medium text-white transition-colors hover:border-[#AFDDFF]/60 hover:text-[#AFDDFF] disabled:opacity-45"
            >
              <Play className="h-3.5 w-3.5" />
              Run Simulation
            </button>
            <button
              type="button"
              disabled={!model.engineAvailable}
              onClick={resetParameters}
              className="inline-flex min-h-[34px] items-center gap-1.5 rounded-[4px] border border-white/15 bg-black/55 px-3 font-manrope text-xs font-medium text-white transition-colors hover:border-[#AFDDFF]/60 hover:text-[#AFDDFF] disabled:opacity-45"
            >
              <RotateCcw className="h-3.5 w-3.5" />
              Reset Parameters
            </button>
            {model.evaluations.length > 0 && (
              <button
                type="button"
                onClick={() =>
                  document
                    .getElementById("stress-comparison")
                    ?.scrollIntoView({ behavior: "smooth", block: "nearest" })
                }
                className="inline-flex min-h-[34px] items-center gap-1.5 rounded-[4px] border border-white/15 bg-black/55 px-3 font-manrope text-xs font-medium text-white transition-colors hover:border-[#AFDDFF]/60 hover:text-[#AFDDFF]"
              >
                <Layers className="h-3.5 w-3.5" />
                Compare Strategies
              </button>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <Link
              href="/app/intelligence/evidence"
              className="inline-flex min-h-[34px] items-center gap-1.5 rounded-[4px] border border-white/15 bg-black/55 px-3 font-manrope text-xs font-medium text-white transition-colors hover:border-[#AFDDFF]/60 hover:text-[#AFDDFF]"
            >
              <FileSearch className="h-3.5 w-3.5" />
              View Evidence
            </Link>
            <Link
              href={`/app/intelligence/strategies${objQuery}`}
              className="inline-flex min-h-[34px] items-center gap-1.5 rounded-[4px] bg-[#AFDDFF] px-3 font-manrope text-xs font-medium text-black transition-colors hover:bg-[#c8e8ff]"
            >
              <ArrowLeft className="h-3.5 w-3.5" />
              Return to Strategy Lab
            </Link>
          </div>
        </section>
      </div>
    </PageContainer>
  );
}
