"use client";

import { HederaDefiStatus } from "@/components/execution/SwapPanel";
import { WorldModelPanel } from "@/components/execution/WorldModelPanel";
import { MonitoringStatus } from "@/components/monitoring/MonitoringStatus";
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type FormEvent,
} from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import * as Tabs from "@radix-ui/react-tabs";
import {
  AlertTriangle,
  ArrowRight,
  ChevronDown,
  ChevronUp,
  Cpu,
  FileSearch,
  History,
  Info,
  Loader2,
  Lock,
  MessageSquare,
  Plus,
  RotateCcw,
  Send,
  ShieldAlert,
  ShieldCheck,
  X,
} from "lucide-react";
import { PageContainer } from "@/components/app-shell/PageScaffold";
import { useWallets } from "@/components/providers/WalletProvider";
import { SECTION_TABS } from "@/lib/app-navigation";
import {
  buildDemoObjectiveReply,
  buildIntelligenceWorkspaceModel,
  DEMO_PROMPT_SUGGESTIONS,
  type AgentMessage,
  type TimelineNodeStatus,
} from "@/lib/intelligence-workspace";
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
  OBJECTIVE_STATUS_LABELS,
} from "@/lib/treasury-overview";
import {
  getAllStoredProvidersSnapshot,
  getRevokedProviderIdentities,
  subscribeTrustStore,
  type StoredTrustProvider,
} from "@/lib/trust-center";
import { CompactErrorBanner, CompactLoadingSkeleton } from "@/components/ui/StatePanels";
import { useServerTreasury } from "@/lib/use-server-treasury";
import { AgentRunPanel } from "@/components/intelligence/AgentRunPanel";
import { ExecutionLifecyclePanel } from "@/components/execution/ExecutionLifecyclePanel";
import { IntelligenceDecisionPanel } from "@/components/intelligence/IntelligenceDecisionPanel";
import { evaluateWorkspaceObjectiveIntelligence } from "@/lib/workspace-api";
import {
  getActiveWorkspaceSnapshot,
  subscribeWorkspaceStore,
} from "@/lib/workspace-storage";
import type { TreasuryWorkspace } from "@/types/onboarding";

const ZERO = BigInt(0);
const EMPTY_OBJECTIVES: StoredFinancialObjective[] = [];
const EMPTY_PROVIDERS: StoredTrustProvider[] = [];

const TIMELINE_DOT: Record<TimelineNodeStatus, string> = {
  completed: "border-[var(--axiom-accent)] bg-[var(--axiom-accent)]",
  active: "border-[#AFDDFF] bg-[#AFDDFF]",
  pending: "border-white/30 bg-transparent",
  blocked: "border-[var(--axiom-warn)] bg-[var(--axiom-warn)]/40",
  failed: "border-[var(--axiom-danger)] bg-[var(--axiom-danger)]",
};

const STANDBY_STAGES = [
  "Anticipate",
  "Investigate",
  "Construct",
  "Challenge",
  "Verify",
  "Execute",
  "Recover",
  "Evaluate",
];

