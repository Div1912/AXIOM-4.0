"use client";

import {
  Fragment,
  useCallback,
  useMemo,
  useState,
  useSyncExternalStore,
} from "react";
import Link from "next/link";
import {
  Activity,
  ArrowRight,
  Check,
  ChevronDown,
  ChevronUp,
  Copy,
  Download,
  ExternalLink,
  RefreshCw,
  Search,
  ShieldCheck,
} from "lucide-react";
import { PageContainer } from "@/components/app-shell/PageScaffold";
import { HcsAuditAnchorBar } from "@/components/execution/Web3InfraPanels";
import { WorldModelPanel } from "@/components/execution/WorldModelPanel";
import { ExecutionLifecyclePanel } from "@/components/execution/ExecutionLifecyclePanel";
import { IntelligenceDecisionPanel } from "@/components/intelligence/IntelligenceDecisionPanel";
import { useWallets } from "@/components/providers/WalletProvider";
import {
  CompactEmptyState,
  CompactErrorBanner,
  CompactLoadingSkeleton,
} from "@/components/ui/StatePanels";
import { SECTION_TABS } from "@/lib/app-navigation";
import {
  buildActivityAuditModel,
  serializeActivityCsv,
  type ActivityEventRow,
  type ActivityEventType,
  type ActivityStatusLabel,
  type ActivityTabKey,
  type HcsAuditRecordRow,
  type HcsRecordType,
} from "@/lib/activity-audit";
import { HEDERA_NETWORKS } from "@/lib/networks";
import {
  getAllObjectivesSnapshot,
  subscribeObjectivesStore,
  type StoredFinancialObjective,
} from "@/lib/objectives";
import {
  getAllPolicyHistorySnapshot,
  subscribePolicyHistoryStore,
  type PolicyChangeRecord,
} from "@/lib/settings-model";
import {
  getAllStoredObligationsSnapshot,
  subscribeTreasuryObligationsStore,
  type StoredTreasuryObligation,
} from "@/lib/treasury-management";
import { formatObjectiveDeadline } from "@/lib/treasury-overview";
import {
  getAllStoredProvidersSnapshot,
  subscribeTrustStore,
  type StoredTrustProvider,
} from "@/lib/trust-center";
import { useServerTreasury } from "@/lib/use-server-treasury";
import {
  getActiveWorkspaceSnapshot,
  subscribeWorkspaceStore,
} from "@/lib/workspace-storage";
import type { TreasuryWorkspace } from "@/types/onboarding";

const EMPTY_OBJECTIVES: StoredFinancialObjective[] = [];
const EMPTY_OBLIGATIONS: StoredTreasuryObligation[] = [];
const EMPTY_PROVIDERS: StoredTrustProvider[] = [];
const EMPTY_POLICY_HISTORY: PolicyChangeRecord[] = [];

const STATUS_BADGE: Record<ActivityStatusLabel, string> = {
  Verified:
    "border-[var(--axiom-success)]/35 bg-[var(--axiom-success-dim)] text-[var(--axiom-success)]",
  Recorded: "border-[#AFDDFF]/40 bg-[#AFDDFF]/10 text-[#AFDDFF]",
  Pending: "border-white/15 bg-black/50 text-white/75",
  "Awaiting Auth":
    "border-[var(--axiom-warn)]/40 bg-[var(--axiom-warn-dim)] text-[var(--axiom-warn)]",
  Failed:
    "border-[var(--axiom-danger)]/45 bg-[var(--axiom-danger-dim)] text-[var(--axiom-danger)]",
  Simulated:
    "border-[var(--axiom-warn)]/40 bg-[var(--axiom-warn-dim)] text-[var(--axiom-warn)]",
  Unverified: "border-white/15 bg-white/5 text-white/60",
};

function shortenId(id: string | null, len = 18): string {
  if (!id) return "None";
  if (id.length <= len) return id;
  return `${id.slice(0, 10)}...${id.slice(-6)}`;
}

function downloadBlob(filename: string, mime: string, content: string) {
  if (typeof window === "undefined") return;
  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}

