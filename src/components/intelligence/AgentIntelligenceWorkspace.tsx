"use client";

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
import { useRouter, useSearchParams } from "next/navigation";
import * as Tabs from "@radix-ui/react-tabs";
import {
  AlertTriangle,
  ArrowRight,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Circle,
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
  Sparkles,
  X,
  XCircle,
} from "lucide-react";
import { PageContainer } from "@/components/app-shell/PageScaffold";
import { ExecutionLifecyclePanel } from "@/components/execution/ExecutionLifecyclePanel";
import { HederaDefiStatus, SwapPanel } from "@/components/execution/SwapPanel";
import { WorldModelPanel } from "@/components/execution/WorldModelPanel";
import { AgentRunPanel } from "@/components/intelligence/AgentRunPanel";
import { IntelligenceDecisionPanel } from "@/components/intelligence/IntelligenceDecisionPanel";
import { MonitoringStatus } from "@/components/monitoring/MonitoringStatus";
import { useWallets } from "@/components/providers/WalletProvider";
import { CompactErrorBanner, CompactLoadingSkeleton } from "@/components/ui/StatePanels";
import {
  formatFriendlyErrorMessage,
  StatusPill,
  TechnicalDisclosure,
  toApproachableModuleName,
} from "@/components/ui/TechnicalDisclosure";
import { SECTION_TABS } from "@/lib/app-navigation";
import { INTELLIGENCE_MODULES } from "@/lib/axiom-data";
import {
  buildDemoObjectiveReply,
  buildIntelligenceWorkspaceModel,
  DEMO_PROMPT_SUGGESTIONS,
  type AgentMessage,
} from "@/lib/intelligence-workspace";
import {
  assetDecimals,
  computeDeadlineIsoFromPreset,
  decimalToBaseUnits,
  extractObjectiveFromPrompt,
  getAllObjectivesSnapshot,
  subscribeObjectivesStore,
  type StoredFinancialObjective,
} from "@/lib/objectives";
import {
  formatIntegerTokenUnits,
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
import { useAgentRun } from "@/lib/use-agent-run";
import { useServerTreasury } from "@/lib/use-server-treasury";
import {
  createWorkspaceObjective,
  createWorkspacePolicy,
  evaluateWorkspaceObjectiveIntelligence,
  fetchWorkspaceDecisions,
  triggerWorkspaceExecutionAction,
} from "@/lib/workspace-api";
import {
  getActiveWorkspaceSnapshot,
  subscribeWorkspaceStore,
} from "@/lib/workspace-storage";
import type { FinancialDecisionRecord } from "@/types/intelligence";
import type { TreasuryWorkspace } from "@/types/onboarding";

const ZERO = BigInt(0);
const EMPTY_OBJECTIVES: StoredFinancialObjective[] = [];
const EMPTY_PROVIDERS: StoredTrustProvider[] = [];
const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

interface HealthSummary {
  reachable: boolean;
  agentProviderStatus: string | null;
  worldModelStatus: string | null;
  databaseStatus: string | null;
}

const ANALYSIS_STEPS = [
  { id: "understand", label: "Understanding your objective" },
  { id: "liquidity", label: "Reviewing available liquidity" },
  { id: "strategies", label: "Evaluating funding strategies" },
  { id: "risk_evidence", label: "Assessing risk & evidence" },
  { id: "verify", label: "Verifying recommended decision" },
] as const;

function fmtBaseUsdc(units: string | null | undefined): string {
  if (units === null || units === undefined) return "Unavailable";
  if (!/^-?\d+$/.test(units)) return units;
  const neg = units.startsWith("-");
  const abs = BigInt(neg ? units.slice(1) : units);
  return `${neg ? "-" : ""}${formatIntegerTokenUnits(abs, 6, 2)} USDC`;
}

function explainEvsiDecision(decision: string): string {
  switch (decision) {
    case "acquire_x402":
      return "Purchased — expected savings exceeded probe cost";
    case "use_free_source":
      return "Skipped paid probe — free on-chain data is sufficient";
    case "skip_negative_net_value":
      return "Skipped — probe cost exceeds expected benefit";
    case "skip_over_budget":
      return "Skipped — exceeds workspace intelligence budget";
    case "skip_past_deadline":
      return "Skipped — insufficient time remaining before deadline";
    case "skip_redundant_overlap":
      return "Skipped — redundant with already-verified evidence";
    case "skip_no_decision_impact":
      return "Skipped — would not change the recommended strategy";
    default:
      return "Skipped — insufficient data to justify acquisition cost";
  }
}

function formatLiveDecisionReply(
  question: string,
  decision: FinancialDecisionRecord
): string {
  const q = question.toLowerCase();
  const chosen = decision.searchResult.candidates.find(
    (c) => c.strategyId === decision.selectedStrategyId
  );

  if (q.includes("missing") || q.includes("information") || q.includes("evsi") || q.includes("worth")) {
    const portfolio = decision.evidencePortfolio;
    const gaps = portfolio?.gaps.length ?? 0;
    const evals = portfolio?.evaluations ?? [];
    if (gaps === 0 && evals.length === 0) {
      return `No blocking information gaps were detected. ${decision.selectedTradeoffReason}`;
    }
    const top = evals[0];
    return top
      ? `Found ${gaps} information gap(s). Top evaluation (${top.providerEns ?? "on-chain source"}): ${explainEvsiDecision(top.decision)}. ${top.reason}`
      : `Found ${gaps} information gap(s). ${portfolio?.stoppedReason ?? decision.selectedTradeoffReason}`;
  }

  if (q.includes("delay") || q.includes("recover") || q.includes("fail") || q.includes("risk")) {
    const sims = decision.simulations;
    if (sims.length === 0) {
      return `Risk check: ${decision.selectedTradeoffReason}`;
    }
    const primarySim =
      sims.find((s) => s.strategyId === decision.selectedStrategyId) ?? sims[0];
    const failed = primarySim.scenarios.filter((s) => !s.feasibleUnderScenario);
    const recoveryNote = decision.recoveryPlan
      ? ` Recovery plan (${decision.recoveryPlan.recoveryMode}) tracks verified destination funds without duplicating transfers.`
      : " If a transfer stalls, AXIOM isolates unsettled funds and recomputes the remaining shortfall.";
    return `${
      primarySim.robustFeasible
        ? "Passed all 7 stress scenarios."
        : `${failed.length} of 7 stress scenarios exceed safety bounds (worst-case shortfall: ${fmtBaseUsdc(primarySim.worstCaseShortfallUsdc)}).`
    }${recoveryNote}`;
  }

  if (q.includes("constraint") || q.includes("prevent") || q.includes("eligib")) {
    const failedChecks =
      decision.debateAndProof.primaryVerification?.failedConstraints ?? [];
    if (failedChecks.length > 0) {
      return `Execution is currently held by ${failedChecks.length} policy/verification check(s): ${failedChecks.join("; ")}.`;
    }
    return decision.executionEligible
      ? "All policy guardrails and independent verification checks passed. Explicit operator/wallet approval is still required before any transaction executes."
      : `Execution is withheld: ${decision.selectedTradeoffReason}`;
  }

  return chosen
    ? `Recommended strategy: ${chosen.label}. Expected settlement ${fmtBaseUsdc(chosen.estimatedSettlement)} at est. cost ${fmtBaseUsdc(chosen.estimatedCostUsdc)} (~${chosen.conservativeDurationSeconds}s). ${decision.selectedTradeoffReason}`
    : decision.selectedTradeoffReason;
}

export function AgentIntelligenceWorkspace() {
  const router = useRouter();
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
    "strategy" | "risk" | "evidence" | "execution" | "proof"
  >("strategy");
  const [showModules, setShowModules] = useState(false);
  const [showThread, setShowThread] = useState(false);

  // Live backend health & decision state
  const [health, setHealth] = useState<HealthSummary | null>(null);
  const [liveDecisionState, setLiveDecisionState] = useState<{
    objectiveId: string;
    decision: FinancialDecisionRecord | null;
  } | null>(null);
  const [evaluating, setEvaluating] = useState(false);
  const [analysisError, setAnalysisError] = useState<string | null>(null);

  // Conversation state
  const [threadsByKey, setThreadsByKey] = useState<Record<string, AgentMessage[]>>({});
  const [draftInput, setDraftInput] = useState("");
  const [isResponding, setIsResponding] = useState(false);
  const [chatError, setChatError] = useState<{
    message: string;
    lastQuestion: string;
  } | null>(null);
  const [creatingFromPrompt, setCreatingFromPrompt] = useState(false);
  const [compilingExecution, setCompilingExecution] = useState(false);
  const [executionRefreshToken, setExecutionRefreshToken] = useState(0);
  const [updatingPolicy, setUpdatingPolicy] = useState(false);
  const [nowMs, setNowMs] = useState(() => Date.now());
  const pendingTimerRef = useRef<number | null>(null);
  const executionTabsRef = useRef<HTMLDivElement | null>(null);
  const autoEvaluatedIdsRef = useRef<Set<string>>(new Set());

  useEffect(() => {
    const id = window.setInterval(() => setNowMs(Date.now()), 15_000);
    return () => window.clearInterval(id);
  }, []);

  useEffect(() => {
    return () => {
      if (pendingTimerRef.current !== null) {
        window.clearTimeout(pendingTimerRef.current);
      }
    };
  }, []);

  // Probe /api/health accurately for live workspaces so we never report "offline" when live, nor lie if unreachable
  useEffect(() => {
    if (!server.isGenuine) return;
    let closed = false;
    void fetch("/api/health", { cache: "no-store" })
      .then(async (res) => {
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const json = (await res.json()) as {
          integrations?: Record<string, { status?: string }>;
        };
        if (closed) return;
        const ints = json.integrations ?? {};
        setHealth({
          reachable: true,
          agentProviderStatus: ints.agentProvider?.status ?? null,
          worldModelStatus: ints.worldModel?.status ?? null,
          databaseStatus: ints.database?.status ?? null,
        });
      })
      .catch(() => {
        if (!closed) {
          setHealth({
            reachable: false,
            agentProviderStatus: null,
            worldModelStatus: null,
            databaseStatus: null,
          });
        }
      });
    return () => {
      closed = true;
    };
  }, [server.isGenuine]);

  const effectiveWorkspace = server.isGenuine ? (server.workspace ?? workspace) : workspace;
  const activeHederaInspection = server.isGenuine ? server.hederaInspection : null;
  const activeUnichainInspection = server.isGenuine ? server.unichainInspection : null;
  const effectiveObjectives = server.isGenuine ? server.objectives : storedObjectives;
  const serverReady = server.isGenuine && server.status === "ready";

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
      serverReady,
    });
  }, [
    activeHederaInspection,
    activeUnichainInspection,
    effectiveObjectives,
    effectiveWorkspace,
    selectedObjectiveId,
    serverReady,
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
  const decisionLoading = Boolean(
    validLiveObjectiveId && liveDecisionState?.objectiveId !== validLiveObjectiveId
  );

  const agentRun = useAgentRun(
    server.isGenuine ? server.serverId : null,
    validLiveObjectiveId,
    { drive: Boolean(validLiveObjectiveId) }
  );

  const runLiveEvaluation = useCallback(async () => {
    if (!server.isGenuine || !server.serverId || !validLiveObjectiveId || evaluating) {
      return;
    }
    autoEvaluatedIdsRef.current.add(validLiveObjectiveId);
    setEvaluating(true);
    setAnalysisError(null);
    const res = await evaluateWorkspaceObjectiveIntelligence(server.serverId, {
      objectiveId: validLiveObjectiveId,
      persist: true,
    });
    setEvaluating(false);
    if ("error" in res) {
      setAnalysisError(res.error.message);
      return;
    }
    setLiveDecisionState({
      objectiveId: validLiveObjectiveId,
      decision: res.data.decision,
    });
    void server.reload();
  }, [evaluating, server, validLiveObjectiveId]);

  const isSelectedObjectiveExpired = Boolean(
    model?.selectedObjective &&
      Date.parse(model.selectedObjective.deadlineIso) <= nowMs &&
      ["created", "investigating", "planning", "verifying", "awaiting_authorization", "executing", "recovering"].includes(
        model.selectedObjective.status
      )
  );

  // Fetch persisted decision for the selected live objective; auto-run evaluation once for new open objectives
  useEffect(() => {
    if (!server.isGenuine || !server.serverId || !validLiveObjectiveId) {
      return;
    }
    const targetObjectiveId = validLiveObjectiveId;
    const isUnexpiredOpen = Boolean(
      model?.selectedObjective &&
        model.selectedObjective.id === targetObjectiveId &&
        Date.parse(model.selectedObjective.deadlineIso) > Date.now() &&
        ["created", "investigating", "planning", "verifying", "awaiting_authorization"].includes(
          model.selectedObjective.status
        )
    );
    let cancelled = false;
    void fetchWorkspaceDecisions(server.serverId, {
      objectiveId: targetObjectiveId,
      limit: 1,
    }).then((res) => {
      if (cancelled) return;
      if ("data" in res) {
        const latest = res.data.decisions[0] ?? null;
        setLiveDecisionState({
          objectiveId: targetObjectiveId,
          decision: latest,
        });
        if (!latest && isUnexpiredOpen && !autoEvaluatedIdsRef.current.has(targetObjectiveId)) {
          autoEvaluatedIdsRef.current.add(targetObjectiveId);
          void runLiveEvaluation();
        }
      } else {
        setLiveDecisionState({
          objectiveId: targetObjectiveId,
          decision: null,
        });
      }
    });
    return () => {
      cancelled = true;
    };
  }, [model?.selectedObjective, runLiveEvaluation, server.isGenuine, server.serverId, validLiveObjectiveId]);

  const cancelPendingReply = useCallback(() => {
    if (pendingTimerRef.current !== null) {
      window.clearTimeout(pendingTimerRef.current);
      pendingTimerRef.current = null;
    }
    setIsResponding(false);
  }, []);

  const parsedGoalFromDraft = useMemo(() => {
    const trimmed = draftInput.trim();
    if (!trimmed) return null;
    return extractObjectiveFromPrompt(trimmed);
  }, [draftInput]);

  const handleCreateFromNaturalLanguage = useCallback(
    async (rawText: string) => {
      if (!effectiveWorkspace || !server.isGenuine || !server.serverId || creatingFromPrompt) {
        return;
      }
      const extracted = extractObjectiveFromPrompt(rawText);
      if (!extracted) return;
      setCreatingFromPrompt(true);
      setAnalysisError(null);
      try {
        const asset = extracted.asset ?? effectiveWorkspace.defaultSettlementAsset;
        const amountStr = extracted.targetAmount ?? "100";
        const baseUnits = decimalToBaseUnits(amountStr, assetDecimals(asset));
        if (!baseUnits) return;
        const deadlineIso = computeDeadlineIsoFromPreset(
          extracted.deadlinePreset ?? "10m",
          "",
          Date.now()
        );
        if (!deadlineIso) return;

        const created = await createWorkspaceObjective(server.serverId, {
          prompt: rawText.trim(),
          name: extracted.name ?? `Reach ${amountStr} ${asset} on Hedera`,
          description: rawText.trim(),
          destinationAccountId: effectiveWorkspace.settlementAccountId,
          asset,
          targetAmount: baseUnits.toString(),
          amountInterpretation: "target_total_balance",
          deadlinePreset: extracted.deadlinePreset ?? "10m",
          deadline: deadlineIso,
          constraints: {
            maxExecutionCostUsdc: Math.min(
              5,
              effectiveWorkspace.policy.maxExecutionCostUsdc ??
                effectiveWorkspace.policy.maxPerOperationUsdc
            ),
            maxIntelligenceBudgetUsdc: effectiveWorkspace.policy.maxIntelligenceBudgetUsdc,
            maxCapitalExpenditureUsdc:
              effectiveWorkspace.policy.maxCapitalExpenditureUsdc ??
              effectiveWorkspace.policy.maxDailySpendUsdc,
            maxSlippageBps: effectiveWorkspace.policy.maxSlippageBps ?? 100,
            minTreasuryReserveUsdc: effectiveWorkspace.policy.minTreasuryReserveUsdc ?? 0,
            allowCrossChainFunding: effectiveWorkspace.policy.allowCrossChainFunding,
            requireHumanApproval: effectiveWorkspace.policy.requireHumanApproval,
            allowedFundingSources: ["hedera_local"],
            allowedFundingNetworks: ["hedera"],
            allowedFundingAssets: ["USDC", "HBAR"],
            executionRestrictions: "",
          },
          status: "created",
        });

        if ("error" in created) {
          setAnalysisError(created.error.message);
          return;
        }
        setDraftInput("");
        autoEvaluatedIdsRef.current.add(created.data.id);
        setSelectedObjectiveId(created.data.id);
        await server.reload();
        const evalRes = await evaluateWorkspaceObjectiveIntelligence(server.serverId, {
          objectiveId: created.data.id,
          persist: true,
        });
        if ("data" in evalRes) {
          setLiveDecisionState({
            objectiveId: created.data.id,
            decision: evalRes.data.decision,
          });
          await server.reload();
        }
        router.replace(`/app/intelligence?objective=${encodeURIComponent(created.data.id)}`);
      } finally {
        setCreatingFromPrompt(false);
      }
    },
    [creatingFromPrompt, effectiveWorkspace, router, server]
  );

  const submitQuestion = useCallback(
    (rawQuestion: string) => {
      if (!effectiveWorkspace || !model) return;
      const trimmed = rawQuestion.trim();
      if (!trimmed || isResponding) return;

      const threadKey = `${effectiveWorkspace.id}:${model.selectedObjective?.id ?? "live"}`;
      const userMsg: AgentMessage = {
        id: `usr-${Date.now()}`,
        role: "user",
        objectiveId: model.selectedObjective?.id ?? null,
        timestampIso: new Date().toISOString(),
        content: trimmed,
        simulated: model.isDemo,
      };

      setShowThread(true);
      setChatError(null);
      setDraftInput("");

      if (!model.isDemo) {
        setThreadsByKey((prev) => ({
          ...prev,
          [threadKey]: [...(prev[threadKey] ?? model.initialMessages), userMsg],
        }));

        if (server.isGenuine && server.serverId && validLiveObjectiveId) {
          setIsResponding(true);
          const targetObjId = validLiveObjectiveId;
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
            setLiveDecisionState({
              objectiveId: targetObjId,
              decision: res.data.decision,
            });
            const agentMsg: AgentMessage = {
              id: `agt-${Date.now()}`,
              role: "agent",
              objectiveId: targetObjId,
              timestampIso: new Date().toISOString(),
              simulated: false,
              content: formatLiveDecisionReply(trimmed, res.data.decision),
            };
            setThreadsByKey((prev) => ({
              ...prev,
              [threadKey]: [...(prev[threadKey] ?? model.initialMessages), agentMsg],
            }));
          });
          return;
        }

        // If user typed a natural-language objective when none is selected, create & evaluate it
        if (serverReady && extractObjectiveFromPrompt(trimmed)) {
          void handleCreateFromNaturalLanguage(trimmed);
          return;
        }

        setChatError({
          message:
            server.status === "unauthorized"
              ? "Sign in to your workspace to run live objective analysis."
              : "Create or select a financial objective to run live analysis.",
          lastQuestion: trimmed,
        });
        return;
      }

      // Demo simulation mode
      if (!model.selectedObjective) return;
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
          workspace: effectiveWorkspace,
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
      }, 240);
    },
    [
      effectiveWorkspace,
      handleCreateFromNaturalLanguage,
      isResponding,
      model,
      server.isGenuine,
      server.serverId,
      server.status,
      serverReady,
      validLiveObjectiveId,
    ]
  );

  const enableLocalSwapAndReanalyze = useCallback(async () => {
    if (!server.serverId || !effectiveWorkspace || updatingPolicy) return;
    setUpdatingPolicy(true);
    setAnalysisError(null);
    const nextOps = Array.from(
      new Set([
        ...effectiveWorkspace.policy.allowedOperations,
        "local-swap",
        "settlement-transfer",
      ])
    ) as typeof effectiveWorkspace.policy.allowedOperations;
    const polRes = await createWorkspacePolicy(server.serverId, {
      ...effectiveWorkspace.policy,
      allowedOperations: nextOps,
      requireHumanApproval: true,
    });
    setUpdatingPolicy(false);
    if ("error" in polRes) {
      setAnalysisError(polRes.error.message);
      return;
    }
    await server.reload();
    await runLiveEvaluation();
  }, [effectiveWorkspace, runLiveEvaluation, server, updatingPolicy]);

  if (!effectiveWorkspace || !model) return null;

  const threadKey = `${effectiveWorkspace.id}:${model.selectedObjective?.id ?? "live"}`;
  const messages = threadsByKey[threadKey] ?? model.initialMessages;

  const hederaLoading =
    !model.isDemo &&
    (server.status === "loading" ||
      (server.status === "ready" && (server.isRefreshing || model.hederaStatus === "loading")));
  const usdcDisplay = hederaLoading
    ? "Updating..."
    : model.availableSettlementUsdcMicro !== null
      ? `${formatMicroUsd(model.availableSettlementUsdcMicro).slice(1)} USDC`
      : "Unavailable";
  const hbarDisplay = hederaLoading
    ? "Updating..."
    : model.availableNativeHbarLabel ?? "Unavailable";

  // Accurate engine readiness badge
  const engineStatusBadge = (() => {
    if (model.isDemo) {
      return { label: "Simulation Preview", tone: "warn" as const };
    }
    if (server.status === "loading") {
      return { label: "Connecting to Engine…", tone: "neutral" as const };
    }
    if (server.status === "unauthorized") {
      return { label: "Sign In Required", tone: "warn" as const };
    }
    if (server.status === "error" || health?.reachable === false) {
      return { label: "Engine Unreachable", tone: "danger" as const };
    }
    if (server.status === "ready") {
      if (health && health.agentProviderStatus === "unavailable") {
        return { label: "Engine Ready (Deterministic)", tone: "ice" as const };
      }
      return { label: "Intelligence Engine Ready", tone: "success" as const };
    }
    return { label: "Engine Standby", tone: "neutral" as const };
  })();

  // Objective progress calculation
  const targetMicro = model.selectedObjective?.amountMicro ?? ZERO;
  const availableForTarget =
    model.selectedObjective?.asset === "HBAR"
      ? (model.availableHederaHbarTinybars ?? ZERO)
      : (model.availableSettlementUsdcMicro ?? ZERO);
  const progressPct =
    targetMicro > ZERO
      ? Math.min(100, Number((availableForTarget * BigInt(100)) / targetMicro))
      : 0;

  // 5-Step Analysis Progress State
  const runStatus = agentRun.view?.run.status;
  const hasAnalysisResult = model.isDemo ? Boolean(model.decision) : Boolean(liveDecision);
  const isAnalyzing =
    evaluating ||
    decisionLoading ||
    runStatus === "queued" ||
    runStatus === "running" ||
    runStatus === "waiting";
  const analysisStepStates = ANALYSIS_STEPS.map((step, idx) => {
    if (hasAnalysisResult && !evaluating) return "completed" as const;
    if (analysisError || runStatus === "failed") {
      return idx === 0 ? ("completed" as const) : idx === 2 ? ("failed" as const) : ("pending" as const);
    }
    if (isAnalyzing) {
      if (idx === 0) return "completed" as const;
      if (idx === 1) return "active" as const;
      return "pending" as const;
    }
    return "pending" as const;
  });

  // Unified Recommended Strategy Summary (live FinancialDecisionRecord OR demo DecisionSummary)
  const recommendation = (() => {
    if (model.isDemo && model.decision) {
      return {
        title: model.decision.strategyName,
        reason: model.decision.justification,
        settlementLabel: formatObjectiveAmount(model.selectedObjective!),
        costLabel: model.decision.estimatedCostLabel,
        deliveryLabel: model.decision.estimatedDeliveryLabel,
        riskLabel: model.decision.uncertainty,
        eligible: false,
        eligibilityNote: "Simulation preview — live signing disabled",
        verificationLabel: "Simulated Preview",
        verificationTone: "warn" as const,
      };
    }
    if (!model.isDemo && liveDecision) {
      const chosen = liveDecision.searchResult.candidates.find(
        (c) => c.strategyId === liveDecision.selectedStrategyId
      );
      const primarySim =
        liveDecision.simulations.find(
          (s) => s.strategyId === liveDecision.selectedStrategyId
        ) ?? liveDecision.simulations[0];
      return {
        title: chosen?.label ?? `Decision (${liveDecision.status})`,
        reason: liveDecision.selectedTradeoffReason,
        settlementLabel: chosen
          ? fmtBaseUsdc(chosen.estimatedSettlement)
          : "See evaluation",
        costLabel: chosen ? fmtBaseUsdc(chosen.estimatedCostUsdc) : "—",
        deliveryLabel: chosen ? `~${chosen.conservativeDurationSeconds}s` : "—",
        riskLabel: primarySim
          ? primarySim.robustFeasible
            ? "Passed 7/7 stress checks"
            : `${primarySim.scenarios.filter((s) => !s.feasibleUnderScenario).length}/7 stress bounds triggered`
          : "Conservative fallback",
        eligible: liveDecision.executionEligible && liveDecision.status === "selected",
        eligibilityNote: liveDecision.executionEligible
          ? "Verified & eligible — requires explicit wallet/operator approval"
          : "Execution withheld until policy and verification checks pass",
        verificationLabel: liveDecision.executionEligible
          ? "Verified & Eligible"
          : liveDecision.status === "abstained"
            ? "Abstained"
            : "Needs Review",
        verificationTone: liveDecision.executionEligible
          ? ("success" as const)
          : ("warn" as const),
      };
    }
    return null;
  })();

  const needsLocalSwapPolicyUnlock = Boolean(
    !model.isDemo &&
      serverReady &&
      server.serverId &&
      effectiveWorkspace &&
      (!effectiveWorkspace.policy.allowedOperations.includes("local-swap") ||
        liveDecision?.capabilities.some((c) =>
          c.rejectionReasons.some((r) => /local-swap/i.test(r))
        ))
  );

  const canCompose =
    model.isDemo || (server.isGenuine && server.status === "ready");

  const handleFormSubmit = (e: FormEvent) => {
    e.preventDefault();
    submitQuestion(draftInput);
  };

  return (
    <PageContainer layout="intelligence">
      <div className="space-y-5">
        {/* 1. Clean Header + Objective Switcher + Contextual Tabs */}
        <div className="border-b border-white/10 pb-5">
          <div className="flex flex-col justify-between gap-4 lg:flex-row lg:items-end">
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2.5">
                <h1 className="font-graphik text-2xl tracking-tight text-white sm:text-[28px]">
                  Intelligence Workspace
                </h1>
                <StatusPill tone={engineStatusBadge.tone}>
                  {engineStatusBadge.label}
                </StatusPill>
              </div>
              <p className="mt-1 text-sm text-[var(--axiom-ink-secondary)]">
                Analyze liquidity gaps, evaluate funding strategies, and verify decisions before approving execution.
              </p>
            </div>

            <div className="flex shrink-0 flex-wrap items-center gap-2.5">
              <div>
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
                    setAnalysisError(null);
                    setSelectedObjectiveId(e.target.value || null);
                  }}
                  className="min-h-[38px] max-w-[240px] rounded-[6px] border border-white/15 bg-black/55 px-3 font-manrope text-xs text-white focus:border-[#AFDDFF] disabled:cursor-not-allowed disabled:opacity-55"
                >
                  {model.objectives.length === 0 ? (
                    <option value="">No objectives created</option>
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
                className="inline-flex min-h-[38px] items-center gap-1.5 rounded-[6px] border border-white/15 bg-black/45 px-3 font-manrope text-xs font-medium text-white/85 transition-colors hover:border-[#AFDDFF]/60 hover:text-[#AFDDFF]"
              >
                <History className="h-3.5 w-3.5" />
                History
              </Link>

              <Link
                href="/app/intelligence/objectives/new"
                className="inline-flex min-h-[38px] items-center gap-1.5 rounded-[6px] bg-[#AFDDFF] px-3.5 font-manrope text-xs font-medium text-black transition-colors hover:bg-[#c8e8ff]"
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
          <CompactLoadingSkeleton
            rows={3}
            label="Loading workspace objectives and balances..."
          />
        )}

        {server.isGenuine &&
          (server.status === "unauthorized" || server.status === "error") && (
            <CompactErrorBanner
              title={
                server.status === "unauthorized"
                  ? "Workspace authentication required"
                  : "Unable to reach workspace server"
              }
              message={server.error ?? "Server request failed."}
              errorContext="network"
              onRetry={() => void server.reload()}
              actionLabel={server.status === "unauthorized" ? "Sign in / Import" : undefined}
              actionHref={server.status === "unauthorized" ? "/app/onboarding" : undefined}
            />
          )}

        {analysisError && (
          <CompactErrorBanner
            title="Analysis interrupted"
            message={analysisError}
            errorContext="analysis"
            onRetry={() => void runLiveEvaluation()}
          />
        )}

        {/* (A) Objective Summary */}
        {(!server.isGenuine || server.summary !== null || server.status === "idle") && (
        <section
          aria-label="Objective summary"
          className="rounded-[8px] border border-white/12 bg-[#0B0E11]/82 p-5 backdrop-blur-md"
        >
          {model.selectedObjective ? (
            <div className="space-y-4">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div className="min-w-0 space-y-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <h2 className="font-display text-lg font-semibold text-white">
                      {model.selectedObjective.name}
                    </h2>
                    {model.isDemo && <StatusPill tone="warn">Simulated</StatusPill>}
                  </div>
                  <p className="text-xs text-[var(--axiom-ink-secondary)]">
                    Target destination: {model.selectedObjective.targetNetwork} ({effectiveWorkspace.settlementAccountId})
                  </p>
                </div>

                <div className="flex items-center gap-2">
                  <StatusPill tone={isSelectedObjectiveExpired ? "warn" : "ice"}>
                    {isSelectedObjectiveExpired
                      ? "Expired"
                      : OBJECTIVE_STATUS_LABELS[model.selectedObjective.status]}
                  </StatusPill>
                  {validLiveObjectiveId && (
                    <button
                      type="button"
                      disabled={evaluating}
                      onClick={() => void runLiveEvaluation()}
                      className="inline-flex min-h-[34px] items-center gap-1.5 rounded-[5px] border border-[#AFDDFF]/45 bg-[#AFDDFF]/12 px-3 font-manrope text-xs font-medium text-[#AFDDFF] transition-colors hover:bg-[#AFDDFF]/20 disabled:opacity-50"
                    >
                      {evaluating ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      ) : (
                        <Sparkles className="h-3.5 w-3.5" />
                      )}
                      {evaluating
                        ? "Analyzing..."
                        : liveDecision
                          ? "Re-analyze"
                          : "Analyze Objective"}
                    </button>
                  )}
                </div>
              </div>

              <div className="grid grid-cols-2 gap-4 border-t border-white/10 pt-4 sm:grid-cols-4">
                <div>
                  <div className="text-xs text-[var(--axiom-ink-secondary)]">
                    Target Balance
                  </div>
                  <div className="mt-1 font-mono-tabular text-base font-semibold text-white">
                    {formatObjectiveAmount(model.selectedObjective)}
                  </div>
                </div>

                <div>
                  <div className="text-xs text-[var(--axiom-ink-secondary)]">
                    Settlement Balance
                  </div>
                  <div className="mt-1 font-mono-tabular text-base font-semibold text-[#AFDDFF]">
                    {usdcDisplay}
                  </div>
                  <div className="mt-0.5 font-mono-tabular text-xs text-[var(--axiom-ink-secondary)]">
                    Native HBAR: {hbarDisplay}
                  </div>
                </div>

                <div>
                  <div className="text-xs text-[var(--axiom-ink-secondary)]">
                    Funding Shortfall
                  </div>
                  <div
                    className={`mt-1 font-mono-tabular text-base font-semibold ${
                      model.remainingShortfallMicro !== null &&
                      model.remainingShortfallMicro > ZERO
                        ? "text-[var(--axiom-warn)]"
                        : "text-[var(--axiom-success)]"
                    }`}
                  >
                    {model.remainingShortfallMicro !== null
                      ? formatObjectiveAmount({
                          amountMicro: model.remainingShortfallMicro,
                          asset: model.selectedObjective.asset,
                        })
                      : "Pending"}
                  </div>
                </div>

                <div>
                  <div className="text-xs text-[var(--axiom-ink-secondary)]">
                    Deadline
                  </div>
                  <div className="mt-1 text-sm font-medium text-white">
                    {formatObjectiveDeadline(model.selectedObjective.deadlineIso)}
                  </div>
                  <div className="mt-0.5 text-xs text-[var(--axiom-ink-secondary)]">
                    Cap: {effectiveWorkspace.policy.maxPerOperationUsdc} USDC/op
                  </div>
                </div>
              </div>

              {/* Clean Progress Bar */}
              <div>
                <div className="mb-1.5 flex items-center justify-between text-xs">
                  <span className="text-[var(--axiom-ink-secondary)]">
                    Current Hedera coverage
                  </span>
                  <span className="font-mono-tabular font-medium text-white">
                    {progressPct}%
                  </span>
                </div>
                <div className="h-2 w-full overflow-hidden rounded-full bg-white/10">
                  <div
                    className="h-full rounded-full bg-[#AFDDFF]"
                    style={{ width: `${progressPct}%` }}
                  />
                </div>
              </div>
            </div>
          ) : (
            <div className="flex flex-col justify-between gap-4 sm:flex-row sm:items-center">
              <div className="space-y-1">
                <div className="flex items-center gap-2 font-display text-base font-semibold text-white">
                  <Info className="h-4 w-4 text-[#AFDDFF]" />
                  <span>Define a financial objective to begin analysis</span>
                </div>
                <p className="text-xs text-[var(--axiom-ink-secondary)]">
                  Current settlement balance ({effectiveWorkspace.settlementAccountId}):{" "}
                  <strong className="font-mono-tabular text-white">{usdcDisplay}</strong>
                  {" · "}
                  <strong className="font-mono-tabular text-white">{hbarDisplay}</strong>
                  {model.externalUnichainUsdcMicro !== null &&
                    ` · External sourcing: ${formatMicroUsd(model.externalUnichainUsdcMicro)}`}
                </p>
              </div>
              <Link
                href="/app/intelligence/objectives/new"
                className="inline-flex shrink-0 items-center gap-1.5 rounded-[6px] bg-[#AFDDFF] px-4 py-2 font-manrope text-xs font-medium text-black hover:bg-[#c8e8ff]"
              >
                <Plus className="h-3.5 w-3.5" />
                New Objective
              </Link>
            </div>
          )}
        </section>
        )}

        {/* (B) Compact 5-Step Agent Analysis Progress Indicator + (C) Recommended Strategy Card */}
        <div className="grid grid-cols-1 gap-5 lg:grid-cols-12">
          {/* (B) Compact Agent Analysis Progress */}
          <section
            aria-label="Agent analysis progress"
            className="rounded-[8px] border border-white/12 bg-[#0B0E11]/78 p-5 backdrop-blur-md lg:col-span-5"
          >
            <div className="flex items-center justify-between gap-2 border-b border-white/10 pb-3">
              <div>
                <h2 className="font-display text-sm font-semibold text-white">
                  Analysis Progress
                </h2>
                <p className="mt-0.5 text-xs text-[var(--axiom-ink-secondary)]">
                  {isAnalyzing
                    ? "Analysis is running..."
                    : hasAnalysisResult
                      ? "Evaluation ready for review"
                      : "Waiting to analyze objective"}
                </p>
              </div>
              <button
                type="button"
                aria-expanded={showModules}
                onClick={() => setShowModules((v) => !v)}
                className="inline-flex items-center gap-1 font-manrope text-xs font-medium text-[#AFDDFF] hover:underline"
              >
                {showModules ? "Hide modules" : "Module execution"}
                {showModules ? (
                  <ChevronUp className="h-3.5 w-3.5" />
                ) : (
                  <ChevronDown className="h-3.5 w-3.5" />
                )}
              </button>
            </div>

            <ol className="mt-4 space-y-2.5">
              {ANALYSIS_STEPS.map((step, idx) => {
                const st = analysisStepStates[idx];
                return (
                  <li key={step.id} className="flex items-center gap-3 text-xs">
                    {st === "completed" ? (
                      <CheckCircle2 className="h-4 w-4 shrink-0 text-[var(--axiom-success)]" />
                    ) : st === "active" ? (
                      <Loader2 className="h-4 w-4 shrink-0 animate-spin text-[#AFDDFF]" />
                    ) : st === "failed" ? (
                      <XCircle className="h-4 w-4 shrink-0 text-[var(--axiom-danger)]" />
                    ) : (
                      <Circle className="h-4 w-4 shrink-0 text-white/25" />
                    )}
                    <span
                      className={
                        st === "completed"
                          ? "font-medium text-white"
                          : st === "active"
                            ? "font-medium text-[#AFDDFF]"
                            : "text-[var(--axiom-ink-secondary)]"
                      }
                    >
                      {step.label}
                    </span>
                  </li>
                );
              })}
            </ol>

            {showModules && (
              <div className="mt-4 space-y-2 border-t border-white/10 pt-3">
                <div className="text-xs font-medium text-white/80">
                  Detailed Module Execution
                </div>
                <div className="grid grid-cols-1 gap-1.5 sm:grid-cols-2">
                  {INTELLIGENCE_MODULES.map((mod) => (
                    <div
                      key={mod.id}
                      className="rounded-[5px] border border-white/8 bg-black/35 px-2.5 py-2 text-xs"
                    >
                      <div className="font-medium text-white">
                        {toApproachableModuleName(mod.id)}
                      </div>
                      <div className="text-[11px] text-[var(--axiom-ink-secondary)]">
                        {mod.number} {mod.name}
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </section>

          {/* (C) Recommended Strategy Card */}
          <section
            aria-label="Recommended strategy"
            className="flex flex-col justify-between rounded-[8px] border border-white/12 bg-[#0B0E11]/82 p-5 backdrop-blur-md lg:col-span-7"
          >
            <div>
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-white/10 pb-3">
                <div className="flex items-center gap-2">
                  <Cpu className="h-4 w-4 text-[#AFDDFF]" />
                  <h2 className="font-display text-sm font-semibold text-white">
                    Recommended Strategy
                  </h2>
                </div>
                {recommendation && (
                  <StatusPill tone={recommendation.verificationTone}>
                    {recommendation.verificationLabel}
                  </StatusPill>
                )}
              </div>

              {recommendation ? (
                <div className="mt-4 space-y-4">
                  <div>
                    <h3 className="font-display text-base font-semibold text-white">
                      {recommendation.title}
                    </h3>
                    <p className="mt-1.5 text-xs leading-relaxed text-[var(--axiom-ink-secondary)]">
                      {recommendation.reason}
                    </p>
                  </div>

                  <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
                    <div className="rounded-[6px] border border-white/10 bg-black/40 p-3">
                      <div className="text-[11px] text-[var(--axiom-ink-secondary)]">
                        Est. Settlement
                      </div>
                      <div className="mt-1 font-mono-tabular text-xs font-semibold text-white">
                        {recommendation.settlementLabel}
                      </div>
                    </div>
                    <div className="rounded-[6px] border border-white/10 bg-black/40 p-3">
                      <div className="text-[11px] text-[var(--axiom-ink-secondary)]">
                        Est. Cost
                      </div>
                      <div className="mt-1 font-mono-tabular text-xs font-semibold text-white">
                        {recommendation.costLabel}
                      </div>
                    </div>
                    <div className="rounded-[6px] border border-white/10 bg-black/40 p-3">
                      <div className="text-[11px] text-[var(--axiom-ink-secondary)]">
                        Delivery Time
                      </div>
                      <div className="mt-1 font-mono-tabular text-xs font-semibold text-white">
                        {recommendation.deliveryLabel}
                      </div>
                    </div>
                    <div className="rounded-[6px] border border-white/10 bg-black/40 p-3">
                      <div className="text-[11px] text-[var(--axiom-ink-secondary)]">
                        Risk Check
                      </div>
                      <div className="mt-1 text-xs font-medium text-white">
                        {recommendation.riskLabel}
                      </div>
                    </div>
                  </div>
                </div>
              ) : (
                <div className="mt-6 space-y-3 py-4 text-center">
                  <div className="font-display text-sm font-semibold text-white">
                    {decisionLoading || evaluating
                      ? "Evaluating funding strategies..."
                      : "No strategy recommendation generated yet"}
                  </div>
                  <p className="mx-auto max-w-[46ch] text-xs text-[var(--axiom-ink-secondary)]">
                    {validLiveObjectiveId
                      ? "Run analysis to compare Hedera-local liquidity, cross-chain feasibility, and policy guardrails."
                      : "Select or create an objective to generate a verified strategy recommendation."}
                  </p>
                  {validLiveObjectiveId && !evaluating && (
                    <button
                      type="button"
                      onClick={() => void runLiveEvaluation()}
                      className="inline-flex min-h-[36px] items-center gap-1.5 rounded-[6px] bg-[#AFDDFF] px-4 font-manrope text-xs font-medium text-black hover:bg-[#c8e8ff]"
                    >
                      <Sparkles className="h-3.5 w-3.5" />
                      Run Analysis
                    </button>
                  )}
                </div>
              )}
            </div>

            {recommendation && (
              <div className="mt-4 flex flex-wrap items-center justify-between gap-3 border-t border-white/10 pt-3.5">
                <div className="flex items-center gap-2 text-xs text-[var(--axiom-ink-secondary)]">
                  <Lock className="h-3.5 w-3.5 shrink-0 text-[#AFDDFF]" />
                  <span>{recommendation.eligibilityNote}</span>
                </div>
                {recommendation.eligible ? (
                  <button
                    type="button"
                    disabled={compilingExecution}
                    onClick={() => {
                      setContextTab("execution");
                      window.requestAnimationFrame(() => {
                        executionTabsRef.current?.scrollIntoView({
                          behavior: "smooth",
                          block: "start",
                        });
                      });
                      if (server.isGenuine && server.serverId && liveDecision?.id) {
                        setCompilingExecution(true);
                        void triggerWorkspaceExecutionAction(server.serverId, {
                          action: "compile",
                          decisionId: liveDecision.id,
                        }).then((res) => {
                          setCompilingExecution(false);
                          if (
                            "error" in res &&
                            !["conflict", "already"].some((k) =>
                              res.error.message.toLowerCase().includes(k)
                            )
                          ) {
                            setAnalysisError(res.error.message);
                            return;
                          }
                          setExecutionRefreshToken((t) => t + 1);
                          void server.reload();
                        });
                      }
                    }}
                    className="inline-flex min-h-[36px] items-center gap-1.5 rounded-[6px] bg-[#AFDDFF] px-4 font-manrope text-xs font-medium text-black hover:bg-[#c8e8ff] disabled:opacity-50"
                  >
                    {compilingExecution ? "Preparing Execution..." : "Review & Approve Execution"}
                    <ArrowRight className="h-3.5 w-3.5" />
                  </button>
                ) : (
                  <div className="flex flex-wrap items-center gap-2.5">
                    {needsLocalSwapPolicyUnlock && (
                      <button
                        type="button"
                        disabled={updatingPolicy || evaluating}
                        onClick={() => void enableLocalSwapAndReanalyze()}
                        className="inline-flex min-h-[36px] items-center gap-1.5 rounded-[6px] bg-[#AFDDFF] px-3.5 font-manrope text-xs font-medium text-black hover:bg-[#c8e8ff] disabled:opacity-50"
                      >
                        {updatingPolicy
                          ? "Updating Policy…"
                          : "Enable Local Swap & Re-analyze"}
                      </button>
                    )}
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
                      Compare alternatives
                      <ArrowRight className="h-3.5 w-3.5" />
                    </Link>
                  </div>
                )}
              </div>
            )}
          </section>
        </div>

        {/* Natural-Language Analysis Bar & Thread */}
        <section
          aria-label="Ask AXIOM about this objective"
          className="rounded-[8px] border border-white/12 bg-[#0B0E11]/78 backdrop-blur-md"
        >
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-white/10 px-4 py-3">
            <div className="flex items-center gap-2">
              <MessageSquare className="h-4 w-4 text-[#AFDDFF]" />
              <h2 className="font-display text-sm font-semibold text-white">
                Ask AXIOM
              </h2>
              <span className="text-xs text-[var(--axiom-ink-secondary)]">
                — natural-language analysis &amp; explanations
              </span>
            </div>
            {messages.length > 0 && (
              <button
                type="button"
                onClick={() => setShowThread((v) => !v)}
                className="font-manrope text-xs font-medium text-[#AFDDFF] hover:underline"
              >
                {showThread ? "Collapse thread" : `View thread (${messages.length})`}
              </button>
            )}
          </div>

          <div className="flex flex-wrap gap-1.5 border-b border-white/10 bg-black/25 px-4 py-2.5">
            {DEMO_PROMPT_SUGGESTIONS.map((prompt) => (
              <button
                key={prompt}
                type="button"
                disabled={!canCompose || isResponding}
                onClick={() => submitQuestion(prompt)}
                className="rounded-[4px] border border-white/12 bg-black/45 px-2.5 py-1 text-left font-manrope text-xs text-white/80 transition-colors hover:border-[#AFDDFF]/55 hover:text-[#AFDDFF] disabled:cursor-not-allowed disabled:opacity-45"
              >
                {prompt}
              </button>
            ))}
          </div>

          {showThread && (
            <div className="max-h-[300px] space-y-2.5 overflow-y-auto px-4 py-3.5">
              {messages.map((msg) => (
                <div
                  key={msg.id}
                  className={`rounded-[6px] border p-3 text-xs ${
                    msg.role === "user"
                      ? "ml-6 border-[#AFDDFF]/30 bg-[#AFDDFF]/10 text-white"
                      : msg.role === "system"
                        ? "border-white/10 bg-black/45 text-[var(--axiom-ink-secondary)]"
                        : "mr-4 border-white/12 bg-black/55 text-white/90"
                  }`}
                >
                  <div className="mb-1 flex items-center justify-between gap-2 text-[11px]">
                    <span className="font-medium text-[#AFDDFF]">
                      {msg.role === "user"
                        ? "You"
                        : msg.role === "system"
                          ? "Workspace"
                          : "AXIOM"}
                    </span>
                    {msg.simulated && <StatusPill tone="warn">Simulated</StatusPill>}
                  </div>
                  <p className="leading-relaxed">{msg.content}</p>
                  {msg.action && (
                    <Link
                      href={msg.action.href}
                      className="mt-2 inline-flex items-center gap-1 font-manrope text-xs font-medium text-[#AFDDFF] hover:underline"
                    >
                      {msg.action.label}
                      <ArrowRight className="h-3 w-3" />
                    </Link>
                  )}
                </div>
              ))}

              {isResponding && (
                <div className="mr-4 flex items-center justify-between gap-3 rounded-[6px] border border-white/12 bg-black/45 px-3 py-2.5 text-xs text-[#AFDDFF]">
                  <span className="inline-flex items-center gap-2">
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    Running analysis...
                  </span>
                  <button
                    type="button"
                    onClick={cancelPendingReply}
                    className="inline-flex items-center gap-1 text-xs text-white/75 hover:text-white"
                  >
                    <X className="h-3 w-3" />
                    Cancel
                  </button>
                </div>
              )}

              {chatError && (
                <div className="rounded-[6px] border border-[var(--axiom-danger)]/35 bg-[var(--axiom-danger-dim)] p-3 text-xs">
                  <div className="flex items-center gap-1.5 font-medium text-[var(--axiom-danger)]">
                    <ShieldAlert className="h-3.5 w-3.5" />
                    Analysis request interrupted
                  </div>
                  <p className="mt-1 text-white/85">
                    {formatFriendlyErrorMessage(chatError.message, "analysis")}
                  </p>
                  <div className="mt-2 flex items-center gap-3">
                    <button
                      type="button"
                      onClick={() => submitQuestion(chatError.lastQuestion)}
                      className="inline-flex items-center gap-1 rounded-[4px] border border-white/20 bg-black/55 px-2.5 py-1 text-xs text-white"
                    >
                      <RotateCcw className="h-3 w-3" />
                      Retry
                    </button>
                    <button
                      type="button"
                      onClick={() => setChatError(null)}
                      className="text-xs text-white/65 hover:text-white"
                    >
                      Dismiss
                    </button>
                  </div>
                </div>
              )}
            </div>
          )}

          {serverReady && parsedGoalFromDraft && (
            <div className="flex flex-wrap items-center justify-between gap-2 border-t border-white/10 bg-[#AFDDFF]/8 px-4 py-2 text-xs">
              <span className="text-white/90">
                Detected objective:{" "}
                <strong>
                  {parsedGoalFromDraft.targetAmount ?? ""} {parsedGoalFromDraft.asset ?? effectiveWorkspace.defaultSettlementAsset}
                </strong>
                {parsedGoalFromDraft.deadlinePreset
                  ? ` within ${parsedGoalFromDraft.deadlinePreset}`
                  : ""}
              </span>
              <button
                type="button"
                disabled={creatingFromPrompt}
                onClick={() => void handleCreateFromNaturalLanguage(draftInput)}
                className="inline-flex items-center gap-1.5 rounded-[5px] bg-[#AFDDFF] px-3 py-1 font-manrope text-xs font-medium text-black hover:bg-[#c8e8ff] disabled:opacity-50"
              >
                {creatingFromPrompt ? "Creating..." : "Create & Analyze Objective"}
              </button>
            </div>
          )}

          <form
            onSubmit={handleFormSubmit}
            className="flex items-center gap-2 border-t border-white/10 bg-black/35 p-3"
          >
            <input
              type="text"
              value={draftInput}
              disabled={!canCompose || isResponding || creatingFromPrompt}
              onChange={(e) => setDraftInput(e.target.value)}
              placeholder={
                model.isDemo
                  ? "Ask about strategy choices, risk, delays, or constraints..."
                  : serverReady
                    ? model.selectedObjective
                      ? "Ask about strategies, risk, or type a new goal (e.g. I need 50 USDC within 10 minutes)..."
                      : "Describe a goal (e.g. I need 50 USDC on Hedera within 10 minutes)..."
                    : "Sign in to your workspace to run live objective analysis"
              }
              aria-label="Ask objective question or describe a goal"
              className="min-h-[38px] min-w-0 flex-1 rounded-[5px] border border-white/12 bg-black/55 px-3 font-manrope text-xs text-white placeholder:text-white/45 focus:border-[#AFDDFF] focus:outline-none disabled:cursor-not-allowed disabled:opacity-60"
            />
            <button
              type="submit"
              disabled={!canCompose || isResponding || creatingFromPrompt || !draftInput.trim()}
              className="inline-flex min-h-[38px] shrink-0 items-center gap-1.5 rounded-[5px] bg-[#AFDDFF] px-3.5 font-manrope text-xs font-medium text-black transition-colors hover:bg-[#c8e8ff] disabled:cursor-not-allowed disabled:opacity-45"
            >
              <Send className="h-3.5 w-3.5" />
              <span className="hidden sm:inline">Ask</span>
            </button>
          </form>
        </section>

        {/* (D) Clean 5-Tab Deep View (Strategy, Risk, Evidence, Execution, Decision Proof) */}
        <div ref={executionTabsRef} className="scroll-mt-4">
        <Tabs.Root
          value={contextTab}
          onValueChange={(v) =>
            setContextTab(
              v as "strategy" | "risk" | "evidence" | "execution" | "proof"
            )
          }
          className="rounded-[8px] border border-white/12 bg-[#0B0E11]/78 backdrop-blur-md"
        >
          <Tabs.List
            aria-label="Objective details tabs"
            className="flex overflow-x-auto border-b border-white/10 bg-black/35 px-2 pt-1"
          >
            {(
              [
                ["strategy", "Strategy"],
                ["risk", "Risk"],
                ["evidence", "Evidence"],
                ["execution", "Execution"],
                ["proof", "Decision Proof"],
              ] as const
            ).map(([val, label]) => (
              <Tabs.Trigger
                key={val}
                value={val}
                className={`whitespace-nowrap border-b-2 px-4 py-2.5 font-manrope text-xs font-medium transition-colors ${
                  contextTab === val
                    ? "border-[#AFDDFF] text-white"
                    : "border-transparent text-[var(--axiom-ink-secondary)] hover:text-white"
                }`}
              >
                {label}
              </Tabs.Trigger>
            ))}
          </Tabs.List>

          {/* STRATEGY TAB */}
          <Tabs.Content value="strategy" className="space-y-3 p-5">
            {liveDecision && liveDecision.searchResult.candidates.length > 0 ? (
              <div className="space-y-2.5">
                {liveDecision.searchResult.candidates.map((cand) => {
                  const isChosen = cand.strategyId === liveDecision.selectedStrategyId;
                  return (
                    <div
                      key={cand.strategyId}
                      className={`rounded-[6px] border p-3.5 text-xs ${
                        isChosen
                          ? "border-[#AFDDFF]/45 bg-[#AFDDFF]/8"
                          : "border-white/10 bg-black/40"
                      }`}
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex items-center gap-2">
                          <span className="font-display text-sm font-semibold text-white">
                            {cand.label}
                          </span>
                          {isChosen && <StatusPill tone="ice">Recommended</StatusPill>}
                        </div>
                        <span className="font-mono-tabular text-xs text-white/85">
                          Settlement: {fmtBaseUsdc(cand.estimatedSettlement)} · Cost:{" "}
                          {fmtBaseUsdc(cand.estimatedCostUsdc)} · ~{cand.conservativeDurationSeconds}s
                        </span>
                      </div>
                      <p className="mt-1.5 text-xs text-[var(--axiom-ink-secondary)]">
                        {cand.tradeoffSummary}
                      </p>
                    </div>
                  );
                })}
              </div>
            ) : (
              <div className="space-y-2.5">
                {model.strategies.map((strat) => (
                  <div
                    key={strat.id}
                    className="rounded-[6px] border border-white/10 bg-black/40 p-3.5 text-xs"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="font-display text-sm font-semibold text-white">
                        {strat.label}
                      </span>
                      <StatusPill
                        tone={
                          strat.status === "blocked"
                            ? "danger"
                            : strat.status === "simulated"
                              ? "warn"
                              : "neutral"
                        }
                      >
                        {strat.status.replace(/_/g, " ")}
                      </StatusPill>
                    </div>
                    <div className="mt-1.5 font-mono-tabular text-xs text-white/80">
                      Est. Cost: {strat.estimatedCostLabel} · Delivery: {strat.estimatedTimeLabel}
                    </div>
                    <div className="mt-1 text-xs text-[var(--axiom-ink-secondary)]">
                      {strat.constraints.join(" · ")}
                    </div>
                  </div>
                ))}
              </div>
            )}

            <div className="pt-1">
              <Link
                href={
                  model.selectedObjective
                    ? `/app/intelligence/strategies?objective=${encodeURIComponent(
                        model.selectedObjective.id
                      )}`
                    : "/app/intelligence/strategies"
                }
                className="inline-flex items-center gap-1.5 font-manrope text-xs font-medium text-[#AFDDFF] hover:underline"
              >
                Open full Strategy Comparison
                <ArrowRight className="h-3.5 w-3.5" />
              </Link>
            </div>
          </Tabs.Content>

          {/* RISK TAB */}
          <Tabs.Content value="risk" className="space-y-3 p-5 text-xs">
            {liveDecision && liveDecision.simulations.length > 0 ? (
              <div className="space-y-2.5">
                {liveDecision.simulations.map((sim) => {
                  const failed = sim.scenarios.filter((s) => !s.feasibleUnderScenario);
                  return (
                    <div
                      key={sim.strategyId}
                      className="rounded-[6px] border border-white/10 bg-black/40 p-3.5"
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className="font-display text-sm font-semibold text-white">
                          {liveDecision.searchResult.candidates.find(
                            (c) => c.strategyId === sim.strategyId
                          )?.label ?? sim.strategyId}
                        </span>
                        <StatusPill tone={sim.robustFeasible ? "success" : "warn"}>
                          {sim.robustFeasible
                            ? "Passed all 7 stress tests"
                            : `${failed.length}/7 stress scenarios failed`}
                        </StatusPill>
                      </div>
                      <p className="mt-1.5 text-[var(--axiom-ink-secondary)]">
                        Worst-case remaining shortfall: {fmtBaseUsdc(sim.worstCaseShortfallUsdc)}
                        {sim.failureBoundaries.length > 0
                          ? ` · ${sim.failureBoundaries[0]}`
                          : ""}
                      </p>
                    </div>
                  );
                })}
              </div>
            ) : (
              <div className="rounded-[6px] border border-white/10 bg-black/40 p-4 text-[var(--axiom-ink-secondary)]">
                {model.decision
                  ? model.decision.uncertainty
                  : "Run analysis to stress-test liquidity depth, slippage shocks, and deadline margins."}
              </div>
            )}

            <Link
              href={
                model.selectedObjective
                  ? `/app/intelligence/digital-twin?objective=${encodeURIComponent(
                      model.selectedObjective.id
                    )}`
                  : "/app/intelligence/digital-twin"
              }
              className="inline-flex items-center gap-1.5 font-manrope text-xs font-medium text-[#AFDDFF] hover:underline"
            >
              Open Risk &amp; Stress Testing
              <ArrowRight className="h-3.5 w-3.5" />
            </Link>
          </Tabs.Content>

          {/* EVIDENCE TAB */}
          <Tabs.Content value="evidence" className="space-y-3 p-5 text-xs">
            {liveDecision?.evidencePortfolio && liveDecision.evidencePortfolio.evaluations.length > 0 && (
              <div className="space-y-2">
                {liveDecision.evidencePortfolio.evaluations.map((ev) => (
                  <div
                    key={`${ev.gapId}-${ev.providerId ?? "free"}`}
                    className="rounded-[6px] border border-white/10 bg-black/40 p-3.5"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="font-medium text-white">
                        {ev.providerEns ?? "On-chain Mirror / RPC source"}
                      </span>
                      <StatusPill
                        tone={ev.decision === "acquire_x402" ? "ice" : "neutral"}
                      >
                        {explainEvsiDecision(ev.decision)}
                      </StatusPill>
                    </div>
                    <p className="mt-1 text-[var(--axiom-ink-secondary)]">{ev.reason}</p>
                  </div>
                ))}
              </div>
            )}

            {model.evidence.length === 0 && !liveDecision ? (
              <div className="py-4 text-center text-[var(--axiom-ink-secondary)]">
                No evidence records collected yet.
              </div>
            ) : (
              <div className="space-y-2">
                {model.evidence.map((ev) => (
                  <div
                    key={ev.id}
                    className="rounded-[6px] border border-white/10 bg-black/40 p-3.5"
                  >
                    <div className="flex flex-wrap items-start justify-between gap-2">
                      <div className="flex items-center gap-2 font-display text-xs font-semibold text-white">
                        <FileSearch className="h-3.5 w-3.5 text-[#AFDDFF]" />
                        <span>{ev.source}</span>
                      </div>
                      <StatusPill
                        tone={
                          ev.verificationStatus === "verified"
                            ? "success"
                            : ev.verificationStatus === "simulated"
                              ? "warn"
                              : "neutral"
                        }
                      >
                        {ev.verificationStatus}
                      </StatusPill>
                    </div>
                    <div className="mt-1 text-[var(--axiom-ink-secondary)]">
                      {ev.applicability} ({ev.freshnessLabel})
                    </div>
                  </div>
                ))}
              </div>
            )}

            <div className="flex flex-wrap items-center gap-4 pt-1">
              <Link
                href="/app/intelligence/evidence"
                className="inline-flex items-center gap-1.5 font-manrope text-xs font-medium text-[#AFDDFF] hover:underline"
              >
                Open Evidence Review
                <ArrowRight className="h-3.5 w-3.5" />
              </Link>
              <Link
                href="/app/trust"
                className="inline-flex items-center gap-1.5 font-manrope text-xs text-white/75 hover:text-[#AFDDFF]"
              >
                Trust Center
                <ArrowRight className="h-3.5 w-3.5" />
              </Link>
            </div>
          </Tabs.Content>

          {/* EXECUTION TAB */}
          <Tabs.Content value="execution" className="space-y-4 p-5 text-xs">
            {server.isGenuine && server.serverId && validLiveObjectiveId ? (
              <>
                <SwapPanel
                  workspaceId={server.serverId}
                  objectiveId={validLiveObjectiveId}
                  wallets={server.summary?.wallets ?? []}
                  onSettled={() => {
                    void server.refreshBalances();
                    void server.reload();
                  }}
                />
                <ExecutionLifecyclePanel
                  workspaceId={server.serverId}
                  objectiveId={validLiveObjectiveId}
                  decisionId={liveDecision?.id}
                  refreshToken={executionRefreshToken}
                  focus="intelligence"
                  onUpdated={() => {
                    void server.refreshBalances();
                    void server.reload();
                  }}
                />
              </>
            ) : (
              <div className="rounded-[6px] border border-white/10 bg-black/40 p-4 space-y-2">
                <div className="flex items-center justify-between">
                  <span className="font-medium text-white">Execution Status</span>
                  <StatusPill tone="neutral">
                    {model.execution.status.replace(/_/g, " ")}
                  </StatusPill>
                </div>
                <p className="text-[var(--axiom-ink-secondary)]">
                  Capital location: {model.execution.committedCapitalLocation} · Destination settled:{" "}
                  {model.execution.destinationSettled ? "Verified" : "Pending"}
                </p>
              </div>
            )}

            <Link
              href={
                model.selectedObjective
                  ? `/app/activity/execution?objective=${encodeURIComponent(
                      model.selectedObjective.id
                    )}`
                  : "/app/activity/execution"
              }
              className="inline-flex items-center gap-1.5 font-manrope text-xs font-medium text-[#AFDDFF] hover:underline"
            >
              Open Full Execution Workspace
              <ArrowRight className="h-3.5 w-3.5" />
            </Link>
          </Tabs.Content>

          {/* DECISION PROOF TAB */}
          <Tabs.Content value="proof" className="space-y-4 p-5 text-xs">
            {liveDecision?.debateAndProof.primaryVerification ? (
              <div className="space-y-3">
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <div className="rounded-[6px] border border-[var(--axiom-success)]/30 bg-[var(--axiom-success-dim)]/40 p-3.5">
                    <div className="font-medium text-[var(--axiom-success)]">
                      Passed Guardrails (
                      {liveDecision.debateAndProof.primaryVerification.verifiedConstraints.length})
                    </div>
                    <ul className="mt-2 space-y-1 text-white/85">
                      {liveDecision.debateAndProof.primaryVerification.verifiedConstraints.map(
                        (c) => (
                          <li key={c} className="flex items-start gap-1.5">
                            <CheckCircle2 className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[var(--axiom-success)]" />
                            <span>{c}</span>
                          </li>
                        )
                      )}
                    </ul>
                  </div>

                  <div className="rounded-[6px] border border-white/10 bg-black/40 p-3.5">
                    <div className="font-medium text-white">
                      Failed / Blocking Checks (
                      {liveDecision.debateAndProof.primaryVerification.failedConstraints.length})
                    </div>
                    {liveDecision.debateAndProof.primaryVerification.failedConstraints.length ===
                    0 ? (
                      <p className="mt-2 text-[var(--axiom-ink-secondary)]">
                        None — independent verification passed all constraints.
                      </p>
                    ) : (
                      <ul className="mt-2 space-y-1 text-[var(--axiom-warn)]">
                        {liveDecision.debateAndProof.primaryVerification.failedConstraints.map(
                          (c) => (
                            <li key={c} className="flex items-start gap-1.5">
                              <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                              <span>{c}</span>
                            </li>
                          )
                        )}
                      </ul>
                    )}
                  </div>
                </div>

                {liveDecision.debateAndProof.findings.length > 0 && (
                  <div className="rounded-[6px] border border-white/10 bg-black/40 p-3.5">
                    <div className="font-medium text-white">
                      Independent Review Findings
                    </div>
                    <ul className="mt-2 space-y-1.5 text-[var(--axiom-ink-secondary)]">
                      {liveDecision.debateAndProof.findings.map((f) => (
                        <li key={f.findingId}>
                          <strong className="text-white">{f.severity}:</strong> {f.description}
                        </li>
                      ))}
                    </ul>
                  </div>
                )}
              </div>
            ) : model.decision ? (
              <div className="space-y-3">
                <div className="rounded-[6px] border border-white/10 bg-black/40 p-3.5">
                  <div className="font-medium text-white">
                    Invalidation Conditions
                  </div>
                  <ul className="mt-2 space-y-1 text-[var(--axiom-ink-secondary)]">
                    {model.decision.invalidationConditions.map((cond) => (
                      <li key={cond} className="flex items-start gap-2">
                        <span className="mt-1.5 h-1.5 w-1.5 shrink-0 rounded-full bg-[#AFDDFF]" />
                        <span>{cond}</span>
                      </li>
                    ))}
                  </ul>
                </div>
              </div>
            ) : (
              <div className="rounded-[6px] border border-white/10 bg-black/40 p-4 text-[var(--axiom-ink-secondary)]">
                Policy guardrails: max {effectiveWorkspace.policy.maxPerOperationUsdc} USDC/op ·{" "}
                {effectiveWorkspace.policy.maxDailySpendUsdc} USDC/day ·{" "}
                {effectiveWorkspace.policy.requireHumanApproval
                  ? "Human approval required"
                  : "Policy-bounded"}
                . Run analysis to inspect full independent verification proof.
              </div>
            )}

            <div className="flex items-center gap-2 rounded-[6px] border border-white/10 bg-black/35 px-3.5 py-2.5 text-[var(--axiom-ink-secondary)]">
              <ShieldCheck className="h-4 w-4 shrink-0 text-[#AFDDFF]" />
              <span>
                Non-custodial boundary: connecting a wallet never grants automatic signing or transfer authority.
              </span>
            </div>
          </Tabs.Content>
        </Tabs.Root>
        </div>

        {/* (E) Expandable Advanced Technical Details */}
        {server.isGenuine && server.serverId && (
          <TechnicalDisclosure
            title="Advanced Technical Details"
            subtitle="World model state, calibration metrics, raw trace IDs, and infrastructure diagnostics"
          >
            <MonitoringStatus workspaceId={server.serverId} />
            <HederaDefiStatus workspaceId={server.serverId} />
            <WorldModelPanel
              workspaceId={server.serverId}
              objectiveId={model.selectedObjective?.id}
              focus="intelligence"
            />
            <IntelligenceDecisionPanel
              workspaceId={server.serverId}
              objectiveId={model.selectedObjective?.id}
              focus="intelligence"
            />
            {validLiveObjectiveId && (
              <AgentRunPanel
                workspaceId={server.serverId}
                objectiveId={validLiveObjectiveId}
              />
            )}
            {liveDecision && (
              <div className="rounded-[6px] border border-white/10 bg-black/40 p-3 font-mono-tabular text-[11px] text-white/75">
                Decision ID: {liveDecision.id} · World Rev: {liveDecision.worldRevisionHash} · Policy v
                {liveDecision.policyVersion}
              </div>
            )}
          </TechnicalDisclosure>
        )}
      </div>
    </PageContainer>
  );
}
