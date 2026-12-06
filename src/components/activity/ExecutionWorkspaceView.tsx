"use client";

import { AgentRunPanel } from "@/components/intelligence/AgentRunPanel";
import { ExecutionLifecyclePanel } from "@/components/execution/ExecutionLifecyclePanel";
import { IntelligenceDecisionPanel } from "@/components/intelligence/IntelligenceDecisionPanel";
import { SwapPanel } from "@/components/execution/SwapPanel";
import { CrossChainAndUniswapPanel } from "@/components/execution/Web3InfraPanels";
import {
  useCallback,
  useMemo,
  useState,
  useSyncExternalStore,
} from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import {
  AlertTriangle,
  ArrowRight,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Clock,
  Cpu,
  FileSearch,
  Lock,
  ShieldAlert,
  ShieldCheck,
} from "lucide-react";
import { PageContainer } from "@/components/app-shell/PageScaffold";
import { useWallets } from "@/components/providers/WalletProvider";
import { CompactEmptyState, CompactErrorBanner, CompactLoadingSkeleton } from "@/components/ui/StatePanels";
import { StatusPill, TechnicalDisclosure } from "@/components/ui/TechnicalDisclosure";
import { SECTION_TABS } from "@/lib/app-navigation";
import {
  buildExecutionModel,
  type ExecutionStepStatus,
} from "@/lib/execution-model";
import {
  getAllObjectivesSnapshot,
  subscribeObjectivesStore,
  type StoredFinancialObjective,
} from "@/lib/objectives";
import { useServerTreasury } from "@/lib/use-server-treasury";
import {
  getActiveWorkspaceSnapshot,
  subscribeWorkspaceStore,
} from "@/lib/workspace-storage";
import type { TreasuryWorkspace } from "@/types/onboarding";

const EMPTY_OBJECTIVES: StoredFinancialObjective[] = [];

const STEP_BADGE: Record<ExecutionStepStatus, string> = {
  Pending: "border-white/15 bg-black/50 text-white/75",
  "Awaiting authorization":
    "border-[var(--axiom-warn)]/40 bg-[var(--axiom-warn-dim)] text-[var(--axiom-warn)]",
  Submitted: "border-[#AFDDFF]/45 bg-[#AFDDFF]/12 text-[#AFDDFF]",
  Confirmed:
    "border-[var(--axiom-success)]/35 bg-[var(--axiom-success-dim)] text-[var(--axiom-success)]",
  "In transit": "border-[#AFDDFF]/45 bg-[#AFDDFF]/12 text-[#AFDDFF]",
  Settled:
    "border-[var(--axiom-success)]/45 bg-[var(--axiom-success-dim)] text-[var(--axiom-success)]",
  Failed:
    "border-[var(--axiom-danger)]/45 bg-[var(--axiom-danger-dim)] text-[var(--axiom-danger)]",
  Recovering:
    "border-[var(--axiom-warn)]/45 bg-[var(--axiom-warn-dim)] text-[var(--axiom-warn)]",
  Unknown: "border-white/15 bg-white/5 text-white/60",
};

const NODE_TONE: Record<
  "source" | "dex" | "transfer" | "destination",
  string
> = {
  source: "border-white/15 bg-black/55",
  dex: "border-[#AFDDFF]/30 bg-black/55",
  transfer: "border-[var(--axiom-warn)]/35 bg-[var(--axiom-warn-dim)]/30",
  destination: "border-[var(--axiom-accent-border)] bg-black/55",
};