export function ActivityAuditView({
  activeTab,
}: {
  activeTab: ActivityTabKey;
}) {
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
  const storedObligations = useSyncExternalStore<StoredTreasuryObligation[]>(
    subscribeTreasuryObligationsStore,
    getAllStoredObligationsSnapshot,
    () => EMPTY_OBLIGATIONS
  );
  const storedProviders = useSyncExternalStore<StoredTrustProvider[]>(
    subscribeTrustStore,
    getAllStoredProvidersSnapshot,
    () => EMPTY_PROVIDERS
  );
  const storedPolicyHistory = useSyncExternalStore<PolicyChangeRecord[]>(
    subscribePolicyHistoryStore,
    getAllPolicyHistorySnapshot,
    () => EMPTY_POLICY_HISTORY
  );

  const [nowMs, setNowMs] = useState(() => Date.now());
  const [searchQuery, setSearchQuery] = useState("");
  const [objectiveFilter, setObjectiveFilter] = useState("all");
  const [networkFilter, setNetworkFilter] = useState("all");
  const [typeFilter, setTypeFilter] = useState("all");
  const [statusFilter, setStatusFilter] = useState("all");
  const [dateRange, setDateRange] = useState<"all" | "24h" | "7d" | "30d">(
    "all"
  );

  const [expandedEventId, setExpandedEventId] = useState<string | null>(null);
  const [expandedAuditId, setExpandedAuditId] = useState<string | null>(null);
  const [evalExpanded, setEvalExpanded] = useState(false);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const server = useServerTreasury(workspace, { includeActivity: true });

  const refreshLiveActivity = useCallback(async () => {
    if (!server.isGenuine) return;
    setActionError(null);
    const err = await server.refreshBalances();
    if (err) setActionError(err);
    setNowMs(Date.now());
  }, [server]);

  const effectiveWorkspace = server.isGenuine ? (server.workspace ?? workspace) : workspace;
  const activeHedera = server.isGenuine ? server.hederaInspection : null;
  const activeUnichain = server.isGenuine ? server.unichainInspection : null;
  const activeTxFeed = server.isGenuine ? (server.activity?.transactions ?? null) : null;
  const effectiveObjectives = server.isGenuine ? server.objectives : storedObjectives;
  const effectiveObligations = server.isGenuine ? server.obligations : storedObligations;
  const effectivePolicyHistory = server.isGenuine ? server.policyHistory : storedPolicyHistory;
  const liveLoading = server.isGenuine && (server.status === "loading" || server.isRefreshing);
  const isRefreshing = server.isRefreshing;

  const model = useMemo(() => {
    if (!effectiveWorkspace) return null;
    const base = buildActivityAuditModel({
      workspace: effectiveWorkspace,
      wallets,
      hederaInspection: activeHedera,
      unichainInspection: activeUnichain,
      hederaTxFeed: activeTxFeed,
      storedObjectives: effectiveObjectives,
      storedObligations: effectiveObligations,
      storedProviders,
      storedPolicyHistory: effectivePolicyHistory,
    });
    if (!server.isGenuine || !server.activity) return base;

    const netName = HEDERA_NETWORKS[effectiveWorkspace.environment].name;
    const objNameById = new Map(effectiveObjectives.map((o) => [o.id, o.name]));
    const eventTypeLabel = (raw: string): ActivityEventType => {
      if (raw === "objective_created" || raw === "objective_updated") return "Financial objective created";
      if (raw === "wallet_associated" || raw === "wallet_updated") return "Provider authorization changed";
      if (raw === "policy_updated" || raw === "swap_authorized") return "Financial authorization requested";
      if (raw === "swap_submitted") return "Transaction submitted";
      if (raw === "swap_settled") return "Settlement verified";
      if (raw === "swap_reconciliation_required" || raw === "swap_failed") return "Recovery initiated";
      return "Financial evidence acquired";
    };
    const recordTypeLabel = (raw: string): HcsRecordType => {
      if (raw === "objective_definition") return "Objective definition";
      if (raw === "financial_state_snapshot") return "Financial state snapshot";
      if (raw === "financial_authorization") return "Financial authorization";
      if (raw === "execution_result") return "Execution result";
      return "Independent verification";
    };

    const submittedTx = (ev: { eventType: string; detail: Record<string, unknown> }) =>
      ["swap_submitted", "swap_settled", "swap_failed"].includes(ev.eventType) && typeof ev.detail.transactionId === "string" ? ev.detail.transactionId : null;
    const persistedEvents: ActivityEventRow[] = server.activity.events.map((ev) => ({
      id: `srv-ev-${ev.id}`,
      eventType: eventTypeLabel(ev.eventType),
      description: typeof ev.detail.message === "string"
        ? `${ev.detail.message} (${ev.stage})`
        : `${ev.eventType.replace(/_/g, " ")} (${ev.stage})`,
      objectiveId: ev.objectiveId,
      objectiveName: (ev.objectiveId && objNameById.get(ev.objectiveId)) || effectiveWorkspace.name,
      networkName: netName,
      timestampIso: ev.occurredAt,
      status: "Recorded",
      isSimulated: false,
      details: {
        sourceModule: "PostgreSQL Agent Event Log",
        policyContext: JSON.stringify(ev.detail),
        evidenceRef: ev.entityId,
        // Only events after submission carry a transaction that can exist on the explorer.
        txIdentifier: submittedTx(ev),
        explorerUrl: submittedTx(ev)
          ? `${HEDERA_NETWORKS[effectiveWorkspace.environment].explorerUrl}/transaction/${submittedTx(ev)!.replace("@", "-").replace(/\.(\d+)$/, "-$1")}`
          : null,
      },
    }));

    const persistedAudits: HcsAuditRecordRow[] = server.activity.auditRecords.map((rec) => ({
      id: `srv-aud-${rec.id}`,
      recordType: recordTypeLabel(rec.recordType),
      objectiveId: rec.objectiveId,
      objectiveName: (rec.objectiveId && objNameById.get(rec.objectiveId)) || effectiveWorkspace.name,
      hcsTopicId: rec.hcsTopicId,
      sequenceNumber: Number(rec.sequence),
      consensusTimestamp: rec.hcsConsensusTimestamp,
      localRecordHash: rec.recordHash,
      hcsAnchoredHash: rec.verifiedAt ? rec.recordHash : null,
      verificationStatus: rec.verifiedAt ? "Verified Anchored" : "Pending HCS Anchor",
      timestampIso: rec.createdAt,
      isSimulated: false,
      details: {
        recordedDecision: JSON.stringify(rec.payload),
        supportingEvidenceRefs: [],
        applicablePolicy: "Workspace Policy",
        strategyId: null,
        txReferences: [],
        integrityNote: rec.previousHash
          ? `Linked to prior hash ${rec.previousHash.slice(0, 14)}...`
          : "Genesis audit chain record",
      },
    }));

    const mergedEvents = [...persistedEvents, ...base.events];
    const mergedAudits = [...persistedAudits, ...base.auditRecords];
    return {
      ...base,
      events: mergedEvents,
      auditRecords: mergedAudits,
      metrics: {
        ...base.metrics,
        totalEvents: mergedEvents.length,
        verifiedRecords: mergedAudits.filter((r) => r.verificationStatus === "Verified Anchored").length,
        pendingAnchors: mergedAudits.filter((r) => r.verificationStatus === "Pending HCS Anchor").length,
      },
    };
  }, [
    activeHedera,
    activeTxFeed,
    activeUnichain,
    effectiveObligations,
    effectiveObjectives,
    effectivePolicyHistory,
    effectiveWorkspace,
    server.activity,
    server.isGenuine,
    storedProviders,
    wallets,
  ]);

  if (workspace === undefined) {
    return (
      <PageContainer layout="table">
        <CompactLoadingSkeleton rows={4} label="Loading activity..." />
      </PageContainer>
    );
  }

  if (!effectiveWorkspace || !model) return null;

  const hederaNet = HEDERA_NETWORKS[effectiveWorkspace.environment];

  const withinDateRange = (iso: string) => {
    if (dateRange === "all") return true;
    const ts = Date.parse(iso);
    if (!Number.isFinite(ts)) return true;
    const windowMs =
      dateRange === "24h"
        ? 86_400_000
        : dateRange === "7d"
          ? 7 * 86_400_000
          : 30 * 86_400_000;
    return nowMs - ts <= windowMs;
  };

  const q = searchQuery.trim().toLowerCase();

  const filteredEvents = model.events.filter((e) => {
    if (objectiveFilter !== "all" && e.objectiveId !== objectiveFilter) {
      return false;
    }
    if (networkFilter !== "all" && e.networkName !== networkFilter) {
      return false;
    }
    if (typeFilter !== "all" && e.eventType !== typeFilter) return false;
    if (statusFilter !== "all" && e.status !== statusFilter) return false;
    if (!withinDateRange(e.timestampIso)) return false;
    if (!q) return true;
    return (
      e.description.toLowerCase().includes(q) ||
      e.eventType.toLowerCase().includes(q) ||
      e.objectiveName.toLowerCase().includes(q) ||
      (e.details.txIdentifier ?? "").toLowerCase().includes(q)
    );
  });

  const filteredTransactions = model.transactions.filter((tx) => {
    if (networkFilter !== "all" && !tx.networkName.includes(networkFilter)) {
      return false;
    }
    if (!withinDateRange(tx.timestampIso)) return false;
    if (!q) return true;
    return (
      tx.txType.toLowerCase().includes(q) ||
      tx.networkName.toLowerCase().includes(q) ||
      (tx.transactionId ?? "").toLowerCase().includes(q) ||
      tx.details.objectiveName.toLowerCase().includes(q)
    );
  });

  const filteredAuditRecords = model.auditRecords.filter((rec) => {
    if (objectiveFilter !== "all" && rec.objectiveId !== objectiveFilter) {
      return false;
    }
    if (!withinDateRange(rec.timestampIso)) return false;
    if (!q) return true;
    return (
      rec.recordType.toLowerCase().includes(q) ||
      rec.objectiveName.toLowerCase().includes(q) ||
      rec.localRecordHash.toLowerCase().includes(q) ||
      rec.details.recordedDecision.toLowerCase().includes(q)
    );
  });

  const handleCopy = (id: string, value: string) => {
    if (typeof navigator !== "undefined" && navigator.clipboard) {
      navigator.clipboard.writeText(value).catch(() => {});
    }
    setCopiedId(id);
    window.setTimeout(
      () => setCopiedId((prev) => (prev === id ? null : prev)),
      1500
    );
  };

  const handleExportCsv = () => {
    const csv = serializeActivityCsv(model);
    downloadBlob(
      `axiom-${effectiveWorkspace.id}-activity.csv`,
      "text/csv;charset=utf-8",
      csv
    );
  };

  const handleExportJson = () => {
    const safePayload = {
      workspaceId: effectiveWorkspace.id,
      workspaceName: effectiveWorkspace.name,
      environment: effectiveWorkspace.environment,
      mode: effectiveWorkspace.mode,
      exportedAt: new Date(nowMs).toISOString(),
      events: model.events,
      transactions: model.transactions,
      auditRecords: model.auditRecords,
      evaluations: model.evaluations,
    };
    downloadBlob(
      `axiom-${effectiveWorkspace.id}-audit.json`,
      "application/json",
      JSON.stringify(safePayload, null, 2)
    );
  };

  const m = model.metrics;

  return (
    <PageContainer layout="table">
      <div className="space-y-4">
        {/* 1. Page Header + Contextual Tabs */}
        <div className="border-b border-white/10 pb-4">
          <div className="flex flex-col justify-between gap-3 lg:flex-row lg:items-end">
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2 font-mono-tabular text-[11px]">
                <span className="text-[#AFDDFF]">
                  [ ACTIVITY // AUDIT TRAIL ]
                </span>
                <span className="text-white/30">·</span>
                <span className="font-medium text-white">{effectiveWorkspace.name}</span>
                <span
                  className={`rounded-[3px] border px-1.5 py-0.5 text-[10px] ${
                    model.isDemo
                      ? "border-[var(--axiom-warn)]/40 bg-[var(--axiom-warn-dim)] text-[var(--axiom-warn)]"
                      : "border-white/15 bg-black/50 text-[#AFDDFF]"
                  }`}
                >
                  {model.isDemo ? "SIMULATION" : hederaNet.name.toUpperCase()}
                </span>
              </div>
              <h1 className="mt-1 font-graphik text-2xl tracking-tight text-white sm:text-[28px]">
                Activity
              </h1>
              <p className="mt-0.5 text-xs text-[var(--axiom-ink-secondary)]">
                Track every financial decision.
              </p>
            </div>

            <div className="flex shrink-0 flex-wrap items-center gap-2">
              {!model.isDemo && (
                <button
                  type="button"
                  disabled={isRefreshing || liveLoading}
                  onClick={refreshLiveActivity}
                  className="inline-flex min-h-[34px] items-center gap-1.5 rounded-[4px] border border-white/15 bg-black/55 px-3 font-manrope text-xs font-medium text-white hover:border-[#AFDDFF]/60 hover:text-[#AFDDFF] disabled:opacity-50"
                >
                  <RefreshCw
                    className={`h-3.5 w-3.5 ${
                      isRefreshing || liveLoading ? "animate-spin" : ""
                    }`}
                  />
                  Refresh
                </button>
              )}

              <button
                type="button"
                onClick={handleExportCsv}
                className="inline-flex min-h-[34px] items-center gap-1.5 rounded-[4px] border border-white/15 bg-black/55 px-3 font-manrope text-xs font-medium text-white hover:border-[#AFDDFF]/60 hover:text-[#AFDDFF]"
              >
                <Download className="h-3.5 w-3.5" />
                Export CSV
              </button>

              <button
                type="button"
                onClick={handleExportJson}
                className="inline-flex min-h-[34px] items-center gap-1.5 rounded-[4px] border border-white/15 bg-black/55 px-3 font-manrope text-xs font-medium text-white hover:border-[#AFDDFF]/60 hover:text-[#AFDDFF]"
              >
                <Download className="h-3.5 w-3.5" />
                Export JSON
              </button>
            </div>
          </div>

          <nav
            aria-label="Activity sections"
            className="mt-4 -mb-[17px] flex items-center gap-1 overflow-x-auto pb-px"
          >
            {SECTION_TABS.activity.map((tab) => {
              const tabKey = tab.href.includes("transactions")
                ? "transactions"
                : tab.href.includes("execution")
                  ? "execution"
                  : tab.href.includes("audit")
                    ? "audit"
                    : "all";
              const isCurrent = tabKey === activeTab;
              return (
                <Link
                  key={tab.href}
                  href={tab.href}
                  aria-current={isCurrent ? "page" : undefined}
                  className={`whitespace-nowrap border-b-2 px-3.5 py-2.5 font-manrope text-xs font-medium transition-colors ${
                    isCurrent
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
                  : "Unable to load persisted activity"
              }
              message={server.error ?? "Server activity lookup failed."}
              onRetry={() => void server.reload()}
              actionLabel={server.status === "unauthorized" ? "Sign in / Import" : undefined}
              actionHref={server.status === "unauthorized" ? "/onboarding" : undefined}
            />
          )}

        {server.isGenuine && server.serverId && (
          <HcsAuditAnchorBar workspaceId={server.serverId} auditRecords={server.activity?.auditRecords} />
        )}
        {server.isGenuine && server.serverId && (
          <WorldModelPanel workspaceId={server.serverId} focus="activity" />
        )}
        {server.isGenuine && server.serverId && (
          <IntelligenceDecisionPanel workspaceId={server.serverId} focus="activity" />
        )}
        {server.isGenuine && server.serverId && (
          <ExecutionLifecyclePanel workspaceId={server.serverId} focus="activity" compact />
        )}

        {actionError && (
          <CompactErrorBanner
            title="Balance refresh failed"
            message={actionError}
            onRetry={() => void refreshLiveActivity()}
          />
        )}

        {/* Live Mirror / RPC Failure Banner */}
        {!model.isDemo &&
          server.status === "ready" &&
          (activeHedera?.status === "error" ||
            activeUnichain?.status === "error" ||
            model.txFeedStatus === "error") && (
            <CompactErrorBanner
              title="Activity telemetry error"
              message="Unable to retrieve complete live transaction history or balances."
              technicalDetail={
                [
                  activeHedera?.error,
                  activeUnichain?.error,
                  activeTxFeed?.error,
                ]
                  .filter(Boolean)
                  .join(" · ") || null
              }
              onRetry={
                isRefreshing ? undefined : () => void refreshLiveActivity()
              }
            />
          )}

        {/* 2. Compact Metrics Strip */}
        <section
          aria-label="Activity metrics"
          className="grid grid-cols-2 gap-3 lg:grid-cols-4"
        >
          <div className="rounded-[6px] border border-white/12 bg-[#0B0E11]/78 px-4 py-3 backdrop-blur-md">
            <div className="font-mono-tabular text-[10px] uppercase text-[var(--axiom-ink-secondary)]">
              Total Events
            </div>
            <div className="mt-1 font-mono-tabular text-lg font-medium text-white">
              {m.totalEvents}
            </div>
          </div>
          <div className="rounded-[6px] border border-white/12 bg-[#0B0E11]/78 px-4 py-3 backdrop-blur-md">
            <div className="font-mono-tabular text-[10px] uppercase text-[var(--axiom-ink-secondary)]">
              Verified Records
            </div>
            <div className="mt-1 font-mono-tabular text-lg font-medium text-[#AFDDFF]">
              {m.verifiedRecords}
            </div>
          </div>
          <div className="rounded-[6px] border border-white/12 bg-[#0B0E11]/78 px-4 py-3 backdrop-blur-md">
            <div className="font-mono-tabular text-[10px] uppercase text-[var(--axiom-ink-secondary)]">
              Pending Operations
            </div>
            <div className="mt-1 font-mono-tabular text-lg font-medium text-white">
              {m.pendingOperations}
            </div>
          </div>
          <div className="rounded-[6px] border border-white/12 bg-[#0B0E11]/78 px-4 py-3 backdrop-blur-md">
            <div className="font-mono-tabular text-[10px] uppercase text-[var(--axiom-ink-secondary)]">
              Failed Operations
            </div>
            <div
              className={`mt-1 font-mono-tabular text-lg font-medium ${
                m.failedOperations > 0
                  ? "text-[var(--axiom-danger)]"
                  : "text-white"
              }`}
            >
              {m.failedOperations}
            </div>
          </div>
        </section>

        {/* 3. Shared Search & Filters Bar */}
        <section
          aria-label="Activity search and filters"
          className="flex flex-wrap items-center gap-2 rounded-[6px] border border-white/12 bg-[#0B0E11]/78 px-4 py-3 text-xs backdrop-blur-md"
        >
          <div className="relative min-w-[200px] flex-1">
            <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-white/45" />
            <input
              type="search"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Search decisions, tx IDs, or hashes..."
              aria-label="Search activity records"
              className="min-h-[32px] w-full rounded-[4px] border border-white/15 bg-black/55 pl-8 pr-2.5 text-xs text-white placeholder:text-white/40 focus:border-[#AFDDFF] focus:outline-none"
            />
          </div>

          <select
            aria-label="Filter by objective"
            value={objectiveFilter}
            onChange={(e) => setObjectiveFilter(e.target.value)}
            className="min-h-[32px] rounded-[4px] border border-white/15 bg-black/60 px-2.5 text-white"
          >
            <option value="all">All Objectives</option>
            {model.objectives.map((o) => (
              <option key={o.id} value={o.id}>
                {o.name}
              </option>
            ))}
          </select>

          <select
            aria-label="Filter by network"
            value={networkFilter}
            onChange={(e) => setNetworkFilter(e.target.value)}
            className="min-h-[32px] rounded-[4px] border border-white/15 bg-black/60 px-2.5 text-white"
          >
            <option value="all">All Networks</option>
            {model.networks.map((net) => (
              <option key={net} value={net}>
                {net}
              </option>
            ))}
          </select>

          {activeTab === "all" && (
            <>
              <select
                aria-label="Filter by event type"
                value={typeFilter}
                onChange={(e) => setTypeFilter(e.target.value)}
                className="min-h-[32px] rounded-[4px] border border-white/15 bg-black/60 px-2.5 text-white"
              >
                <option value="all">All Event Types</option>
                {Array.from(
                  new Set(model.events.map((e) => e.eventType))
                ).map((t) => (
                  <option key={t} value={t}>
                    {t}
                  </option>
                ))}
              </select>

              <select
                aria-label="Filter by status"
                value={statusFilter}
                onChange={(e) => setStatusFilter(e.target.value)}
                className="min-h-[32px] rounded-[4px] border border-white/15 bg-black/60 px-2.5 text-white"
              >
                <option value="all">All Statuses</option>
                <option value="Verified">Verified</option>
                <option value="Recorded">Recorded</option>
                <option value="Pending">Pending</option>
                <option value="Awaiting Auth">Awaiting Auth</option>
                <option value="Failed">Failed</option>
                <option value="Simulated">Simulated</option>
              </select>
            </>
          )}

          <select
            aria-label="Filter by date range"
            value={dateRange}
            onChange={(e) =>
              setDateRange(e.target.value as "all" | "24h" | "7d" | "30d")
            }
            className="min-h-[32px] rounded-[4px] border border-white/15 bg-black/60 px-2.5 text-white"
          >
            <option value="all">All Dates</option>
            <option value="24h">Last 24h</option>
            <option value="7d">Last 7d</option>
            <option value="30d">Last 30d</option>
          </select>
        </section>

        {/* TAB 1: ALL ACTIVITY */}
        {activeTab === "all" && (
          <section
            aria-label="Chronological financial activity"
            className="rounded-[6px] border border-white/12 bg-[#0B0E11]/78 backdrop-blur-md"
          >
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-white/10 px-4 py-3 text-xs">
              <div className="flex items-center gap-2">
                <Activity className="h-4 w-4 text-[#AFDDFF]" />
                <span className="font-display text-sm font-semibold text-white">
                  Activity Log ({filteredEvents.length})
                </span>
              </div>
              <div className="flex flex-wrap items-center gap-2 font-manrope text-[11px]">
                <Link
                  href="/app/activity/execution"
                  className="text-[#AFDDFF] hover:underline"
                >
                  Open Cross-Chain Execution →
                </Link>
              </div>
            </div>

            {filteredEvents.length === 0 ? (
              <CompactEmptyState
                icon={<Activity className="h-4 w-4 text-[#AFDDFF]" />}
                message={`No activity events match current filters for ${effectiveWorkspace.name}.`}
                actionLabel={
                  searchQuery ||
                  objectiveFilter !== "all" ||
                  networkFilter !== "all" ||
                  typeFilter !== "all" ||
                  statusFilter !== "all" ||
                  dateRange !== "all"
                    ? "Reset Filters"
                    : undefined
                }
                onAction={
                  searchQuery ||
                  objectiveFilter !== "all" ||
                  networkFilter !== "all" ||
                  typeFilter !== "all" ||
                  statusFilter !== "all" ||
                  dateRange !== "all"
                    ? () => {
                        setSearchQuery("");
                        setObjectiveFilter("all");
                        setNetworkFilter("all");
                        setTypeFilter("all");
                        setStatusFilter("all");
                        setDateRange("all");
                      }
                    : undefined
                }
              />
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full min-w-[760px] border-collapse text-left text-xs">
                  <thead>
                    <tr className="border-b border-white/10 font-mono-tabular text-[10px] uppercase text-[var(--axiom-ink-secondary)]">
                      <th className="px-4 py-2.5 font-medium">Event Type</th>
                      <th className="px-3 py-2.5 font-medium">Description</th>
                      <th className="px-3 py-2.5 font-medium">Objective / Target</th>
                      <th className="px-3 py-2.5 font-medium">Timestamp</th>
                      <th className="px-3 py-2.5 font-medium">Status</th>
                      <th className="px-4 py-2.5 text-right font-medium">Details</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-white/8">
                    {filteredEvents.map((ev) => {
                      const open = expandedEventId === ev.id;
                      return (
                        <Fragment key={ev.id}>
                          <tr
                            onClick={() =>
                              setExpandedEventId(open ? null : ev.id)
                            }
                            className="cursor-pointer transition-colors hover:bg-white/[0.03]"
                          >
                            <td className="px-4 py-3 font-medium text-white">
                              {ev.eventType}
                            </td>
                            <td className="px-3 py-3 text-[var(--axiom-ink-secondary)]">
                              {ev.description}
                            </td>
                            <td className="px-3 py-3 text-white/85">
                              {ev.objectiveName}
                            </td>
                            <td className="px-3 py-3 font-mono-tabular text-white/75">
                              {formatObjectiveDeadline(ev.timestampIso)}
                            </td>
                            <td className="px-3 py-3">
                              <span
                                className={`inline-block rounded-[3px] border px-1.5 py-0.5 font-mono-tabular text-[10px] ${STATUS_BADGE[ev.status]}`}
                              >
                                {ev.status}
                              </span>
                            </td>
                            <td className="px-4 py-3 text-right">
                              <button
                                type="button"
                                aria-expanded={open}
                                onClick={(e) => {
                                  e.stopPropagation();
                                  setExpandedEventId(open ? null : ev.id);
                                }}
                                className="inline-flex items-center gap-1 rounded-[3px] border border-white/12 bg-black/45 px-2 py-1 font-mono-tabular text-[10px] text-white/80 hover:border-[#AFDDFF]/50"
                              >
                                {open ? "Hide" : "Inspect"}
                                {open ? (
                                  <ChevronUp className="h-3 w-3" />
                                ) : (
                                  <ChevronDown className="h-3 w-3" />
                                )}
                              </button>
                            </td>
                          </tr>
                          {open && (
                            <tr className="bg-black/35">
                              <td
                                colSpan={6}
                                className="grid grid-cols-1 gap-3 px-4 py-3 text-xs sm:grid-cols-2 lg:grid-cols-4"
                              >
                                <div>
                                  <div className="font-mono-tabular text-[10px] uppercase text-[var(--axiom-ink-secondary)]">
                                    Source Module &amp; Network
                                  </div>
                                  <div className="mt-0.5 text-white">
                                    {ev.details.sourceModule} ({ev.networkName})
                                  </div>
                                </div>
                                <div>
                                  <div className="font-mono-tabular text-[10px] uppercase text-[var(--axiom-ink-secondary)]">
                                    Policy Context
                                  </div>
                                  <div className="mt-0.5 text-white/85">
                                    {ev.details.policyContext}
                                  </div>
                                </div>
                                <div>
                                  <div className="font-mono-tabular text-[10px] uppercase text-[var(--axiom-ink-secondary)]">
                                    Tx / Evidence Ref
                                  </div>
                                  <div className="mt-0.5 flex items-center gap-2 font-mono-tabular text-white/80">
                                    <span>
                                      {ev.details.txIdentifier
                                        ? shortenId(ev.details.txIdentifier)
                                        : ev.details.evidenceRef ?? "None"}
                                    </span>
                                    {ev.details.explorerUrl && (
                                      <a
                                        href={ev.details.explorerUrl}
                                        target="_blank"
                                        rel="noreferrer"
                                        className="text-[#AFDDFF] hover:underline"
                                      >
                                        <ExternalLink className="h-3 w-3" />
                                      </a>
                                    )}
                                  </div>
                                </div>
                                <div>
                                  <div className="font-mono-tabular text-[10px] uppercase text-[var(--axiom-ink-secondary)]">
                                    Traceability
                                  </div>
                                  <div className="mt-0.5 flex flex-wrap gap-2">
                                    <Link
                                      href={
                                        ev.objectiveId
                                          ? `/app/intelligence?objective=${encodeURIComponent(
                                              ev.objectiveId
                                            )}`
                                          : "/app/intelligence"
                                      }
                                      className="text-[#AFDDFF] hover:underline"
                                    >
                                      Intelligence
                                    </Link>
                                    <Link
                                      href={
                                        ev.objectiveId
                                          ? `/app/activity/execution?objective=${encodeURIComponent(
                                              ev.objectiveId
                                            )}`
                                          : "/app/activity/execution"
                                      }
                                      className="text-white/80 hover:text-[#AFDDFF]"
                                    >
                                      Execution
                                    </Link>
                                  </div>
                                </div>
                              </td>
                            </tr>
                          )}
                        </Fragment>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </section>
        )}

        {/* TAB 2: TRANSACTIONS */}
        {activeTab === "transactions" && (
          <section
            aria-label="Transaction history"
            className="rounded-[6px] border border-white/12 bg-[#0B0E11]/78 backdrop-blur-md"
          >
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-white/10 px-4 py-3 text-xs">
              <h2 className="font-display text-sm font-semibold text-white">
                Transactions ({filteredTransactions.length})
              </h2>
              <span className="font-mono-tabular text-[11px] text-[var(--axiom-ink-secondary)]">
                {model.isDemo
                  ? "Simulated schema only — zero executed tx hashes"
                  : liveLoading
                    ? "Querying Hedera Mirror transactions..."
                    : model.txFeedStatus === "error"
                      ? "Mirror query failed — real txs unavailable"
                      : `Verified Mirror Node feed (${hederaNet.shortName})`}
              </span>
            </div>

            {liveLoading ? (
              <div className="p-4">
                <CompactLoadingSkeleton
                  rows={4}
                  label="Fetching recent transactions from Hedera Mirror Node..."
                />
              </div>
            ) : filteredTransactions.length === 0 ? (
              <CompactEmptyState
                icon={<Search className="h-4 w-4 text-[#AFDDFF]" />}
                message="No submitted transfers, swaps, or evidence payments recorded yet."
                actionLabel={
                  searchQuery ||
                  objectiveFilter !== "all" ||
                  networkFilter !== "all" ||
                  dateRange !== "all"
                    ? "Reset Filters"
                    : undefined
                }
                onAction={
                  searchQuery ||
                  objectiveFilter !== "all" ||
                  networkFilter !== "all" ||
                  dateRange !== "all"
                    ? () => {
                        setSearchQuery("");
                        setObjectiveFilter("all");
                        setNetworkFilter("all");
                        setDateRange("all");
                      }
                    : undefined
                }
              />
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full min-w-[780px] border-collapse text-left text-xs">
                  <thead>
                    <tr className="border-b border-white/10 font-mono-tabular text-[10px] uppercase text-[var(--axiom-ink-secondary)]">
                      <th className="px-4 py-2.5 font-medium">Type</th>
                      <th className="px-3 py-2.5 font-medium">Asset / Target</th>
                      <th className="px-3 py-2.5 font-medium">Network</th>
                      <th className="px-3 py-2.5 font-medium">Transaction ID</th>
                      <th className="px-3 py-2.5 font-medium">Execution Cost</th>
                      <th className="px-3 py-2.5 font-medium">Timestamp</th>
                      <th className="px-3 py-2.5 font-medium">Status</th>
                      <th className="px-4 py-2.5 text-right font-medium">Explorer</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-white/8">
                    {filteredTransactions.map((tx) => {
                      const copied = copiedId === tx.id;
                      return (
                        <tr key={tx.id} className="hover:bg-white/[0.02]">
                          <td className="px-4 py-3 font-medium text-white">
                            {tx.txType}
                          </td>
                          <td className="px-3 py-3 text-white/85">
                            {tx.assetAndAmount}
                          </td>
                          <td className="px-3 py-3 text-[var(--axiom-ink-secondary)]">
                            {tx.networkName}
                          </td>
                          <td className="px-3 py-3 font-mono-tabular text-white/80">
                            {tx.transactionId ? (
                              <span className="inline-flex items-center gap-1.5">
                                <span>{shortenId(tx.transactionId, 20)}</span>
                                <button
                                  type="button"
                                  aria-label="Copy transaction ID"
                                  onClick={() =>
                                    handleCopy(tx.id, tx.transactionId ?? "")
                                  }
                                  className="text-white/50 hover:text-[#AFDDFF]"
                                >
                                  {copied ? (
                                    <Check className="h-3 w-3 text-[var(--axiom-success)]" />
                                  ) : (
                                    <Copy className="h-3 w-3" />
                                  )}
                                </button>
                              </span>
                            ) : (
                              "Unsubmitted"
                            )}
                          </td>
                          <td className="px-3 py-3 font-mono-tabular text-white">
                            {tx.executionCostLabel}
                          </td>
                          <td className="px-3 py-3 font-mono-tabular text-white/75">
                            {formatObjectiveDeadline(tx.timestampIso)}
                          </td>
                          <td className="px-3 py-3">
                            <span
                              className={`inline-block rounded-[3px] border px-1.5 py-0.5 font-mono-tabular text-[10px] ${
                                tx.status === "Confirmed"
                                  ? STATUS_BADGE.Verified
                                  : tx.status === "Failed"
                                    ? STATUS_BADGE.Failed
                                    : STATUS_BADGE.Simulated
                              }`}
                            >
                              {tx.status}
                            </span>
                          </td>
                          <td className="px-4 py-3 text-right">
                            {tx.explorerUrl ? (
                              <a
                                href={tx.explorerUrl}
                                target="_blank"
                                rel="noreferrer"
                                className="inline-flex items-center gap-1 font-mono-tabular text-[11px] text-[#AFDDFF] hover:underline"
                              >
                                HashScan
                                <ExternalLink className="h-3 w-3" />
                              </a>
                            ) : (
                              <span className="font-mono-tabular text-white/40">
                                —
                              </span>
                            )}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </section>
        )}

        {/* TAB 3: HCS AUDIT TRAIL & POST-EXECUTION EVALUATION */}
        {activeTab === "audit" && (
          <div className="space-y-4">
            <section
              aria-label="HCS Audit Trail"
              className="rounded-[6px] border border-white/12 bg-[#0B0E11]/78 backdrop-blur-md"
            >
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-white/10 px-4 py-3 text-xs">
                <div className="flex items-center gap-2">
                  <ShieldCheck className="h-4 w-4 text-[#AFDDFF]" />
                  <h2 className="font-display text-sm font-semibold text-white">
                    Hedera Consensus Service Records ({filteredAuditRecords.length})
                  </h2>
                </div>
                <span className="font-mono-tabular text-[10px] text-[var(--axiom-warn)]">
                  HCS Publishing Offline (Phase 03.11) · Anchoring verifies ordering, not correctness
                </span>
              </div>

              {filteredAuditRecords.length === 0 ? (
                <CompactEmptyState
                  icon={<ShieldCheck className="h-4 w-4 text-[#AFDDFF]" />}
                  message={`No local audit decision records exist yet for ${effectiveWorkspace.name}.`}
                  actionLabel="Create Objective"
                  actionHref="/app/intelligence/objectives/new"
                />
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full min-w-[820px] border-collapse text-left text-xs">
                    <thead>
                      <tr className="border-b border-white/10 font-mono-tabular text-[10px] uppercase text-[var(--axiom-ink-secondary)]">
                        <th className="px-4 py-2.5 font-medium">Record Type</th>
                        <th className="px-3 py-2.5 font-medium">Objective</th>
                        <th className="px-3 py-2.5 font-medium">HCS Topic</th>
                        <th className="px-3 py-2.5 font-medium">Seq #</th>
                        <th className="px-3 py-2.5 font-medium">Consensus Time</th>
                        <th className="px-3 py-2.5 font-medium">Local Hash</th>
                        <th className="px-3 py-2.5 font-medium">Status</th>
                        <th className="px-4 py-2.5 text-right font-medium">Trace</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-white/8">
                      {filteredAuditRecords.map((rec) => {
                        const open = expandedAuditId === rec.id;
                        const copied = copiedId === rec.id;
                        const qObj = rec.objectiveId
                          ? `?objective=${encodeURIComponent(rec.objectiveId)}`
                          : "";
                        return (
                          <Fragment key={rec.id}>
                            <tr
                              onClick={() =>
                                setExpandedAuditId(open ? null : rec.id)
                              }
                              className="cursor-pointer transition-colors hover:bg-white/[0.03]"
                            >
                              <td className="px-4 py-3 font-medium text-white">
                                {rec.recordType}
                              </td>
                              <td className="px-3 py-3 text-white/85">
                                {rec.objectiveName}
                              </td>
                              <td className="px-3 py-3 font-mono-tabular text-white/60">
                                {rec.hcsTopicId ?? "Pending"}
                              </td>
                              <td className="px-3 py-3 font-mono-tabular text-white/60">
                                {rec.sequenceNumber ?? "—"}
                              </td>
                              <td className="px-3 py-3 font-mono-tabular text-white/60">
                                {rec.consensusTimestamp ?? "Unanchored"}
                              </td>
                              <td className="px-3 py-3 font-mono-tabular text-[#AFDDFF]">
                                <span className="inline-flex items-center gap-1.5">
                                  <span>{shortenId(rec.localRecordHash, 22)}</span>
                                  <button
                                    type="button"
                                    aria-label="Copy local record hash"
                                    onClick={(e) => {
                                      e.stopPropagation();
                                      handleCopy(rec.id, rec.localRecordHash);
                                    }}
                                    className="text-white/50 hover:text-[#AFDDFF]"
                                  >
                                    {copied ? (
                                      <Check className="h-3 w-3 text-[var(--axiom-success)]" />
                                    ) : (
                                      <Copy className="h-3 w-3" />
                                    )}
                                  </button>
                                </span>
                              </td>
                              <td className="px-3 py-3">
                                <span className="inline-block rounded-[3px] border border-[var(--axiom-warn)]/40 bg-[var(--axiom-warn-dim)] px-1.5 py-0.5 font-mono-tabular text-[10px] text-[var(--axiom-warn)]">
                                  {rec.verificationStatus}
                                </span>
                              </td>
                              <td className="px-4 py-3 text-right">
                                <button
                                  type="button"
                                  aria-expanded={open}
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    setExpandedAuditId(open ? null : rec.id);
                                  }}
                                  className="inline-flex items-center gap-1 rounded-[3px] border border-white/12 bg-black/45 px-2 py-1 font-mono-tabular text-[10px] text-white/80 hover:border-[#AFDDFF]/50"
                                >
                                  {open ? "Hide" : "Inspect"}
                                  {open ? (
                                    <ChevronUp className="h-3 w-3" />
                                  ) : (
                                    <ChevronDown className="h-3 w-3" />
                                  )}
                                </button>
                              </td>
                            </tr>
                            {open && (
                              <tr className="bg-black/35">
                                <td colSpan={8} className="space-y-3 px-4 py-3 text-xs">
                                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
                                    <div>
                                      <div className="font-mono-tabular text-[10px] uppercase text-[var(--axiom-ink-secondary)]">
                                        Recorded Decision
                                      </div>
                                      <div className="mt-0.5 text-white">
                                        {rec.details.recordedDecision}
                                      </div>
                                    </div>
                                    <div>
                                      <div className="font-mono-tabular text-[10px] uppercase text-[var(--axiom-ink-secondary)]">
                                        Policy &amp; Evidence Refs
                                      </div>
                                      <div className="mt-0.5 text-white/85">
                                        {rec.details.applicablePolicy} · Refs:{" "}
                                        {rec.details.supportingEvidenceRefs.length > 0
                                          ? rec.details.supportingEvidenceRefs.join(", ")
                                          : "None"}
                                      </div>
                                    </div>
                                    <div>
                                      <div className="font-mono-tabular text-[10px] uppercase text-[var(--axiom-ink-secondary)]">
                                        Hash Comparison
                                      </div>
                                      <div className="mt-0.5 font-mono-tabular text-[11px] text-white/80">
                                        Local: {shortenId(rec.localRecordHash, 24)}
                                        <br />
                                        HCS:{" "}
                                        {rec.hcsAnchoredHash ??
                                          "Unanchored (HCS offline)"}
                                      </div>
                                    </div>
                                    <div>
                                      <div className="font-mono-tabular text-[10px] uppercase text-[var(--axiom-ink-secondary)]">
                                        Integrity Note
                                      </div>
                                      <div className="mt-0.5 text-[var(--axiom-ink-secondary)]">
                                        {rec.details.integrityNote}
                                      </div>
                                    </div>
                                  </div>

                                  <div className="flex flex-wrap items-center gap-2 border-t border-white/10 pt-2 text-[11px]">
                                    <span className="font-mono-tabular text-[10px] uppercase text-[var(--axiom-ink-secondary)]">
                                      Traceability:
                                    </span>
                                    <Link
                                      href={`/app/intelligence${qObj}`}
                                      className="text-[#AFDDFF] hover:underline"
                                    >
                                      Objective
                                    </Link>
                                    <Link
                                      href={`/app/intelligence/strategies${qObj}`}
                                      className="text-[#AFDDFF] hover:underline"
                                    >
                                      Strategy Lab
                                    </Link>
                                    <Link
                                      href={`/app/intelligence/digital-twin${qObj}`}
                                      className="text-[#AFDDFF] hover:underline"
                                    >
                                      Digital Twin
                                    </Link>
                                    <Link
                                      href="/app/trust"
                                      className="text-[#AFDDFF] hover:underline"
                                    >
                                      Trust Center
                                    </Link>
                                    <Link
                                      href={`/app/activity/execution${qObj}`}
                                      className="text-[#AFDDFF] hover:underline"
                                    >
                                      Execution
                                    </Link>
                                    <Link
                                      href="/app/treasury"
                                      className="text-[#AFDDFF] hover:underline"
                                    >
                                      Treasury
                                    </Link>
                                  </div>
                                </td>
                              </tr>
                            )}
                          </Fragment>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              )}
            </section>

            {/* Expandable Post-Execution Evaluation (Decision Regret Engine / Adaptive World Model) */}
            <section
              aria-label="Post-execution evaluation"
              className="rounded-[6px] border border-white/12 bg-[#0B0E11]/78 backdrop-blur-md"
            >
              <button
                type="button"
                aria-expanded={evalExpanded}
                onClick={() => setEvalExpanded((v) => !v)}
                className="flex w-full items-center justify-between gap-3 px-4 py-3 text-left text-xs hover:bg-white/[0.02]"
              >
                <div>
                  <span className="font-display text-sm font-semibold text-white">
                    Post-Execution Evaluation
                  </span>
                  <span className="ml-2 font-mono-tabular text-[10px] text-[var(--axiom-ink-secondary)]">
                    Decision Regret Engine &amp; Adaptive Financial World Model
                  </span>
                </div>
                <span className="inline-flex items-center gap-1 font-manrope text-xs text-[#AFDDFF]">
                  {evalExpanded ? "Hide" : "Expand"}
                  {evalExpanded ? (
                    <ChevronUp className="h-3.5 w-3.5" />
                  ) : (
                    <ChevronDown className="h-3.5 w-3.5" />
                  )}
                </span>
              </button>

              {evalExpanded && (
                <div className="space-y-2.5 border-t border-white/10 bg-black/35 p-4 text-xs">
                  {model.evaluations.length === 0 ? (
                    <p className="text-[var(--axiom-ink-secondary)]">
                      No objective selected for counterfactual regret evaluation.
                    </p>
                  ) : (
                    model.evaluations.map((ev) => (
                      <div
                        key={ev.id}
                        className="grid grid-cols-1 gap-3 rounded-[4px] border border-white/10 bg-black/45 p-3 sm:grid-cols-2 lg:grid-cols-4"
                      >
                        <div>
                          <div className="font-mono-tabular text-[10px] uppercase text-[var(--axiom-ink-secondary)]">
                            Cost (Predicted vs Actual)
                          </div>
                          <div className="mt-0.5 font-mono-tabular text-white">
                            {ev.predictedCostLabel} / {ev.actualCostLabel}
                          </div>
                        </div>
                        <div>
                          <div className="font-mono-tabular text-[10px] uppercase text-[var(--axiom-ink-secondary)]">
                            Time (Predicted vs Actual)
                          </div>
                          <div className="mt-0.5 font-mono-tabular text-white">
                            {ev.predictedTimeLabel} / {ev.actualTimeLabel}
                          </div>
                        </div>
                        <div>
                          <div className="font-mono-tabular text-[10px] uppercase text-[var(--axiom-ink-secondary)]">
                            Settlement (Expected vs Verified)
                          </div>
                          <div className="mt-0.5 font-mono-tabular text-white">
                            {ev.expectedSettlementLabel} /{" "}
                            {ev.actualSettlementLabel}
                          </div>
                        </div>
                        <div>
                          <div className="font-mono-tabular text-[10px] uppercase text-[var(--axiom-ink-secondary)]">
                            Decision Regret &amp; Calibration
                          </div>
                          <div className="mt-0.5 text-[var(--axiom-ink-secondary)]">
                            {ev.estimatedRegretLabel} · {ev.modelUpdateStatus}
                          </div>
                        </div>
                      </div>
                    ))
                  )}
                </div>
              )}
            </section>
          </div>
        )}

        {/* Contextual Quick Navigation */}
        <section
          aria-label="Activity contextual actions"
          className="flex flex-wrap items-center justify-between gap-2 rounded-[6px] border border-white/12 bg-[#0B0E11]/78 px-4 py-3 text-xs backdrop-blur-md"
        >
          <span className="text-[var(--axiom-ink-secondary)]">
            HCS consensus logging, regret calibration, and execution signing remain offline until Phase 04+.
          </span>
          <div className="flex flex-wrap items-center gap-2">
            <Link
              href="/app/activity/execution"
              className="inline-flex items-center gap-1 rounded-[4px] bg-[#AFDDFF] px-3 py-1.5 font-manrope font-medium text-black hover:bg-[#c8e8ff]"
            >
              Execution Monitor
              <ArrowRight className="h-3.5 w-3.5" />
            </Link>
          </div>
        </section>
      </div>
    </PageContainer>
  );
}