export function AgentIntelligenceWorkspace() {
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

  const server = useServerTreasury(workspace);
  const [selectedObjectiveId, setSelectedObjectiveId] = useState<string | null>(
    null
  );
  const [contextTab, setContextTab] = useState<
    "decision" | "strategies" | "evidence" | "execution"
  >("decision");
  const [showEvsiDetails, setShowEvsiDetails] = useState(false);

  // Per-objective conversation thread history + loading/retry state
  const [threadsByKey, setThreadsByKey] = useState<Record<string, AgentMessage[]>>(
    {}
  );
  const [draftInput, setDraftInput] = useState("");
  const [isResponding, setIsResponding] = useState(false);
  const [chatError, setChatError] = useState<{
    message: string;
    lastQuestion: string;
  } | null>(null);
  const pendingTimerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (pendingTimerRef.current !== null) {
        window.clearTimeout(pendingTimerRef.current);
      }
    };
  }, []);

  const effectiveWorkspace = server.isGenuine ? (server.workspace ?? workspace) : workspace;
  const activeHederaInspection = server.isGenuine ? server.hederaInspection : null;
  const activeUnichainInspection = server.isGenuine ? server.unichainInspection : null;
  const effectiveObjectives = server.isGenuine ? server.objectives : storedObjectives;

  const model = useMemo(() => {
    if (!effectiveWorkspace) return null;
    return buildIntelligenceWorkspaceModel({
      workspace: effectiveWorkspace,
      wallets,
      hederaInspection: activeHederaInspection,
      unichainInspection: activeUnichainInspection,
      selectedObjectiveId: selectedObjectiveId ?? urlObjectiveId,
      storedObjectives: effectiveObjectives,
      trustRevokedIdentities: getRevokedProviderIdentities(
        effectiveWorkspace,
        storedProviders
      ),
    });
  }, [
    activeHederaInspection,
    activeUnichainInspection,
    effectiveObjectives,
    effectiveWorkspace,
    selectedObjectiveId,
    storedProviders,
    urlObjectiveId,
    wallets,
  ]);

  const cancelPendingReply = useCallback(() => {
    if (pendingTimerRef.current !== null) {
      window.clearTimeout(pendingTimerRef.current);
      pendingTimerRef.current = null;
    }
    setIsResponding(false);
  }, []);

  const submitQuestion = useCallback(
    (rawQuestion: string) => {
      if (!workspace || !model) return;
      const trimmed = rawQuestion.trim();
      if (!trimmed || isResponding) return;

      const threadKey = `${workspace.id}:${model.selectedObjective?.id ?? "live"}`;
      const userMsg: AgentMessage = {
        id: `usr-${Date.now()}`,
        role: "user",
        objectiveId: model.selectedObjective?.id ?? null,
        timestampIso: new Date().toISOString(),
        content: trimmed,
        simulated: model.isDemo,
      };

      setChatError(null);
      setDraftInput("");

      if (!model.isDemo || !model.selectedObjective) {
        setThreadsByKey((prev) => ({
          ...prev,
          [threadKey]: [...(prev[threadKey] ?? model.initialMessages), userMsg],
        }));
        if (server.isGenuine && server.serverId && model.selectedObjective) {
          setIsResponding(true);
          const targetObjId = model.selectedObjective.id;
          const srvId = server.serverId;
          void evaluateWorkspaceObjectiveIntelligence(srvId, {
            objectiveId: targetObjId,
            persist: true,
          }).then((res) => {
            setIsResponding(false);
            if ("error" in res) {
              setChatError({
                message: res.error.message,
                lastQuestion: trimmed,
              });
              return;
            }
            const d = res.data.decision;
            const agentMsg: AgentMessage = {
              id: `agt-${Date.now()}`,
              role: "agent",
              objectiveId: targetObjId,
              timestampIso: new Date().toISOString(),
              simulated: false,
              content: `[${d.status.toUpperCase()} · ${d.interpretation.interpretationMode}] ${d.selectedTradeoffReason} | Pareto options: ${d.searchResult.paretoSet.length}/${d.searchResult.candidates.length} · Debate findings: ${d.debateAndProof.findings.length} · Execution eligible: ${d.executionEligible ? "yes (requires approval)" : "no"}.`,
            };
            setThreadsByKey((prev) => ({
              ...prev,
              [threadKey]: [...(prev[threadKey] ?? model.initialMessages), agentMsg],
            }));
          });
          return;
        }
        setChatError({
          message:
            "Select an active server-backed objective and authenticate to invoke the Core Intelligence Engine.",
          lastQuestion: trimmed,
        });
        return;
      }

      setThreadsByKey((prev) => ({
        ...prev,
        [threadKey]: [...(prev[threadKey] ?? model.initialMessages), userMsg],
      }));
      setIsResponding(true);

      const targetObj = model.selectedObjective;
      const avail = model.availableSettlementUsdcMicro ?? ZERO;
      const gap = model.remainingShortfallMicro ?? ZERO;

      pendingTimerRef.current = window.setTimeout(() => {
        pendingTimerRef.current = null;
        const replyData = buildDemoObjectiveReply({
          question: trimmed,
          objective: targetObj,
          shortfallMicro: gap,
          availableMicro: avail,
          workspace,
        });
        const agentMsg: AgentMessage = {
          ...replyData,
          id: `agt-${Date.now()}`,
          timestampIso: new Date().toISOString(),
        };
        setThreadsByKey((prev) => ({
          ...prev,
          [threadKey]: [...(prev[threadKey] ?? model.initialMessages), agentMsg],
        }));
        setIsResponding(false);
      }, 280);
    },
    [isResponding, model, server.isGenuine, server.serverId, workspace]
  );

  if (!workspace || !model) return null;

  const hederaNet = HEDERA_NETWORKS[workspace.environment];
  const threadKey = `${workspace.id}:${model.selectedObjective?.id ?? "live"}`;
  const messages = threadsByKey[threadKey] ?? model.initialMessages;

  const hederaLoading = !model.isDemo && model.hederaStatus === "loading";
  const hederaFailed =
    !model.isDemo &&
    (model.hederaStatus === "error" || model.hederaStatus === "unavailable");

  const availableDisplay = hederaLoading
    ? "Querying..."
    : model.availableSettlementUsdcMicro !== null
      ? `${formatMicroUsd(model.availableSettlementUsdcMicro)} USDC${
          model.availableNativeHbarLabel ? ` · ${model.availableNativeHbarLabel}` : ""
        }`
      : model.availableNativeHbarLabel ?? "Unavailable";

  const handleFormSubmit = (e: FormEvent) => {
    e.preventDefault();
    submitQuestion(draftInput);
  };

  return (
    <PageContainer layout="intelligence">
      <div className="space-y-5">
        {/* 1. Header + Contextual Intelligence Section Tabs */}
        <div className="border-b border-white/10 pb-5">
          <div className="flex flex-col justify-between gap-4 lg:flex-row lg:items-end">
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2 font-mono-tabular text-[11px]">
                <span className="text-[#AFDDFF]">[ INTELLIGENCE // AGENT ]</span>
                <span className="text-white/30">·</span>
                <span className="font-medium text-white">{workspace.name}</span>
                <span
                  className={`rounded-[3px] border px-1.5 py-0.5 text-[10px] ${
                    model.isDemo
                      ? "border-[var(--axiom-warn)]/40 bg-[var(--axiom-warn-dim)] text-[var(--axiom-warn)]"
                      : "border-white/15 bg-black/50 text-[#AFDDFF]"
                  }`}
                >
                  {model.isDemo
                    ? "SIMULATION"
                    : hederaNet.name.toUpperCase()}
                </span>
                <span
                  className={`rounded-[3px] border px-1.5 py-0.5 text-[10px] ${
                    model.agentAvailability === "simulated_preview"
                      ? "border-[var(--axiom-warn)]/40 bg-[var(--axiom-warn-dim)] text-[var(--axiom-warn)]"
                      : "border-white/15 bg-black/60 text-white/75"
                  }`}
                >
                  {model.agentAvailability === "simulated_preview"
                    ? "SIMULATED PREVIEW"
                    : "AGENT BACKEND OFFLINE"}
                </span>
              </div>
              <h1 className="mt-1.5 font-graphik text-2xl tracking-tight text-white sm:text-[28px]">
                Intelligence Workspace
              </h1>
            </div>

            <div className="flex shrink-0 flex-wrap items-center gap-2.5">
              {/* Objective Selector */}
              <div className="flex items-center gap-1.5">
                <label htmlFor="objective-selector" className="sr-only">
                  Select financial objective
                </label>
                <select
                  id="objective-selector"
                  disabled={model.objectives.length === 0}
                  value={model.selectedObjective?.id ?? ""}
                  onChange={(e) => {
                    cancelPendingReply();
                    setChatError(null);
                    setSelectedObjectiveId(e.target.value || null);
                  }}
                  className="min-h-[38px] max-w-[230px] rounded-[4px] border border-white/15 bg-black/60 px-2.5 font-manrope text-xs text-white focus:border-[#AFDDFF] disabled:cursor-not-allowed disabled:opacity-55"
                >
                  {model.objectives.length === 0 ? (
                    <option value="">No objectives available</option>
                  ) : (
                    model.objectives.map((obj) => (
                      <option key={obj.id} value={obj.id}>
                        {obj.name}
                      </option>
                    ))
                  )}
                </select>
              </div>

              <Link
                href="/app/activity"
                className="inline-flex min-h-[38px] items-center gap-1.5 rounded-[4px] border border-white/15 bg-black/50 px-3 font-manrope text-xs font-medium text-white transition-colors hover:border-[#AFDDFF]/60 hover:text-[#AFDDFF]"
              >
                <History className="h-3.5 w-3.5" />
                History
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

          <nav
            aria-label="Intelligence sections"
            className="mt-4 -mb-[21px] flex items-center gap-1 overflow-x-auto pb-px"
          >
            {SECTION_TABS.intelligence.map((tab) => {
              const active = tab.href === "/app/intelligence";
              const href =
                model.selectedObjective &&
                (tab.href === "/app/intelligence/strategies" ||
                  tab.href === "/app/intelligence/digital-twin")
                  ? `${tab.href}?objective=${encodeURIComponent(
                      model.selectedObjective.id
                    )}`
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

        {server.isGenuine && server.status === "loading" && (
          <CompactLoadingSkeleton rows={3} label="Loading persisted objectives and treasury state..." />
        )}

        {server.isGenuine && (server.status === "unauthorized" || server.status === "error") && (
          <CompactErrorBanner
            title={
              server.status === "unauthorized"
                ? "Workspace authentication required"
                : "Unable to load persisted workspace data"
            }
            message={server.error ?? "Server request failed."}
            onRetry={() => void server.reload()}
            actionLabel={server.status === "unauthorized" ? "Sign in / Import" : undefined}
            actionHref={server.status === "unauthorized" ? "/onboarding" : undefined}
          />
        )}

        {server.isGenuine && server.serverId && <MonitoringStatus workspaceId={server.serverId} />}
        {server.isGenuine && server.serverId && <HederaDefiStatus workspaceId={server.serverId} />}
        {server.isGenuine && server.serverId && (
          <WorldModelPanel workspaceId={server.serverId} objectiveId={model.selectedObjective?.id} focus="intelligence" />
        )}
        {server.isGenuine && server.serverId && (
          <IntelligenceDecisionPanel workspaceId={server.serverId} objectiveId={model.selectedObjective?.id} focus="intelligence" />
        )}

        {server.isGenuine && server.serverId && model.selectedObjective && (
          <AgentRunPanel workspaceId={server.serverId} objectiveId={model.selectedObjective.id} />
        )}
        {server.isGenuine && server.serverId && (
          <ExecutionLifecyclePanel workspaceId={server.serverId} objectiveId={model.selectedObjective?.id} focus="intelligence" compact />
        )}

        {/* 2. Persistent Objective Context Panel */}
        <section
          aria-label="Financial objective context"
          className="rounded-[6px] border border-white/12 bg-[#0B0E11]/80 p-4 backdrop-blur-md"
        >
          {model.selectedObjective ? (
            <div className="space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-display text-sm font-semibold text-white">
                      {model.selectedObjective.name}
                    </span>
                    <code className="rounded-[3px] border border-white/12 bg-black/50 px-1.5 py-0.5 font-mono-tabular text-[10px] text-white/70">
                      {model.selectedObjective.id}
                    </code>
                    {model.isDemo && (
                      <span className="rounded-[2px] border border-[var(--axiom-warn)]/40 bg-[var(--axiom-warn-dim)] px-1.5 py-0.5 font-mono-tabular text-[10px] text-[var(--axiom-warn)]">
                        SIMULATED
                      </span>
                    )}
                  </div>
                </div>
                <span className="rounded-[3px] border border-[#AFDDFF]/40 bg-[#AFDDFF]/10 px-2.5 py-1 font-mono-tabular text-[11px] font-medium text-[#AFDDFF]">
                  {OBJECTIVE_STATUS_LABELS[model.selectedObjective.status]}
                </span>
              </div>

              <div className="grid grid-cols-2 gap-3 border-t border-white/10 pt-3 font-mono-tabular text-xs sm:grid-cols-3 lg:grid-cols-6">
                <div>
                  <div className="text-[10px] text-[var(--axiom-ink-secondary)]">
                    REQUIRED SETTLEMENT
                  </div>
                  <div className="mt-0.5 font-semibold text-white">
                    {formatObjectiveAmount(model.selectedObjective)}
                  </div>
                </div>
                <div>
                  <div className="text-[10px] text-[var(--axiom-ink-secondary)]">
                    DESTINATION
                  </div>
                  <div className="mt-0.5 text-white">
                    {model.selectedObjective.targetNetwork}
                  </div>
                </div>
                <div>
                  <div className="text-[10px] text-[var(--axiom-ink-secondary)]">
                    ELIGIBLE HEDERA
                  </div>
                  <div className="mt-0.5 font-semibold text-[#AFDDFF]">
                    {availableDisplay}
                  </div>
                </div>
                <div>
                  <div className="text-[10px] text-[var(--axiom-ink-secondary)]">
                    SHORTFALL
                  </div>
                  <div
                    className={`mt-0.5 font-semibold ${
                      model.remainingShortfallMicro !== null &&
                      model.remainingShortfallMicro > ZERO
                        ? "text-[var(--axiom-warn)]"
                        : "text-[var(--axiom-accent)]"
                    }`}
                  >
                    {model.remainingShortfallMicro !== null
                      ? formatObjectiveAmount({
                          amountMicro: model.remainingShortfallMicro,
                          asset: model.selectedObjective.asset,
                        })
                      : "Unknown"}
                  </div>
                </div>
                <div>
                  <div className="text-[10px] text-[var(--axiom-ink-secondary)]">
                    DEADLINE
                  </div>
                  <div className="mt-0.5 text-white">
                    {formatObjectiveDeadline(model.selectedObjective.deadlineIso)}
                  </div>
                </div>
                <div>
                  <div className="text-[10px] text-[var(--axiom-ink-secondary)]">
                    SPEND CAP
                  </div>
                  <div className="mt-0.5 text-white">
                    {workspace.policy.maxPerOperationUsdc} USDC/op
                  </div>
                </div>
              </div>
            </div>
          ) : (
            <div className="flex flex-col justify-between gap-4 sm:flex-row sm:items-center">
              <div className="space-y-1">
                <div className="flex items-center gap-2 font-display text-sm font-semibold text-white">
                  <Info className="h-4 w-4 text-[#AFDDFF]" />
                  <span>No financial objectives created yet</span>
                </div>
                <p className="text-xs text-[var(--axiom-ink-secondary)]">
                  Hedera settlement liquidity ({workspace.settlementAccountId}):{" "}
                  <strong className={hederaFailed ? "text-[var(--axiom-danger)]" : "text-white"}>
                    {availableDisplay}
                  </strong>
                  {model.availableSettlementUsdcMicro === ZERO &&
                    (model.availableHederaHbarTinybars ?? ZERO) > ZERO &&
                    " (HBAR held natively; swappable to USDC via SaucerSwap V1)"}
                  {model.externalUnichainUsdcMicro !== null &&
                    ` · External Unichain sourcing: ${formatMicroUsd(model.externalUnichainUsdcMicro)} (not counted toward Hedera completion)`}
                </p>
              </div>
              <Link
                href="/app/intelligence/objectives/new"
                className="inline-flex shrink-0 items-center gap-1.5 rounded-[4px] bg-[#AFDDFF] px-3.5 py-2 font-manrope text-xs font-medium text-black hover:bg-[#c8e8ff]"
              >
                <Plus className="h-3.5 w-3.5" />
                New Objective
              </Link>
            </div>
          )}
        </section>

        {/* 3. Main Intelligence Split (Adaptive Desktop -> Stacked Mobile) */}
        <div className="grid grid-cols-1 gap-5 xl:grid-cols-12">
          {/* Primary Column: Conversation + Investigation Timeline */}
          <div className="space-y-5 xl:col-span-7">
            {/* Agent Interaction Interface */}
            <section
              aria-label="Objective intelligence conversation"
              className="flex flex-col rounded-[6px] border border-white/12 bg-[#0B0E11]/78 backdrop-blur-md"
            >
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-white/10 px-4 py-3">
                <div className="flex items-center gap-2">
                  <MessageSquare className="h-4 w-4 text-[#AFDDFF]" />
                  <h2 className="font-display text-sm font-semibold text-white">
                    Objective Reasoning Thread
                  </h2>
                </div>
                <span className="font-mono-tabular text-[10px] text-[var(--axiom-ink-secondary)]">
                  {model.isDemo
                    ? "DETERMINISTIC DEMO MODE"
                    : "READ-ONLY / BACKEND PENDING"}
                </span>
              </div>

              {/* Objective-Centric Prompt Chips */}
              <div className="flex flex-wrap gap-1.5 border-b border-white/10 bg-black/30 px-4 py-2.5">
                {DEMO_PROMPT_SUGGESTIONS.map((prompt) => (
                  <button
                    key={prompt}
                    type="button"
                    disabled={!model.isDemo || isResponding}
                    onClick={() => submitQuestion(prompt)}
                    className="rounded-[3px] border border-white/12 bg-black/50 px-2.5 py-1 text-left font-manrope text-[11px] text-white/80 transition-colors hover:border-[#AFDDFF]/55 hover:text-[#AFDDFF] disabled:cursor-not-allowed disabled:opacity-45"
                  >
                    {prompt}
                  </button>
                ))}
              </div>

              {/* Message Feed */}
              <div className="max-h-[340px] space-y-3 overflow-y-auto px-4 py-4">
                {messages.map((msg) => (
                  <div
                    key={msg.id}
                    className={`rounded-[5px] border p-3 text-xs ${
                      msg.role === "user"
                        ? "ml-6 border-[#AFDDFF]/30 bg-[#AFDDFF]/10 text-white"
                        : msg.role === "system"
                          ? "border-white/12 bg-black/50 text-[var(--axiom-ink-secondary)]"
                          : "mr-4 border-white/12 bg-black/60 text-white/90"
                    }`}
                  >
                    <div className="mb-1 flex items-center justify-between gap-2 font-mono-tabular text-[10px]">
                      <span className="font-semibold text-[#AFDDFF]">
                        {msg.role === "user"
                          ? "OPERATOR"
                          : msg.role === "system"
                            ? "WORKSPACE STATUS"
                            : "AXIOM SUMMARY"}
                      </span>
                      {msg.simulated && (
                        <span className="text-[var(--axiom-warn)]">
                          SIMULATED
                        </span>
                      )}
                    </div>
                    <p className="leading-relaxed">{msg.content}</p>
                    {msg.evidenceRefs && msg.evidenceRefs.length > 0 && (
                      <div className="mt-2 flex flex-wrap gap-1.5">
                        {msg.evidenceRefs.map((ref) => (
                          <button
                            key={ref}
                            type="button"
                            onClick={() => setContextTab("evidence")}
                            className="rounded-[2px] border border-white/15 bg-black/50 px-1.5 py-0.5 font-mono-tabular text-[10px] text-[#AFDDFF] hover:border-[#AFDDFF]/60"
                          >
                            Evidence: {ref}
                          </button>
                        ))}
                      </div>
                    )}
                    {msg.action && (
                      <Link
                        href={msg.action.href}
                        className="mt-2 inline-flex items-center gap-1 font-manrope text-[11px] font-medium text-[#AFDDFF] hover:underline"
                      >
                        {msg.action.label}
                        <ArrowRight className="h-3 w-3" />
                      </Link>
                    )}
                  </div>
                ))}

                {isResponding && (
                  <div className="mr-4 flex items-center justify-between gap-3 rounded-[5px] border border-white/12 bg-black/50 px-3 py-2.5 text-xs text-[#AFDDFF]">
                    <span className="inline-flex items-center gap-2">
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      Preparing deterministic simulation response...
                    </span>
                    <button
                      type="button"
                      onClick={cancelPendingReply}
                      className="inline-flex items-center gap-1 text-[11px] text-white/75 hover:text-white"
                    >
                      <X className="h-3 w-3" />
                      Cancel
                    </button>
                  </div>
                )}

                {chatError && (
                  <div className="rounded-[5px] border border-[var(--axiom-danger)]/40 bg-[var(--axiom-danger-dim)] p-3 text-xs">
                    <div className="flex items-center gap-1.5 font-medium text-[var(--axiom-danger)]">
                      <ShieldAlert className="h-3.5 w-3.5" />
                      Agent query unavailable
                    </div>
                    <p className="mt-1 text-white/80">{chatError.message}</p>
                    <div className="mt-2 flex items-center gap-2">
                      <button
                        type="button"
                        onClick={() => submitQuestion(chatError.lastQuestion)}
                        className="inline-flex items-center gap-1 rounded-[3px] border border-white/20 bg-black/60 px-2 py-1 text-[11px] text-white"
                      >
                        <RotateCcw className="h-3 w-3" />
                        Retry
                      </button>
                      <button
                        type="button"
                        onClick={() => setChatError(null)}
                        className="text-[11px] text-white/65 hover:text-white"
                      >
                        Dismiss
                      </button>
                    </div>
                  </div>
                )}
              </div>

              {/* Message Composer */}
              <form
                onSubmit={handleFormSubmit}
                className="flex items-center gap-2 border-t border-white/10 bg-black/40 p-3"
              >
                <input
                  type="text"
                  value={draftInput}
                  disabled={!model.isDemo || isResponding}
                  onChange={(e) => setDraftInput(e.target.value)}
                  placeholder={
                    model.isDemo
                      ? "Ask about strategy choice, delays, recovery, or constraints..."
                      : "Agent backend offline in Phase 03.04 — use Objective selector / Demo mode"
                  }
                  aria-label="Ask objective question"
                  className="min-h-[38px] min-w-0 flex-1 rounded-[4px] border border-white/12 bg-black/60 px-3 font-manrope text-xs text-white placeholder:text-white/40 focus:border-[#AFDDFF] focus:outline-none disabled:cursor-not-allowed disabled:opacity-60"
                />
                <button
                  type="submit"
                  disabled={!model.isDemo || isResponding || !draftInput.trim()}
                  className="inline-flex min-h-[38px] shrink-0 items-center gap-1.5 rounded-[4px] bg-[#AFDDFF] px-3.5 font-manrope text-xs font-medium text-black transition-colors hover:bg-[#c8e8ff] disabled:cursor-not-allowed disabled:opacity-45"
                >
                  <Send className="h-3.5 w-3.5" />
                  <span className="hidden sm:inline">Ask</span>
                </button>
              </form>
            </section>

            {/* Investigation & Decision Lifecycle Timeline */}
            <section
              aria-label="Investigation and decision timeline"
              className="rounded-[6px] border border-white/12 bg-[#0B0E11]/78 p-4 backdrop-blur-md sm:p-5"
            >
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-white/10 pb-3">
                <div>
                  <h2 className="font-display text-sm font-semibold text-white">
                    Investigation &amp; Decision Timeline
                  </h2>
                  <p className="text-xs text-[var(--axiom-ink-secondary)]">
                    Structured lifecycle across Anticipate, Investigate, Construct, Challenge, Verify, Execute, Recover, Evaluate
                  </p>
                </div>
              </div>

              {model.timeline.length === 0 ? (
                <div className="mt-4 space-y-3">
                  <div className="flex flex-wrap gap-1.5">
                    {STANDBY_STAGES.map((stage) => (
                      <span
                        key={stage}
                        className="rounded-[3px] border border-white/12 bg-black/45 px-2.5 py-1 font-mono-tabular text-[11px] text-white/60"
                      >
                        {stage} · Pending
                      </span>
                    ))}
                  </div>
                  <p className="text-xs text-[var(--axiom-ink-secondary)]">
                    No active investigation events exist for this live workspace yet.
                  </p>
                </div>
              ) : (
                <ol className="mt-4 space-y-3 border-l border-white/12 pl-4">
                  {model.timeline.map((ev) => (
                    <li key={ev.id} className="relative">
                      <span
                        aria-hidden="true"
                        className={`absolute -left-[21px] top-1.5 h-2.5 w-2.5 rounded-full border ${TIMELINE_DOT[ev.status]}`}
                      />
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="font-mono-tabular text-[10px] font-semibold uppercase tracking-wider text-[#AFDDFF]">
                            {ev.stageLabel}
                          </span>
                          <span className="font-display text-xs font-semibold text-white">
                            {ev.title}
                          </span>
                        </div>
                        <span className="font-mono-tabular text-[10px] uppercase text-[var(--axiom-ink-secondary)]">
                          {ev.status}
                        </span>
                      </div>
                      <p className="mt-1 text-xs text-[var(--axiom-ink-secondary)]">
                        {ev.description}
                      </p>
                      <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
                        {ev.modules.map((mod) => (
                          <span
                            key={mod}
                            className="rounded-[2px] border border-white/10 bg-black/50 px-1.5 py-0.5 font-mono-tabular text-[9px] text-white/65"
                          >
                            {mod}
                          </span>
                        ))}
                      </div>
                    </li>
                  ))}
                </ol>
              )}
            </section>
          </div>

          {/* Secondary Contextual Column: 4 Tabs + Financial Authorization */}
          <div className="space-y-5 xl:col-span-5">
            {/* 4 Contextual Intelligence Panels */}
            <Tabs.Root
              value={contextTab}
              onValueChange={(v) =>
                setContextTab(
                  v as "decision" | "strategies" | "evidence" | "execution"
                )
              }
              className="rounded-[6px] border border-white/12 bg-[#0B0E11]/78 backdrop-blur-md"
            >
              <Tabs.List
                aria-label="Contextual intelligence panels"
                className="grid grid-cols-4 border-b border-white/10 bg-black/40 p-1"
              >
                {(
                  [
                    ["decision", "Decision"],
                    ["strategies", "Strategies"],
                    ["evidence", "Evidence"],
                    ["execution", "Execution"],
                  ] as const
                ).map(([val, label]) => (
                  <Tabs.Trigger
                    key={val}
                    value={val}
                    className={`rounded-[4px] py-2 font-manrope text-xs font-medium transition-colors ${
                      contextTab === val
                        ? "bg-[#AFDDFF] text-black"
                        : "text-white/70 hover:text-white"
                    }`}
                  >
                    {label}
                  </Tabs.Trigger>
                ))}
              </Tabs.List>

              {/* DECISION TAB */}
              <Tabs.Content value="decision" className="space-y-4 p-4">
                {model.decision ? (
                  <>
                    <div className="flex items-start justify-between gap-2">
                      <div>
                        <div className="font-mono-tabular text-[10px] text-[#AFDDFF]">
                          SELECTED STRATEGY {model.decision.isEstimate ? "· ESTIMATE" : ""}
                        </div>
                        <h3 className="mt-1 font-display text-sm font-semibold text-white">
                          {model.decision.strategyName}
                        </h3>
                      </div>
                      <span className="rounded-[3px] border border-[var(--axiom-warn)]/40 bg-[var(--axiom-warn-dim)] px-2 py-0.5 font-mono-tabular text-[10px] text-[var(--axiom-warn)]">
                        {model.decision.verificationStatus.toUpperCase()}
                      </span>
                    </div>

                    <p className="text-xs leading-relaxed text-[var(--axiom-ink-secondary)]">
                      {model.decision.justification}
                    </p>

                    <div className="grid grid-cols-2 gap-2.5 font-mono-tabular text-xs">
                      <div className="rounded-[4px] border border-white/10 bg-black/45 p-2.5">
                        <div className="text-[10px] text-[var(--axiom-ink-secondary)]">
                          EST. COST
                        </div>
                        <div className="mt-0.5 text-white">
                          {model.decision.estimatedCostLabel}
                        </div>
                      </div>
                      <div className="rounded-[4px] border border-white/10 bg-black/45 p-2.5">
                        <div className="text-[10px] text-[var(--axiom-ink-secondary)]">
                          EST. DELIVERY
                        </div>
                        <div className="mt-0.5 text-white">
                          {model.decision.estimatedDeliveryLabel}
                        </div>
                      </div>
                    </div>

                    <div className="rounded-[4px] border border-[var(--axiom-warn)]/35 bg-[var(--axiom-warn-dim)] p-2.5 text-xs">
                      <div className="font-mono-tabular text-[10px] font-semibold text-[var(--axiom-warn)]">
                        KEY UNCERTAINTY
                      </div>
                      <p className="mt-1 text-white/85">
                        {model.decision.uncertainty}
                      </p>
                    </div>

                    <div>
                      <div className="font-mono-tabular text-[10px] text-[var(--axiom-ink-secondary)]">
                        INVALIDATION CONDITIONS
                      </div>
                      <ul className="mt-1.5 space-y-1 text-xs text-white/80">
                        {model.decision.invalidationConditions.map((cond) => (
                          <li key={cond} className="flex items-start gap-1.5">
                            <span className="mt-1.5 h-1 w-1 shrink-0 rounded-full bg-[#AFDDFF]" />
                            <span>{cond}</span>
                          </li>
                        ))}
                      </ul>
                    </div>

                    {/* Expandable EVSI Information Acquisition Drawer */}
                    {model.acquisitions.length > 0 && (
                      <div className="border-t border-white/10 pt-3">
                        <button
                          type="button"
                          onClick={() => setShowEvsiDetails((s) => !s)}
                          className="flex w-full items-center justify-between text-left font-mono-tabular text-[11px] text-[#AFDDFF]"
                        >
                          <span>INFORMATION ACQUISITION (EVSI SCHEMA)</span>
                          {showEvsiDetails ? (
                            <ChevronUp className="h-3.5 w-3.5" />
                          ) : (
                            <ChevronDown className="h-3.5 w-3.5" />
                          )}
                        </button>
                        {showEvsiDetails &&
                          model.acquisitions.map((acq) => (
                            <div
                              key={acq.id}
                              className="mt-2 space-y-1.5 rounded-[4px] border border-white/10 bg-black/45 p-3 text-xs"
                            >
                              <div className="font-semibold text-white">
                                Gap: {acq.informationGap}
                              </div>
                              <div className="font-mono-tabular text-[11px] text-[var(--axiom-ink-secondary)]">
                                Provider: {acq.proposedProvider}
                              </div>
                              <div className="font-mono-tabular text-[11px] text-white/85">
                                Cost: {acq.purchaseCostUsdc} · Value:{" "}
                                {acq.expectedValueUsdc}
                              </div>
                              <div className="font-mono-tabular text-[10px] text-[#AFDDFF]">
                                Budget ceiling: {acq.remainingBudgetUsdc} · Not asset
                                execution
                              </div>
                            </div>
                          ))}
                      </div>
                    )}
                  </>
                ) : (
                  <div className="space-y-3 py-4 text-center">
                    <Cpu className="mx-auto h-5 w-5 text-[#AFDDFF]/70" />
                    <div className="font-display text-sm font-semibold text-white">
                      No decision summary available
                    </div>
                    <p className="text-xs text-[var(--axiom-ink-secondary)]">
                      Decision synthesis requires an active financial objective
                      and connected reasoning backend. Intelligence budget
                      ceiling: {workspace.policy.maxIntelligenceBudgetUsdc} USDC.
                    </p>
                  </div>
                )}
              </Tabs.Content>

              {/* STRATEGIES TAB */}
              <Tabs.Content value="strategies" className="space-y-3 p-4">
                {model.strategies.map((strat) => (
                  <div
                    key={strat.id}
                    className="rounded-[4px] border border-white/10 bg-black/45 p-3 text-xs"
                  >
                    <div className="flex items-start justify-between gap-2">
                      <span className="font-display font-semibold text-white">
                        {strat.label}
                      </span>
                      <span className="shrink-0 rounded-[2px] border border-white/15 px-1.5 py-0.5 font-mono-tabular text-[10px] uppercase text-[#AFDDFF]">
                        {strat.status}
                      </span>
                    </div>
                    <div className="mt-1.5 font-mono-tabular text-[11px] text-white/80">
                      Cost: {strat.estimatedCostLabel} · Time:{" "}
                      {strat.estimatedTimeLabel}
                    </div>
                    <div className="mt-1 text-[11px] text-[var(--axiom-ink-secondary)]">
                      {strat.constraints.join(" · ")}
                    </div>
                  </div>
                ))}
                <Link
                  href={
                    model.selectedObjective
                      ? `/app/intelligence/strategies?objective=${encodeURIComponent(
                          model.selectedObjective.id
                        )}`
                      : "/app/intelligence/strategies"
                  }
                  className="inline-flex items-center gap-1 font-manrope text-xs font-medium text-[#AFDDFF] hover:underline"
                >
                  Open Strategy Lab
                  <ArrowRight className="h-3 w-3" />
                </Link>
              </Tabs.Content>

              {/* EVIDENCE TAB */}
              <Tabs.Content value="evidence" className="space-y-3 p-4">
                {model.evidence.length === 0 ? (
                  <div className="py-4 text-center text-xs text-[var(--axiom-ink-secondary)]">
                    No evidence records collected yet.
                  </div>
                ) : (
                  model.evidence.map((ev) => (
                    <div
                      key={ev.id}
                      className="rounded-[4px] border border-white/10 bg-black/45 p-3 text-xs"
                    >
                      <div className="flex items-start justify-between gap-2">
                        <div className="flex items-center gap-1.5 font-display font-semibold text-white">
                          <FileSearch className="h-3.5 w-3.5 text-[#AFDDFF]" />
                          <span>{ev.source}</span>
                        </div>
                        <span className="rounded-[2px] border border-white/15 px-1.5 py-0.5 font-mono-tabular text-[10px] uppercase text-[#AFDDFF]">
                          {ev.verificationStatus}
                        </span>
                      </div>
                      <div className="mt-1 truncate font-mono-tabular text-[11px] text-white/75">
                        Provider: {ev.providerIdentity} · ENS: {ev.ensStatus}
                      </div>
                      <div className="mt-1 text-[11px] text-[var(--axiom-ink-secondary)]">
                        {ev.applicability} ({ev.freshnessLabel})
                      </div>
                    </div>
                  ))
                )}

                <div className="flex flex-wrap items-center justify-between gap-2 border-t border-white/10 pt-2.5 text-xs">
                  <Link
                    href="/app/intelligence/evidence"
                    className="inline-flex items-center gap-1 text-[#AFDDFF] hover:underline"
                  >
                    Evidence Explorer
                    <ArrowRight className="h-3 w-3" />
                  </Link>
                  <Link
                    href="/app/trust"
                    className="inline-flex items-center gap-1 text-white/75 hover:text-[#AFDDFF]"
                  >
                    Trust Center
                    <ArrowRight className="h-3 w-3" />
                  </Link>
                </div>
              </Tabs.Content>

              {/* EXECUTION TAB */}
              <Tabs.Content value="execution" className="space-y-3 p-4 text-xs">
                <div className="rounded-[4px] border border-white/10 bg-black/45 p-3">
                  <div className="flex items-center justify-between font-mono-tabular">
                    <span className="text-[10px] text-[var(--axiom-ink-secondary)]">
                      EXECUTION LIFECYCLE
                    </span>
                    <span className="text-[11px] font-semibold uppercase text-[#AFDDFF]">
                      {model.execution.status.replace(/_/g, " ")}
                    </span>
                  </div>
                  <div className="mt-2 space-y-1 text-[11px] text-[var(--axiom-ink-secondary)]">
                    <div>
                      Capital location:{" "}
                      <span className="font-mono-tabular text-white">
                        {model.execution.committedCapitalLocation}
                      </span>
                    </div>
                    <div>
                      Destination settled:{" "}
                      <span className="font-mono-tabular text-white">
                        {model.execution.destinationSettled ? "Verified" : "No"}
                      </span>
                    </div>
                    <div>
                      Recovery state:{" "}
                      <span className="text-white/85">
                        {model.execution.recoveryStatus ?? "Standby"}
                      </span>
                    </div>
                    <div>
                      Tx / HCS references:{" "}
                      <span className="font-mono-tabular text-white/70">
                        {model.execution.txReferences.length > 0
                          ? model.execution.txReferences.join(", ")
                          : "None recorded"}
                      </span>
                    </div>
                  </div>
                </div>

                <Link
                  href={
                    model.selectedObjective
                      ? `/app/activity/execution?objective=${encodeURIComponent(
                          model.selectedObjective.id
                        )}`
                      : "/app/activity/execution"
                  }
                  className="inline-flex items-center gap-1 font-manrope text-xs font-medium text-[#AFDDFF] hover:underline"
                >
                  Open Execution Log
                  <ArrowRight className="h-3 w-3" />
                </Link>
              </Tabs.Content>
            </Tabs.Root>

            {/* 5. Financial Authorization & Policy Guardrails */}
            <section
              aria-label="Financial authorization and workspace policies"
              className="rounded-[6px] border border-white/12 bg-[#0B0E11]/78 p-4 backdrop-blur-md"
            >
              <div className="flex items-center justify-between gap-2 border-b border-white/10 pb-3">
                <div className="flex items-center gap-2">
                  <Lock className="h-4 w-4 text-[#AFDDFF]" />
                  <h2 className="font-display text-sm font-semibold text-white">
                    Financial Authorization
                  </h2>
                </div>
                <span className="font-mono-tabular text-[10px] text-[var(--axiom-accent)]">
                  NON-CUSTODIAL
                </span>
              </div>

              <div className="mt-3 grid grid-cols-2 gap-2.5 font-mono-tabular text-xs">
                <div className="rounded-[4px] border border-white/10 bg-black/45 p-2.5">
                  <div className="text-[10px] text-[var(--axiom-ink-secondary)]">
                    PER-OP / DAILY CAP
                  </div>
                  <div className="mt-0.5 text-white">
                    {workspace.policy.maxPerOperationUsdc} /{" "}
                    {workspace.policy.maxDailySpendUsdc} USDC
                  </div>
                </div>
                <div className="rounded-[4px] border border-white/10 bg-black/45 p-2.5">
                  <div className="text-[10px] text-[var(--axiom-ink-secondary)]">
                    INTEL BUDGET
                  </div>
                  <div className="mt-0.5 text-white">
                    {workspace.policy.maxIntelligenceBudgetUsdc} USDC
                  </div>
                </div>
                <div className="rounded-[4px] border border-white/10 bg-black/45 p-2.5">
                  <div className="text-[10px] text-[var(--axiom-ink-secondary)]">
                    ALLOWED NETWORKS
                  </div>
                  <div className="mt-0.5 truncate text-white">
                    {workspace.policy.allowedExecutionNetworks.join(", ")}
                  </div>
                </div>
                <div className="rounded-[4px] border border-white/10 bg-black/45 p-2.5">
                  <div className="text-[10px] text-[var(--axiom-ink-secondary)]">
                    HUMAN APPROVAL
                  </div>
                  <div className="mt-0.5 text-white">
                    {workspace.policy.requireHumanApproval ? "Required" : "Policy"}
                  </div>
                </div>
              </div>

              <div className="mt-3 rounded-[4px] border border-white/10 bg-black/45 p-3 text-xs">
                <div className="flex items-start gap-2">
                  {model.authorizationRequest ? (
                    <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[var(--axiom-warn)]" />
                  ) : (
                    <ShieldCheck className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[#AFDDFF]" />
                  )}
                  <div className="space-y-1">
                    <div className="font-medium text-white">
                      {model.authorizationRequest
                        ? model.authorizationRequest.proposedAction
                        : "No pending execution authorization requests"}
                    </div>
                    <p className="text-[11px] text-[var(--axiom-ink-secondary)]">
                      {model.authorizationRequest
                        ? model.authorizationRequest.unavailableReason
                        : "Connecting a wallet establishes read-only identity only and does not delegate signing authority."}
                    </p>
                  </div>
                </div>
              </div>
            </section>
          </div>
        </div>
      </div>
    </PageContainer>
  );
}