export function ExecutionWorkspaceView() {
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
  const [expandedStepId, setExpandedStepId] = useState<string | null>(null);
  const [recoveryOpen, setRecoveryOpen] = useState(false);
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
    return buildExecutionModel({
      workspace: effectiveWorkspace,
      wallets,
      hederaInspection: activeHedera,
      unichainInspection: activeUnichain,
      selectedObjectiveId: overrideObjectiveId ?? urlObjectiveId,
      selectedStrategyId: overrideStrategyId ?? urlStrategyId,
      storedObjectives: effectiveObjectives,
    });
  }, [
    activeHedera,
    activeUnichain,
    effectiveObjectives,
    effectiveWorkspace,
    overrideObjectiveId,
    overrideStrategyId,
    urlObjectiveId,
    urlStrategyId,
    wallets,
  ]);

  if (workspace === undefined) {
    return (
      <PageContainer layout="table">
        <CompactLoadingSkeleton
          rows={4}
          label="Loading execution workspace..."
        />
      </PageContainer>
    );
  }

  if (!workspace || !model) return null;

  const objQuery = model.selectedObjective
    ? `?objective=${encodeURIComponent(model.selectedObjective.id)}`
    : "";

  const m = model.metrics;

  return (
    <PageContainer layout="table">
      <div className="space-y-4">
        {/* 1. Page Header + Contextual Activity Navigation */}
        <div className="border-b border-white/10 pb-4">
          <div className="flex flex-col justify-between gap-3 lg:flex-row lg:items-end">
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2.5">
                <h1 className="font-graphik text-2xl tracking-tight text-white sm:text-[28px]">
                  Execution
                </h1>
                <StatusPill tone={model.isDemo ? "warn" : "ice"}>
                  {model.statusLabel}
                </StatusPill>
              </div>
              <p className="mt-1 text-sm text-[var(--axiom-ink-secondary)]">
                Authorize verified routes, monitor confirmation, and track independent settlement verification.
              </p>
            </div>

            <div className="flex shrink-0 flex-wrap items-center gap-2">
              <label htmlFor="exec-objective-select" className="sr-only">
                Select financial objective
              </label>
              <select
                id="exec-objective-select"
                disabled={model.objectives.length === 0}
                value={model.selectedObjective?.id ?? ""}
                onChange={(e) => {
                  setOverrideObjectiveId(e.target.value || null);
                  setOverrideStrategyId(null);
                  setExpandedStepId(null);
                }}
                className="min-h-[36px] max-w-[220px] rounded-[4px] border border-white/15 bg-black/60 px-2.5 font-manrope text-xs text-white focus:border-[#AFDDFF] disabled:opacity-55"
              >
                {model.objectives.length === 0 ? (
                  <option value="">No objectives selected</option>
                ) : (
                  model.objectives.map((obj) => (
                    <option key={obj.id} value={obj.id}>
                      {obj.name}
                    </option>
                  ))
                )}
              </select>

              {model.candidates.length > 0 && (
                <>
                  <label htmlFor="exec-strategy-select" className="sr-only">
                    Select strategy path
                  </label>
                  <select
                    id="exec-strategy-select"
                    value={model.selectedStrategy?.id ?? ""}
                    onChange={(e) =>
                      setOverrideStrategyId(e.target.value || null)
                    }
                    className="min-h-[36px] max-w-[220px] rounded-[4px] border border-white/15 bg-black/60 px-2.5 font-manrope text-xs text-white focus:border-[#AFDDFF]"
                  >
                    {model.candidates.map((c) => (
                      <option key={c.id} value={c.id}>
                        {c.name}
                      </option>
                    ))}
                  </select>
                </>
              )}

              <Link
                href={`/app/intelligence/strategies${objQuery}`}
                className="inline-flex min-h-[36px] items-center gap-1.5 rounded-[4px] border border-white/15 bg-black/55 px-3 font-manrope text-xs font-medium text-white hover:border-[#AFDDFF]/60 hover:text-[#AFDDFF]"
              >
                Strategy Lab
                <ArrowRight className="h-3.5 w-3.5" />
              </Link>
            </div>
          </div>

          <nav
            aria-label="Activity sections"
            className="mt-4 -mb-[17px] flex items-center gap-1 overflow-x-auto pb-px"
          >
            {SECTION_TABS.activity.map((tab) => {
              const active = tab.href === "/app/activity/execution";
              return (
                <Link
                  key={tab.href}
                  href={tab.href}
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
                  : "Unable to load persisted workspace"
              }
              message={server.error ?? "Server check failed."}
              onRetry={() => void server.reload()}
              actionLabel={server.status === "unauthorized" ? "Sign in / Import" : undefined}
              actionHref={server.status === "unauthorized" ? "/onboarding" : undefined}
            />
          )}

        {/* Clear 4-Stage Execution Lifecycle Banner */}
        <section
          aria-label="Execution lifecycle stages"
          className="rounded-[8px] border border-white/12 bg-[#0B0E11]/78 p-4 backdrop-blur-md"
        >
          <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
            <h2 className="font-display text-sm font-semibold text-white">
              Settlement Verification Lifecycle
            </h2>
            {effectiveWorkspace?.environment === "testnet" && (
              <StatusPill tone="warn">
                Testnet: Hedera-local routes active · Mainnet USDT0 bridge unsupported
              </StatusPill>
            )}
          </div>
          <ol className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-4">
            {[
              {
                label: "1. Submitted",
                active: model.timeline.some((s) =>
                  ["Submitted", "Confirmed", "Settled"].includes(s.status)
                ),
                done: model.timeline.some((s) =>
                  ["Confirmed", "Settled"].includes(s.status)
                ),
              },
              {
                label: "2. Confirmed",
                active: model.timeline.some((s) =>
                  ["Confirmed", "Settled"].includes(s.status)
                ),
                done: model.timeline.some((s) => s.status === "Settled"),
              },
              {
                label: "3. Independently Verified Settlement",
                active: Boolean(model.settlementRecord.completed),
                done: Boolean(model.settlementRecord.completed),
              },
              {
                label: "4. HCS Audit",
                active: Boolean(model.settlementRecord.hcsAuditRef),
                done: Boolean(model.settlementRecord.hcsAuditRef),
              },
            ].map((stage) => (
              <li
                key={stage.label}
                className={`flex items-center gap-2 rounded-[6px] border px-3 py-2.5 text-xs ${
                  stage.done
                    ? "border-[var(--axiom-success)]/35 bg-[var(--axiom-success-dim)]/40 text-white"
                    : stage.active
                      ? "border-[#AFDDFF]/40 bg-[#AFDDFF]/10 text-[#AFDDFF]"
                      : "border-white/10 bg-black/35 text-[var(--axiom-ink-secondary)]"
                }`}
              >
                {stage.done ? (
                  <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-[var(--axiom-success)]" />
                ) : stage.active ? (
                  <Clock className="h-3.5 w-3.5 shrink-0 text-[#AFDDFF]" />
                ) : (
                  <span className="h-2 w-2 shrink-0 rounded-full bg-white/25" />
                )}
                <span className="font-medium">{stage.label}</span>
              </li>
            ))}
          </ol>
        </section>

        {server.isGenuine && server.serverId && (
          <ExecutionLifecyclePanel
            workspaceId={server.serverId}
            objectiveId={model.selectedObjective?.id}
            focus="execution"
            onUpdated={() => {
              void server.refreshBalances();
              void server.reload();
            }}
          />
        )}
        {server.isGenuine && server.serverId && server.summary && model.selectedObjective && (
          <SwapPanel
            workspaceId={server.serverId}
            objectiveId={model.selectedObjective.id}
            wallets={server.summary.wallets}
            onSettled={() => {
              void server.refreshBalances();
              void server.reload();
            }}
          />
        )}
        {server.isGenuine && server.serverId && model.selectedObjective && (
          <CrossChainAndUniswapPanel workspaceId={server.serverId} objectiveId={model.selectedObjective.id} />
        )}

        {/* Live Network Failure Banner */}
        {!model.isDemo &&
          server.status === "ready" &&
          (activeHedera?.status === "error" ||
            activeUnichain?.status === "error") && (
            <CompactErrorBanner
              title="Execution telemetry unavailable"
              message="Live Hedera Mirror or Unichain RPC query failed."
              technicalDetail={
                [activeHedera?.error, activeUnichain?.error]
                  .filter(Boolean)
                  .join(" · ") || null
              }
              onRetry={isRetryingLive ? undefined : () => void refreshLive()}
            />
          )}

        {/* 2. Settlement Metrics */}
        <section
          aria-label="Settlement metrics"
          className="grid grid-cols-2 gap-3 rounded-[6px] border border-white/12 bg-[#0B0E11]/78 px-4 py-3 backdrop-blur-md sm:grid-cols-3 lg:grid-cols-6"
        >
          <div>
            <div className="font-mono-tabular text-[10px] uppercase text-[var(--axiom-ink-secondary)]">
              Required Settlement
            </div>
            <div className="mt-0.5 font-mono-tabular text-sm font-medium text-white">
              {m.requiredSettlementLabel}
            </div>
          </div>
          <div>
            <div className="font-mono-tabular text-[10px] uppercase text-[var(--axiom-ink-secondary)]">
              Verified Hedera Balance
            </div>
            <div className="mt-0.5 font-mono-tabular text-sm font-medium text-[#AFDDFF]">
              {liveLoading ? "Querying..." : m.verifiedSettlementLabel}
            </div>
          </div>
          <div>
            <div className="font-mono-tabular text-[10px] uppercase text-[var(--axiom-ink-secondary)]">
              Remaining Shortfall
            </div>
            <div className="mt-0.5 font-mono-tabular text-sm font-medium text-white">
              {liveLoading ? "Querying..." : m.shortfallLabel}
            </div>
          </div>
          <div>
            <div className="font-mono-tabular text-[10px] uppercase text-[var(--axiom-ink-secondary)]">
              Committed Capital
            </div>
            <div className="mt-0.5 font-mono-tabular text-xs font-medium text-white">
              {m.committedCapitalLabel}
            </div>
          </div>
          <div>
            <div className="font-mono-tabular text-[10px] uppercase text-[var(--axiom-ink-secondary)]">
              Execution Budget
            </div>
            <div className="mt-0.5 font-mono-tabular text-xs font-medium text-white">
              {m.remainingExecutionBudgetLabel}
            </div>
          </div>
          <div>
            <div className="font-mono-tabular text-[10px] uppercase text-[var(--axiom-ink-secondary)]">
              Deadline
            </div>
            <div className="mt-0.5 text-xs font-medium text-white">
              {m.deadlineLabel}
            </div>
          </div>
        </section>

        {/* 3. Strategy Execution Summary + Source-to-Destination Capital Flow */}
        <section
          aria-label="Strategy execution and capital flow"
          className="space-y-3 rounded-[6px] border border-white/12 bg-[#0B0E11]/78 p-4 backdrop-blur-md"
        >
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-white/10 pb-2.5">
            <div>
              <h2 className="font-display text-sm font-semibold text-white">
                {model.selectedStrategy
                  ? model.selectedStrategy.name
                  : "Execution Path & Capital Flow"}
              </h2>
              <p className="text-[11px] text-[var(--axiom-ink-secondary)]">
                {model.selectedStrategy
                  ? `${model.selectedStrategy.fundingSource} · Est. Cost ${model.selectedStrategy.estimatedCostLabel} · Est. Delivery ${model.selectedStrategy.estimatedDeliveryLabel}`
                  : "Live cross-chain execution engine is offline in Phase 03.09."}
              </p>
            </div>
            <span className="rounded-[3px] border border-white/15 bg-black/50 px-2 py-0.5 font-mono-tabular text-[10px] text-[var(--axiom-warn)]">
              {model.selectedStrategy
                ? model.selectedStrategy.authorizationLabel
                : "Execution Backend Offline"}
            </span>
          </div>

          {/* Horizontal Capital Flow Steps */}
          <div className="flex flex-col gap-2 lg:flex-row lg:items-stretch">
            {model.capitalFlow.nodes.map((node, idx) => (
              <div
                key={node.id}
                className="flex flex-1 flex-col gap-2 lg:flex-row lg:items-center"
              >
                <div
                  className={`flex-1 rounded-[4px] border px-3 py-2.5 text-xs ${NODE_TONE[node.kind]}`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-medium text-white">{node.label}</span>
                    <span className="font-mono-tabular text-[10px] text-[#AFDDFF]">
                      {node.network}
                    </span>
                  </div>
                  <div className="mt-0.5 text-[11px] text-[var(--axiom-ink-secondary)]">
                    {node.role}
                  </div>
                  <div className="mt-1 font-mono-tabular text-[10px] text-white/75">
                    {node.statusNote}
                  </div>
                </div>
                {idx < model.capitalFlow.nodes.length - 1 && (
                  <ArrowRight className="mx-auto hidden h-4 w-4 shrink-0 text-white/40 lg:block" />
                )}
              </div>
            ))}
          </div>

          <div className="flex items-start gap-2 rounded-[4px] border border-white/10 bg-black/45 px-3 py-2 text-[11px] text-[var(--axiom-ink-secondary)]">
            <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[var(--axiom-warn)]" />
            <span>{model.capitalFlow.routeDisclaimer}</span>
          </div>
        </section>

        {/* 4. Execution Timeline with Expandable Operation Details */}
        <section
          aria-label="Execution timeline"
          className="rounded-[6px] border border-white/12 bg-[#0B0E11]/78 p-4 backdrop-blur-md"
        >
          <div className="mb-3 flex flex-wrap items-center justify-between gap-2 border-b border-white/10 pb-2.5">
            <h2 className="font-display text-sm font-semibold text-white">
              Execution Timeline
            </h2>
            <span className="font-mono-tabular text-[11px] text-[var(--axiom-ink-secondary)]">
              Click any step to inspect verified tx / settlement state
            </span>
          </div>

          {liveLoading || isRetryingLive ? (
            <CompactLoadingSkeleton
              rows={3}
              label="Retrieving live settlement state..."
            />
          ) : model.timeline.length === 0 ? (
            <CompactEmptyState
              icon={<Cpu className="h-4 w-4 text-[#AFDDFF]" />}
              message="Select or create a financial objective to view execution steps."
              actionLabel="Create Objective"
              actionHref="/app/intelligence/objectives/new"
            />
          ) : (
            <div className="space-y-2">
              {model.timeline.map((step, index) => {
                const open = expandedStepId === step.id;
                return (
                  <div
                    key={step.id}
                    className="rounded-[4px] border border-white/10 bg-black/45"
                  >
                    <button
                      type="button"
                      aria-expanded={open}
                      onClick={() =>
                        setExpandedStepId(open ? null : step.id)
                      }
                      className="flex w-full items-center justify-between gap-3 px-3 py-2.5 text-left text-xs transition-colors hover:bg-white/[0.02]"
                    >
                      <div className="flex min-w-0 items-center gap-2.5">
                        <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full border border-white/15 bg-black/60 font-mono-tabular text-[10px] text-white/80">
                          {index + 1}
                        </span>
                        <div className="min-w-0">
                          <div className="font-medium text-white">
                            {step.title}
                          </div>
                          <div className="truncate text-[11px] text-[var(--axiom-ink-secondary)]">
                            {step.summary}
                          </div>
                        </div>
                      </div>
                      <div className="flex shrink-0 items-center gap-2">
                        <span
                          className={`rounded-[3px] border px-1.5 py-0.5 font-mono-tabular text-[10px] ${STEP_BADGE[step.status]}`}
                        >
                          {step.status}
                        </span>
                        {open ? (
                          <ChevronUp className="h-3.5 w-3.5 text-white/60" />
                        ) : (
                          <ChevronDown className="h-3.5 w-3.5 text-white/60" />
                        )}
                      </div>
                    </button>

                    {open && (
                      <div className="grid grid-cols-2 gap-3 border-t border-white/10 bg-black/35 px-3 py-2.5 text-[11px] sm:grid-cols-3 lg:grid-cols-6">
                        <div>
                          <div className="font-mono-tabular text-[10px] uppercase text-[var(--axiom-ink-secondary)]">
                            Route
                          </div>
                          <div className="mt-0.5 text-white">
                            {step.details.sourceNetwork} →{" "}
                            {step.details.destinationNetwork}
                          </div>
                        </div>
                        <div>
                          <div className="font-mono-tabular text-[10px] uppercase text-[var(--axiom-ink-secondary)]">
                            Asset &amp; Amount
                          </div>
                          <div className="mt-0.5 font-mono-tabular text-white">
                            {step.details.assetAndAmount}
                          </div>
                        </div>
                        <div>
                          <div className="font-mono-tabular text-[10px] uppercase text-[var(--axiom-ink-secondary)]">
                            Transaction ID
                          </div>
                          <div className="mt-0.5 font-mono-tabular text-white/75">
                            {step.details.transactionId ?? "Unsubmitted"}
                          </div>
                        </div>
                        <div>
                          <div className="font-mono-tabular text-[10px] uppercase text-[var(--axiom-ink-secondary)]">
                            Timestamp
                          </div>
                          <div className="mt-0.5 font-mono-tabular text-white/75">
                            {step.details.submittedAt ?? "—"}
                          </div>
                        </div>
                        <div>
                          <div className="font-mono-tabular text-[10px] uppercase text-[var(--axiom-ink-secondary)]">
                            Confirmation
                          </div>
                          <div className="mt-0.5 text-white/85">
                            {step.details.confirmationStatus}
                          </div>
                        </div>
                        <div>
                          <div className="font-mono-tabular text-[10px] uppercase text-[var(--axiom-ink-secondary)]">
                            Actual Cost
                          </div>
                          <div className="mt-0.5 font-mono-tabular text-white/75">
                            {step.details.actualCostLabel ?? "Unknown"}
                          </div>
                        </div>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </section>

        {/* 5. Financial Authorization + Estimated vs Actual Cost Tracking */}
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-12">
          <section
            aria-label="Financial authorization and policy"
            className="space-y-3 rounded-[6px] border border-white/12 bg-[#0B0E11]/78 p-4 backdrop-blur-md lg:col-span-6"
          >
            <div className="flex items-center justify-between gap-2 border-b border-white/10 pb-2.5">
              <div className="flex items-center gap-2">
                <Lock className="h-4 w-4 text-[#AFDDFF]" />
                <h2 className="font-display text-sm font-semibold text-white">
                  Financial Authorization
                </h2>
              </div>
              <span className="rounded-[2px] border border-white/15 bg-black/50 px-1.5 py-0.5 font-mono-tabular text-[10px] text-[#AFDDFF]">
                NON-CUSTODIAL
              </span>
            </div>

            <dl className="space-y-2 text-xs">
              <div className="flex justify-between gap-2">
                <dt className="text-[var(--axiom-ink-secondary)]">
                  Approved Operations
                </dt>
                <dd className="font-mono-tabular text-white">
                  {model.authorization.approvedOperations.join(", ")}
                </dd>
              </div>
              <div className="flex justify-between gap-2">
                <dt className="text-[var(--axiom-ink-secondary)]">
                  Max Spending Cap
                </dt>
                <dd className="font-mono-tabular text-white">
                  {model.authorization.maxSpendLabel}
                </dd>
              </div>
              <div className="flex justify-between gap-2">
                <dt className="text-[var(--axiom-ink-secondary)]">
                  Destination Account
                </dt>
                <dd className="font-mono-tabular text-white">
                  {model.authorization.destinationAccountId}
                </dd>
              </div>
              <div className="flex justify-between gap-2">
                <dt className="text-[var(--axiom-ink-secondary)]">
                  Authorization Expiry
                </dt>
                <dd className="text-white">{model.authorization.expiryLabel}</dd>
              </div>
            </dl>

            <div className="space-y-1 border-t border-white/10 pt-2.5 text-[11px] text-[var(--axiom-ink-secondary)]">
              {model.authorization.restrictions.map((r) => (
                <div key={r} className="flex items-center gap-1.5">
                  <ShieldCheck className="h-3 w-3 shrink-0 text-[#AFDDFF]" />
                  <span>{r}</span>
                </div>
              ))}
            </div>

            <div className="rounded-[4px] border border-white/10 bg-black/45 px-3 py-2 text-[11px] text-white/85">
              {model.authorization.statusLabel}. Signing &amp; execution approvals await Phase 04+ backend wiring.
            </div>
          </section>

          <section
            aria-label="Financial cost tracking"
            className="space-y-3 rounded-[6px] border border-white/12 bg-[#0B0E11]/78 p-4 backdrop-blur-md lg:col-span-6"
          >
            <div className="flex items-center justify-between gap-2 border-b border-white/10 pb-2.5">
              <h2 className="font-display text-sm font-semibold text-white">
                Financial Cost Tracking
              </h2>
              <span className="font-mono-tabular text-[10px] text-[var(--axiom-ink-secondary)]">
                Estimated vs Actual
              </span>
            </div>

            <div className="overflow-x-auto">
              <table className="w-full border-collapse text-left text-xs">
                <thead>
                  <tr className="border-b border-white/10 font-mono-tabular text-[10px] uppercase text-[var(--axiom-ink-secondary)]">
                    <th className="py-2 font-medium">Cost Component</th>
                    <th className="py-2 text-right font-medium">Estimated</th>
                    <th className="py-2 text-right font-medium">Actual</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-white/8">
                  {model.costs.map((line) => (
                    <tr key={line.id}>
                      <td className="py-2 text-white">{line.label}</td>
                      <td className="py-2 text-right font-mono-tabular text-[var(--axiom-ink-secondary)]">
                        {line.estimatedLabel}
                      </td>
                      <td className="py-2 text-right font-mono-tabular text-white/85">
                        {line.actualLabel}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2 border-t border-white/10 pt-2.5 font-mono-tabular text-[11px] text-[var(--axiom-ink-secondary)]">
              <span>Exec Budget: {m.remainingExecutionBudgetLabel}</span>
              <span>Intel Budget: {m.remainingIntelBudgetLabel}</span>
            </div>
          </section>
        </div>

        {/* 6. Objective-Level Recovery + Settlement Verification Completion Record */}
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-12">
          <section
            aria-label="Objective-level recovery"
            className="rounded-[6px] border border-white/12 bg-[#0B0E11]/78 backdrop-blur-md lg:col-span-6"
          >
            <button
              type="button"
              aria-expanded={recoveryOpen}
              onClick={() => setRecoveryOpen((v) => !v)}
              className="flex w-full items-center justify-between gap-3 p-4 text-left hover:bg-white/[0.02]"
            >
              <div className="min-w-0">
                <div className="flex items-center gap-2">
                  <ShieldAlert className="h-4 w-4 shrink-0 text-[var(--axiom-warn)]" />
                  <span className="font-display text-sm font-semibold text-white">
                    Objective-Level Recovery
                  </span>
                </div>
                <p className="mt-0.5 truncate text-[11px] text-[var(--axiom-ink-secondary)]">
                  {model.recovery.guardNote}
                </p>
              </div>
              <span className="inline-flex shrink-0 items-center gap-1 font-manrope text-xs text-[#AFDDFF]">
                {recoveryOpen ? "Hide" : "Details"}
                {recoveryOpen ? (
                  <ChevronUp className="h-3.5 w-3.5" />
                ) : (
                  <ChevronDown className="h-3.5 w-3.5" />
                )}
              </span>
            </button>

            {recoveryOpen && (
              <div className="space-y-2 border-t border-white/10 bg-black/35 p-4 text-xs">
                <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                  <div>
                    <div className="font-mono-tabular text-[10px] uppercase text-[var(--axiom-ink-secondary)]">
                      Failed Operation
                    </div>
                    <div className="mt-0.5 text-white">
                      {model.recovery.failedOperation ?? "None"}
                    </div>
                  </div>
                  <div>
                    <div className="font-mono-tabular text-[10px] uppercase text-[var(--axiom-ink-secondary)]">
                      Committed Capital Location
                    </div>
                    <div className="mt-0.5 text-white">
                      {model.recovery.committedLocation}
                    </div>
                  </div>
                  <div>
                    <div className="font-mono-tabular text-[10px] uppercase text-[var(--axiom-ink-secondary)]">
                      Remaining Gap / Deadline
                    </div>
                    <div className="mt-0.5 font-mono-tabular text-white">
                      {model.recovery.remainingGapLabel} (
                      {model.recovery.remainingDeadlineLabel})
                    </div>
                  </div>
                  <div>
                    <div className="font-mono-tabular text-[10px] uppercase text-[var(--axiom-ink-secondary)]">
                      Authorization Guard
                    </div>
                    <div className="mt-0.5 text-[var(--axiom-warn)]">
                      {model.recovery.additionalAuthRequired}
                    </div>
                  </div>
                </div>
                <div className="border-t border-white/10 pt-2 text-[11px] text-white/85">
                  <strong>Proposed Recovery:</strong>{" "}
                  {model.recovery.proposedStrategy}
                </div>
              </div>
            )}
          </section>

          <section
            aria-label="Settlement verification record"
            className="space-y-3 rounded-[6px] border border-white/12 bg-[#0B0E11]/78 p-4 backdrop-blur-md lg:col-span-6"
          >
            <div className="flex items-center justify-between gap-2 border-b border-white/10 pb-2.5">
              <div className="flex items-center gap-2">
                {model.settlementRecord.completed ? (
                  <CheckCircle2 className="h-4 w-4 text-[var(--axiom-success)]" />
                ) : (
                  <Clock className="h-4 w-4 text-[#AFDDFF]" />
                )}
                <h2 className="font-display text-sm font-semibold text-white">
                  Settlement Verification
                </h2>
              </div>
              <span
                className={`rounded-[2px] border px-1.5 py-0.5 font-mono-tabular text-[10px] ${
                  model.settlementRecord.completed
                    ? "border-[var(--axiom-success)]/45 bg-[var(--axiom-success-dim)] text-[var(--axiom-success)]"
                    : "border-white/15 bg-black/50 text-white/75"
                }`}
              >
                {model.settlementRecord.completed
                  ? "Verified Settled"
                  : "Incomplete / Unverified"}
              </span>
            </div>

            <div className="grid grid-cols-2 gap-2.5 text-xs">
              <div>
                <div className="font-mono-tabular text-[10px] uppercase text-[var(--axiom-ink-secondary)]">
                  Target / Verified Hedera
                </div>
                <div className="mt-0.5 font-mono-tabular text-white">
                  {model.settlementRecord.targetBalanceLabel} /{" "}
                  {model.settlementRecord.verifiedBalanceLabel}
                </div>
              </div>
              <div>
                <div className="font-mono-tabular text-[10px] uppercase text-[var(--axiom-ink-secondary)]">
                  Destination
                </div>
                <div className="mt-0.5 font-mono-tabular text-white">
                  {model.settlementRecord.destinationAccountId} (
                  {model.settlementRecord.assetAndNetwork})
                </div>
              </div>
              <div>
                <div className="font-mono-tabular text-[10px] uppercase text-[var(--axiom-ink-secondary)]">
                  Actual Cost / Time
                </div>
                <div className="mt-0.5 text-white/85">
                  {model.settlementRecord.actualCostLabel} ·{" "}
                  {model.settlementRecord.completedAtLabel}
                </div>
              </div>
              <div>
                <div className="font-mono-tabular text-[10px] uppercase text-[var(--axiom-ink-secondary)]">
                  Tx / HCS Audit Refs
                </div>
                <div className="mt-0.5 font-mono-tabular text-white/75">
                  Tx:{" "}
                  {model.settlementRecord.txReferences.length > 0
                    ? model.settlementRecord.txReferences.join(", ")
                    : "None"}{" "}
                  · HCS: {model.settlementRecord.hcsAuditRef ?? "Not recorded"}
                </div>
              </div>
            </div>
          </section>
        </div>

        {/* Contextual Navigation */}
        <section
          aria-label="Contextual links"
          className="flex flex-wrap items-center justify-between gap-2 rounded-[8px] border border-white/12 bg-[#0B0E11]/78 px-4 py-3 text-xs backdrop-blur-md"
        >
          <span className="text-[var(--axiom-ink-secondary)]">
            Every transaction requires explicit authorization and independent destination settlement verification.
          </span>
          <div className="flex flex-wrap items-center gap-2">
            <Link
              href={`/app/intelligence${objQuery}`}
              className="rounded-[5px] border border-white/15 bg-black/55 px-3 py-1.5 font-manrope font-medium text-white hover:border-[#AFDDFF]/60 hover:text-[#AFDDFF]"
            >
              Intelligence
            </Link>
            <Link
              href="/app/treasury"
              className="rounded-[5px] border border-white/15 bg-black/55 px-3 py-1.5 font-manrope font-medium text-white hover:border-[#AFDDFF]/60 hover:text-[#AFDDFF]"
            >
              Treasury
            </Link>
            <Link
              href="/app/activity/audit"
              className="inline-flex items-center gap-1 rounded-[5px] border border-white/15 bg-black/55 px-3 py-1.5 font-manrope font-medium text-white hover:border-[#AFDDFF]/60 hover:text-[#AFDDFF]"
            >
              <FileSearch className="h-3.5 w-3.5" />
              HCS Audit
            </Link>
          </div>
        </section>

        {server.isGenuine && server.serverId && (
          <TechnicalDisclosure
            title="Advanced Technical Details"
            subtitle="Orchestration run tasks and verified decision proofs"
          >
            {model.selectedObjective && (
              <AgentRunPanel workspaceId={server.serverId} objectiveId={model.selectedObjective.id} compact />
            )}
            <IntelligenceDecisionPanel workspaceId={server.serverId} objectiveId={model.selectedObjective?.id} focus="execution" compact />
          </TechnicalDisclosure>
        )}
      </div>
    </PageContainer>
  );
}
