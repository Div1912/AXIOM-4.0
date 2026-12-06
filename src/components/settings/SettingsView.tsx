"use client";

import { MonitoringControls } from "@/components/monitoring/MonitoringStatus";
import { AgentIdentityControlPanel } from "@/components/execution/Web3InfraPanels";
import { useMemo, useState, useSyncExternalStore } from "react";
import Link from "next/link";
import {
  AlertTriangle,
  ArrowRight,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  History,
  Lock,
  PauseCircle,
  RotateCcw,
  Save,
  ShieldAlert,
  ShieldCheck,
  Sliders,
  Wallet,
} from "lucide-react";
import { PageContainer } from "@/components/app-shell/PageScaffold";
import { WalletConnectionDialog } from "@/components/onboarding/WalletConnectionDialog";
import { useWallets } from "@/components/providers/WalletProvider";
import {
  CompactErrorBanner,
  CompactLoadingSkeleton,
} from "@/components/ui/StatePanels";
import { HEDERA_NETWORKS } from "@/lib/networks";
import {
  appendPolicyHistoryRecords,
  buildApprovedInfrastructure,
  buildNextWorkspaceFromDraft,
  createSettingsDraft,
  getAllPolicyHistorySnapshot,
  getAppPreferencesSnapshot,
  getSidebarCollapsedSnapshot,
  getWalletAuthoritySummary,
  saveAppPreferences,
  setSidebarCollapsedPref,
  subscribePolicyHistoryStore,
  subscribePreferencesStore,
  validateSettingsDraft,
  type AppPreferences,
  type PolicyChangeRecord,
  type SettingsDraft,
  type SettingsTabKey,
} from "@/lib/settings-model";
import { formatObjectiveDeadline } from "@/lib/treasury-overview";
import { useServerTreasury } from "@/lib/use-server-treasury";
import {
  addWorkspaceWallet,
  createWorkspacePolicy,
  updateWorkspaceMetadata,
} from "@/lib/workspace-api";
import {
  getActiveWorkspaceSnapshot,
  subscribeWorkspaceStore,
  upsertWorkspace,
} from "@/lib/workspace-storage";
import type {
  DisplayCurrency,
  HederaEnvironment,
  SettlementAsset,
  TreasuryWorkspace,
  UnichainEnvironment,
} from "@/types/onboarding";

const EMPTY_HISTORY: PolicyChangeRecord[] = [];
const SIDEBAR_PREF_EVENT = "axiom-sidebar-pref-change";

function subscribeSidebar(cb: () => void) {
  if (typeof window === "undefined") return () => {};
  window.addEventListener("storage", cb);
  window.addEventListener(SIDEBAR_PREF_EVENT, cb);
  return () => {
    window.removeEventListener("storage", cb);
    window.removeEventListener(SIDEBAR_PREF_EVENT, cb);
  };
}

export function SettingsView() {
  const { wallets } = useWallets();

  const workspace = useSyncExternalStore<TreasuryWorkspace | null | undefined>(
    subscribeWorkspaceStore,
    getActiveWorkspaceSnapshot,
    () => undefined
  );
  const prefs = useSyncExternalStore<AppPreferences>(
    subscribePreferencesStore,
    getAppPreferencesSnapshot,
    () => ({
      timezone: "local",
      numberFormat: "standard",
      notifyFinancial: true,
      notifyEvidenceExpiry: true,
      notifyExecutionSettlement: true,
    })
  );
  const sidebarCollapsed = useSyncExternalStore<boolean>(
    subscribeSidebar,
    getSidebarCollapsedSnapshot,
    () => false
  );
  const history = useSyncExternalStore<PolicyChangeRecord[]>(
    subscribePolicyHistoryStore,
    getAllPolicyHistorySnapshot,
    () => EMPTY_HISTORY
  );
  const server = useServerTreasury(workspace, { includePolicies: true });

  if (workspace === undefined || (server.isGenuine && server.status === "loading")) {
    return (
      <PageContainer layout="management">
        <CompactLoadingSkeleton rows={4} label="Loading workspace policy settings..." />
      </PageContainer>
    );
  }

  if (!workspace) return null;

  if (server.isGenuine && (server.status === "unauthorized" || server.status === "error")) {
    return (
      <PageContainer layout="management">
        <CompactErrorBanner
          title={
            server.status === "unauthorized"
              ? "Workspace authentication required"
              : "Unable to load persisted settings"
          }
          message={server.error ?? "Server authentication check failed."}
          onRetry={() => void server.reload()}
          actionLabel={server.status === "unauthorized" ? "Sign in / Import" : undefined}
          actionHref={server.status === "unauthorized" ? "/onboarding" : undefined}
        />
      </PageContainer>
    );
  }

  const effectiveWorkspace = server.isGenuine ? (server.workspace ?? workspace) : workspace;
  const effectiveHistory = server.isGenuine ? server.policyHistory : history;
  const activePolicyVersion = server.policyVersions[0]?.version ?? 0;

  return (
    <SettingsInner
      key={`${effectiveWorkspace.id}:${activePolicyVersion}:${effectiveWorkspace.updatedAt}`}
      workspace={effectiveWorkspace}
      prefs={prefs}
      sidebarCollapsed={sidebarCollapsed}
      history={effectiveHistory}
      wallets={wallets}
      server={server}
    />
  );
}

function SettingsInner({
  workspace,
  prefs,
  sidebarCollapsed,
  history,
  wallets,
  server,
}: {
  workspace: TreasuryWorkspace;
  prefs: AppPreferences;
  sidebarCollapsed: boolean;
  history: PolicyChangeRecord[];
  wallets: ReturnType<typeof useWallets>["wallets"];
  server: ReturnType<typeof useServerTreasury>;
}) {
  const [activeTab, setActiveTab] = useState<SettingsTabKey>("policies");
  const [draft, setDraft] = useState<SettingsDraft>(() =>
    createSettingsDraft(workspace, prefs, sidebarCollapsed)
  );
  const [errors, setErrors] = useState<string[]>([]);
  const [statusNotice, setStatusNotice] = useState<string | null>(null);
  const [confirmSensitive, setConfirmSensitive] = useState<string | null>(null);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [walletDialogOpen, setWalletDialogOpen] = useState(false);
  const [isSaving, setIsSaving] = useState(false);

  const baselineDraft = useMemo(
    () => createSettingsDraft(workspace, prefs, sidebarCollapsed),
    [prefs, sidebarCollapsed, workspace]
  );

  const isDirty = useMemo(
    () => JSON.stringify(draft) !== JSON.stringify(baselineDraft),
    [baselineDraft, draft]
  );

  const hederaNet = HEDERA_NETWORKS[workspace.environment];
  const infraRows = useMemo(
    () => buildApprovedInfrastructure(workspace),
    [workspace]
  );
  const authority = useMemo(
    () => getWalletAuthoritySummary(workspace, wallets),
    [wallets, workspace]
  );

  const workspaceHistory = useMemo(
    () =>
      history.filter(
        (h) =>
          h.workspaceId === workspace.id &&
          h.mode === workspace.mode &&
          h.environment === workspace.environment
      ),
    [history, workspace.environment, workspace.id, workspace.mode]
  );

  const commitSave = async (bypassConfirm = false) => {
    if (isSaving) return;
    setStatusNotice(null);
    const validationErrs = validateSettingsDraft(draft);
    if (validationErrs.length > 0) {
      setErrors(validationErrs);
      return;
    }
    setErrors([]);

    const weakenedGuard =
      (workspace.policy.requireHumanApproval && !draft.requireHumanApproval) ||
      (!workspace.policy.allowCrossChainFunding && draft.allowCrossChainFunding) ||
      (!(workspace.policy.allowX402Evidence ?? false) && draft.allowX402Evidence) ||
      workspace.environment !== draft.environment ||
      workspace.settlementAccountId !== draft.settlementAccountId.trim();

    if (!bypassConfirm && weakenedGuard) {
      setConfirmSensitive(
        server.isGenuine
          ? "You modified security boundaries (human approval, cross-chain access, or x402 billing). A new immutable policy version will be persisted and enforced prior to any execution."
          : "You modified security boundaries (human approval, cross-chain access, x402 billing, or settlement account/environment). Changes save locally and require independent backend enforcement before execution."
      );
      return;
    }

    const { nextWorkspace, nextPrefs, changes, envOrAccountChanged } =
      buildNextWorkspaceFromDraft(workspace, draft);

    if (server.isGenuine) {
      if (!server.serverId) {
        setErrors([server.error ?? "Workspace session not authenticated."]);
        return;
      }
      setIsSaving(true);
      try {
        const metadataChanged =
          nextWorkspace.name !== workspace.name ||
          nextWorkspace.defaultSettlementAsset !== workspace.defaultSettlementAsset ||
          nextWorkspace.displayCurrency !== workspace.displayCurrency;
        if (metadataChanged) {
          const metaRes = await updateWorkspaceMetadata(server.serverId, {
            name: nextWorkspace.name,
            settlementAsset: nextWorkspace.defaultSettlementAsset,
            displayCurrency: nextWorkspace.displayCurrency,
          });
          if ("error" in metaRes) {
            setErrors([metaRes.error.message]);
            return;
          }
        }

        const safePolicy = {
          ...nextWorkspace.policy,
          delegatedExecutionRequested: false,
        };
        const policyChanged =
          JSON.stringify(safePolicy) !== JSON.stringify(workspace.policy);
        if (policyChanged) {
          const polRes = await createWorkspacePolicy(server.serverId, safePolicy);
          if ("error" in polRes) {
            setErrors([polRes.error.message]);
            return;
          }
        }

        const nextExt = (nextWorkspace.externalFundingAccountAddress ?? "").trim();
        const prevExt = (workspace.externalFundingAccountAddress ?? "").trim();
        if (nextExt && nextExt.toLowerCase() !== prevExt.toLowerCase()) {
          const walRes = await addWorkspaceWallet(server.serverId, {
            network: nextWorkspace.externalFundingEnvironment ?? "unichain-sepolia",
            address: nextExt,
            role: "read_only",
          });
          if ("error" in walRes) {
            setErrors([walRes.error.message]);
            return;
          }
        }

        saveAppPreferences(nextPrefs);
        if (draft.sidebarCollapsed !== sidebarCollapsed) {
          setSidebarCollapsedPref(draft.sidebarCollapsed);
        }
        setConfirmSensitive(null);
        await server.reload();
        setStatusNotice(
          "Saved persisted policy and workspace settings — backend enforcement applies prior to any execution."
        );
      } finally {
        setIsSaving(false);
      }
      return;
    }

    upsertWorkspace(nextWorkspace);
    saveAppPreferences(nextPrefs);
    if (draft.sidebarCollapsed !== sidebarCollapsed) {
      setSidebarCollapsedPref(draft.sidebarCollapsed);
    }
    appendPolicyHistoryRecords(changes);
    setConfirmSensitive(null);
    setStatusNotice(
      envOrAccountChanged
        ? "Workspace configuration saved locally; incompatible cross-chain permissions were reset."
        : "Saved locally — independent backend enforcement applies prior to any execution."
    );
  };

  const handleDiscard = () => {
    setDraft(baselineDraft);
    setErrors([]);
    setConfirmSensitive(null);
    setStatusNotice("Discarded unsaved edits.");
  };

  const handleEmergencyRestrictCrossChain = () => {
    setDraft((prev) => ({
      ...prev,
      allowCrossChainFunding: false,
      allowMixedFunding: false,
      allowUniswapSourcing: false,
    }));
    setStatusNotice("Cross-chain permissions staged as disabled — click Save Changes.");
  };

  return (
    <PageContainer layout="management">
      <div className="space-y-4">
        {/* 1. Page Header + Contextual Save/Discard + Tabs */}
        <div className="border-b border-white/10 pb-4">
          <div className="flex flex-col justify-between gap-3 lg:flex-row lg:items-end">
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2 font-mono-tabular text-[11px]">
                <span className="text-[#AFDDFF]">
                  [ SETTINGS // PERMISSIONS ]
                </span>
                <span className="text-white/30">·</span>
                <span className="font-medium text-white">{workspace.name}</span>
                <span
                  className={`rounded-[3px] border px-1.5 py-0.5 text-[10px] ${
                    workspace.mode === "demo"
                      ? "border-[var(--axiom-warn)]/40 bg-[var(--axiom-warn-dim)] text-[var(--axiom-warn)]"
                      : "border-white/15 bg-black/50 text-[#AFDDFF]"
                  }`}
                >
                  {workspace.mode === "demo"
                    ? "SIMULATION"
                    : hederaNet.name.toUpperCase()}
                </span>
                {isDirty && (
                  <span className="rounded-[3px] border border-[var(--axiom-warn)]/45 bg-[var(--axiom-warn-dim)] px-1.5 py-0.5 text-[10px] text-[var(--axiom-warn)]">
                    UNSAVED CHANGES
                  </span>
                )}
              </div>
              <h1 className="mt-1 font-graphik text-2xl tracking-tight text-white sm:text-[28px]">
                Settings
              </h1>
              <p className="mt-0.5 text-xs text-[var(--axiom-ink-secondary)]">
                Control your financial workspace.
              </p>
            </div>

            <div className="flex shrink-0 flex-wrap items-center gap-2">
              <button
                type="button"
                disabled={!isDirty || isSaving}
                onClick={handleDiscard}
                className="inline-flex min-h-[36px] items-center gap-1.5 rounded-[4px] border border-white/15 bg-black/55 px-3 font-manrope text-xs font-medium text-white hover:border-white/35 disabled:opacity-45"
              >
                <RotateCcw className="h-3.5 w-3.5" />
                Discard
              </button>
              <button
                type="button"
                disabled={!isDirty || isSaving}
                onClick={() => void commitSave(false)}
                className="inline-flex min-h-[36px] items-center gap-1.5 rounded-[4px] bg-[#AFDDFF] px-3.5 font-manrope text-xs font-medium text-black hover:bg-[#c8e8ff] disabled:opacity-45"
              >
                <Save className="h-3.5 w-3.5" />
                {isSaving ? "Saving..." : "Save Changes"}
              </button>
            </div>
          </div>

          <nav
            aria-label="Settings sections"
            className="mt-4 -mb-[17px] flex items-center gap-1 overflow-x-auto pb-px"
          >
            {(
              [
                ["policies", "Financial Policies"],
                ["permissions", "Permissions"],
                ["workspace", "Workspace"],
                ["preferences", "Preferences"],
              ] as const
            ).map(([key, label]) => {
              const active = activeTab === key;
              return (
                <button
                  key={key}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  onClick={() => setActiveTab(key)}
                  className={`whitespace-nowrap border-b-2 px-3.5 py-2.5 font-manrope text-xs font-medium transition-colors ${
                    active
                      ? "border-[#AFDDFF] text-white"
                      : "border-transparent text-[var(--axiom-ink-secondary)] hover:border-white/20 hover:text-white"
                  }`}
                >
                  {label}
                </button>
              );
            })}
          </nav>
        </div>

        {/* Validation Errors & Save Feedback */}
        {errors.length > 0 && (
          <div className="rounded-[6px] border border-[var(--axiom-danger)]/45 bg-[var(--axiom-danger-dim)]/55 px-4 py-3 text-xs text-white">
            {errors.map((err) => (
              <div key={err} className="flex items-center gap-2">
                <ShieldAlert className="h-3.5 w-3.5 shrink-0 text-[var(--axiom-danger)]" />
                <span>{err}</span>
              </div>
            ))}
          </div>
        )}

        {statusNotice && (
          <div className="flex items-center gap-2 rounded-[6px] border border-[#AFDDFF]/35 bg-[#AFDDFF]/10 px-4 py-2.5 text-xs text-white">
            <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-[#AFDDFF]" />
            <span>{statusNotice}</span>
          </div>
        )}

        {confirmSensitive && (
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-[6px] border border-[var(--axiom-warn)]/45 bg-[var(--axiom-warn-dim)]/55 px-4 py-3 text-xs">
            <div className="flex items-start gap-2 text-white">
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-[var(--axiom-warn)]" />
              <div>
                <div className="font-medium">Confirm sensitive policy change</div>
                <p className="text-[var(--axiom-ink-secondary)]">
                  {confirmSensitive}
                </p>
              </div>
            </div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => setConfirmSensitive(null)}
                className="rounded-[4px] border border-white/15 bg-black/60 px-3 py-1.5 text-white"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={isSaving}
                onClick={() => void commitSave(true)}
                className="rounded-[4px] bg-[#AFDDFF] px-3 py-1.5 font-medium text-black disabled:opacity-50"
              >
                Confirm &amp; Save
              </button>
            </div>
          </div>
        )}

        {/* TAB 1: FINANCIAL POLICIES */}
        {activeTab === "policies" && (
          <div className="space-y-4">
            <section
              aria-label="Financial policy boundaries"
              className="rounded-[6px] border border-white/12 bg-[#0B0E11]/78 p-4 backdrop-blur-md"
            >
              <div className="mb-3 flex flex-wrap items-center justify-between gap-2 border-b border-white/10 pb-2.5">
                <div>
                  <h2 className="font-display text-sm font-semibold text-white">
                    Spending &amp; Risk Limits
                  </h2>
                  <p className="text-[11px] text-[var(--axiom-ink-secondary)]">
                    Distinguishes execution fees, capital expenditure, and intelligence probes across Objective Creation and Strategy Lab.
                  </p>
                </div>
                <span className="font-mono-tabular text-[10px] text-[#AFDDFF]">
                  Clamps objective overrides
                </span>
              </div>

              <div className="grid grid-cols-1 gap-3 text-xs sm:grid-cols-2 lg:grid-cols-3">
                <div>
                  <label className="mb-1 block font-mono-tabular text-[10px] uppercase text-[var(--axiom-ink-secondary)]">
                    Max Spend / Operation (USDC)
                  </label>
                  <input
                    type="text"
                    value={draft.maxPerOperationUsdc}
                    onChange={(e) =>
                      setDraft((d) => ({
                        ...d,
                        maxPerOperationUsdc: e.target.value,
                      }))
                    }
                    className="w-full rounded-[4px] border border-white/15 bg-black/60 px-3 py-2 font-mono-tabular text-white focus:border-[#AFDDFF] focus:outline-none"
                  />
                </div>

                <div>
                  <label className="mb-1 block font-mono-tabular text-[10px] uppercase text-[var(--axiom-ink-secondary)]">
                    Max Daily Spending (USDC)
                  </label>
                  <input
                    type="text"
                    value={draft.maxDailySpendUsdc}
                    onChange={(e) =>
                      setDraft((d) => ({
                        ...d,
                        maxDailySpendUsdc: e.target.value,
                      }))
                    }
                    className="w-full rounded-[4px] border border-white/15 bg-black/60 px-3 py-2 font-mono-tabular text-white focus:border-[#AFDDFF] focus:outline-none"
                  />
                </div>

                <div>
                  <label className="mb-1 block font-mono-tabular text-[10px] uppercase text-[var(--axiom-ink-secondary)]">
                    Max Capital Expenditure (USDC)
                  </label>
                  <input
                    type="text"
                    value={draft.maxCapitalExpenditureUsdc}
                    onChange={(e) =>
                      setDraft((d) => ({
                        ...d,
                        maxCapitalExpenditureUsdc: e.target.value,
                      }))
                    }
                    className="w-full rounded-[4px] border border-white/15 bg-black/60 px-3 py-2 font-mono-tabular text-white focus:border-[#AFDDFF] focus:outline-none"
                  />
                </div>

                <div>
                  <label className="mb-1 block font-mono-tabular text-[10px] uppercase text-[var(--axiom-ink-secondary)]">
                    Max Execution Cost Cap (USDC)
                  </label>
                  <input
                    type="text"
                    value={draft.maxExecutionCostUsdc}
                    onChange={(e) =>
                      setDraft((d) => ({
                        ...d,
                        maxExecutionCostUsdc: e.target.value,
                      }))
                    }
                    className="w-full rounded-[4px] border border-white/15 bg-black/60 px-3 py-2 font-mono-tabular text-white focus:border-[#AFDDFF] focus:outline-none"
                  />
                </div>

                <div>
                  <label className="mb-1 block font-mono-tabular text-[10px] uppercase text-[var(--axiom-ink-secondary)]">
                    Max Intelligence Budget (USDC)
                  </label>
                  <input
                    type="text"
                    value={draft.maxIntelligenceBudgetUsdc}
                    onChange={(e) =>
                      setDraft((d) => ({
                        ...d,
                        maxIntelligenceBudgetUsdc: e.target.value,
                      }))
                    }
                    className="w-full rounded-[4px] border border-white/15 bg-black/60 px-3 py-2 font-mono-tabular text-white focus:border-[#AFDDFF] focus:outline-none"
                  />
                </div>

                <div>
                  <label className="mb-1 block font-mono-tabular text-[10px] uppercase text-[var(--axiom-ink-secondary)]">
                    Max Permitted Slippage (bps)
                  </label>
                  <input
                    type="text"
                    value={draft.maxSlippageBps}
                    onChange={(e) =>
                      setDraft((d) => ({ ...d, maxSlippageBps: e.target.value }))
                    }
                    className="w-full rounded-[4px] border border-white/15 bg-black/60 px-3 py-2 font-mono-tabular text-white focus:border-[#AFDDFF] focus:outline-none"
                  />
                </div>

                <div>
                  <label className="mb-1 block font-mono-tabular text-[10px] uppercase text-[var(--axiom-ink-secondary)]">
                    Min Retained Reserve (USDC)
                  </label>
                  <input
                    type="text"
                    value={draft.minTreasuryReserveUsdc}
                    onChange={(e) =>
                      setDraft((d) => ({
                        ...d,
                        minTreasuryReserveUsdc: e.target.value,
                      }))
                    }
                    className="w-full rounded-[4px] border border-white/15 bg-black/60 px-3 py-2 font-mono-tabular text-white focus:border-[#AFDDFF] focus:outline-none"
                  />
                </div>
              </div>
            </section>

            {/* Expandable Policy Change History */}
            <section
              aria-label="Policy change history"
              className="rounded-[6px] border border-white/12 bg-[#0B0E11]/78 backdrop-blur-md"
            >
              <button
                type="button"
                aria-expanded={historyOpen}
                onClick={() => setHistoryOpen((v) => !v)}
                className="flex w-full items-center justify-between gap-2 px-4 py-3 text-left text-xs hover:bg-white/[0.02]"
              >
                <div className="flex items-center gap-2">
                  <History className="h-4 w-4 text-[#AFDDFF]" />
                  <span className="font-display text-sm font-semibold text-white">
                    Policy Change History ({workspaceHistory.length})
                  </span>
                </div>
                <span className="inline-flex items-center gap-1 font-manrope text-xs text-[#AFDDFF]">
                  {historyOpen ? "Hide" : "Expand"}
                  {historyOpen ? (
                    <ChevronUp className="h-3.5 w-3.5" />
                  ) : (
                    <ChevronDown className="h-3.5 w-3.5" />
                  )}
                </span>
              </button>

              {historyOpen && (
                <div className="border-t border-white/10 bg-black/35 p-4 text-xs">
                  {workspaceHistory.length === 0 ? (
                    <p className="text-[var(--axiom-ink-secondary)]">
                      No policy edits recorded locally for {workspace.name} yet.
                    </p>
                  ) : (
                    <div className="space-y-2">
                      {workspaceHistory.slice(0, 12).map((item) => (
                        <div
                          key={item.id}
                          className="flex flex-wrap items-center justify-between gap-2 rounded-[4px] border border-white/10 bg-black/45 px-3 py-2"
                        >
                          <div>
                            <span className="font-medium text-white">
                              {item.fieldLabel}:
                            </span>{" "}
                            <span className="font-mono-tabular text-[var(--axiom-ink-secondary)]">
                              {item.previousValue} →{" "}
                            </span>
                            <span className="font-mono-tabular text-[#AFDDFF]">
                              {item.updatedValue}
                            </span>
                          </div>
                          <span className="font-mono-tabular text-[10px] text-white/60">
                            {formatObjectiveDeadline(item.timestampIso)} · Auth:{" "}
                            {item.authorizationRef ?? "Local preference"}
                          </span>
                        </div>
                      ))}
                      <div className="pt-1">
                        <Link
                          href="/app/activity/audit"
                          className="inline-flex items-center gap-1 font-manrope text-xs text-[#AFDDFF] hover:underline"
                        >
                          Inspect in Activity Audit
                          <ArrowRight className="h-3 w-3" />
                        </Link>
                      </div>
                    </div>
                  )}
                </div>
              )}
            </section>
          </div>
        )}

        {/* TAB 2: PERMISSIONS, INFRASTRUCTURE, AUTHORITY & EMERGENCY CONTROLS */}
        {activeTab === "permissions" && (
          <div className="space-y-4">
            <div className="grid grid-cols-1 gap-4 lg:grid-cols-12">
              {/* Execution Permissions */}
              <section
                aria-label="Execution permissions"
                className="space-y-2.5 rounded-[6px] border border-white/12 bg-[#0B0E11]/78 p-4 text-xs backdrop-blur-md lg:col-span-6"
              >
                <div className="border-b border-white/10 pb-2">
                  <h2 className="font-display text-sm font-semibold text-white">
                    Execution Permissions
                  </h2>
                  <p className="text-[11px] text-[var(--axiom-ink-secondary)]">
                    Frontend configuration bounds — independent backend checks apply before signing.
                  </p>
                </div>

                {(
                  [
                    [
                      "allowHederaLocalDefi",
                      "Hedera-local DeFi operations (SaucerSwap)",
                      draft.allowHederaLocalDefi,
                    ],
                    [
                      "allowCrossChainFunding",
                      "Cross-chain sourcing routes",
                      draft.allowCrossChainFunding,
                    ],
                    [
                      "allowUniswapSourcing",
                      "Uniswap capital sourcing swaps (not a bridge)",
                      draft.allowUniswapSourcing,
                    ],
                    [
                      "allowMixedFunding",
                      "Mixed Hedera + External strategies",
                      draft.allowMixedFunding,
                    ],
                    [
                      "allowX402Evidence",
                      "Paid x402 evidence acquisition",
                      draft.allowX402Evidence,
                    ],
                    [
                      "requireHumanApproval",
                      "Require human approval on every execution",
                      draft.requireHumanApproval,
                    ],
                  ] as const
                ).map(([field, label, checked]) => (
                  <label
                    key={field}
                    className="flex cursor-pointer items-center justify-between gap-2 rounded-[4px] border border-white/10 bg-black/45 px-3 py-2"
                  >
                    <span className="text-white">{label}</span>
                    <input
                      type="checkbox"
                      checked={checked}
                      onChange={(e) =>
                        setDraft((prev) => ({
                          ...prev,
                          [field]: e.target.checked,
                        }))
                      }
                      className="h-3.5 w-3.5 accent-[#AFDDFF]"
                    />
                  </label>
                ))}

                <div className="flex items-center justify-between gap-2 rounded-[4px] border border-white/10 bg-black/30 px-3 py-2 opacity-60">
                  <div>
                    <div className="text-white">
                      Delegated autonomous execution
                    </div>
                    <div className="text-[10px] text-[var(--axiom-ink-secondary)]">
                      Disabled — no enforceable smart contract delegation deployed
                    </div>
                  </div>
                  <input
                    type="checkbox"
                    disabled
                    checked={false}
                    aria-label="Delegated autonomous execution unavailable"
                    className="h-3.5 w-3.5"
                  />
                </div>
              </section>

              {/* Financial Authority & Emergency Controls */}
              <div className="space-y-4 lg:col-span-6">
                <section
                  aria-label="Financial authority boundary"
                  className="space-y-2 rounded-[6px] border border-white/12 bg-[#0B0E11]/78 p-4 text-xs backdrop-blur-md"
                >
                  <div className="flex items-center justify-between border-b border-white/10 pb-2">
                    <div className="flex items-center gap-2">
                      <Lock className="h-4 w-4 text-[#AFDDFF]" />
                      <h2 className="font-display text-sm font-semibold text-white">
                        Financial Authority Boundary
                      </h2>
                    </div>
                    <span className="font-mono-tabular text-[10px] text-[#AFDDFF]">
                      NON-CUSTODIAL
                    </span>
                  </div>

                  <dl className="space-y-1.5 text-[11px]">
                    <div className="flex justify-between gap-2">
                      <dt className="text-[var(--axiom-ink-secondary)]">
                        1. Wallet Session
                      </dt>
                      <dd className="font-mono-tabular text-white">
                        {authority.connectedWalletLabel}
                      </dd>
                    </div>
                    <div className="flex justify-between gap-2">
                      <dt className="text-[var(--axiom-ink-secondary)]">
                        2. Access Level
                      </dt>
                      <dd className="text-white/90">{authority.accessMode}</dd>
                    </div>
                    <div className="flex justify-between gap-2">
                      <dt className="text-[var(--axiom-ink-secondary)]">
                        3. Enforceable Authority
                      </dt>
                      <dd className="text-[var(--axiom-warn)]">
                        {authority.delegatedSigningStatus}
                      </dd>
                    </div>
                    <div className="flex justify-between gap-2">
                      <dt className="text-[var(--axiom-ink-secondary)]">
                        Scope
                      </dt>
                      <dd className="font-mono-tabular text-white/80">
                        {authority.authorizedScope}
                      </dd>
                    </div>
                  </dl>
                </section>

                <section
                  aria-label="Emergency controls"
                  className="space-y-2.5 rounded-[6px] border border-[var(--axiom-warn)]/35 bg-[#0B0E11]/78 p-4 text-xs backdrop-blur-md"
                >
                  <div className="flex items-center justify-between border-b border-white/10 pb-2">
                    <div className="flex items-center gap-2">
                      <PauseCircle className="h-4 w-4 text-[var(--axiom-warn)]" />
                      <h2 className="font-display text-sm font-semibold text-white">
                        Emergency Controls (Local Preferences)
                      </h2>
                    </div>
                  </div>

                  <label className="flex cursor-pointer items-center justify-between gap-2 rounded-[4px] border border-white/10 bg-black/45 px-3 py-2">
                    <div>
                      <div className="text-white">Pause new financial execution</div>
                      <div className="text-[10px] text-[var(--axiom-ink-secondary)]">
                        Does not cancel or reverse already submitted blockchain txs
                      </div>
                    </div>
                    <input
                      type="checkbox"
                      checked={draft.executionPaused}
                      onChange={(e) =>
                        setDraft((d) => ({
                          ...d,
                          executionPaused: e.target.checked,
                        }))
                      }
                      className="h-3.5 w-3.5 accent-[var(--axiom-warn)]"
                    />
                  </label>

                  <label className="flex cursor-pointer items-center justify-between gap-2 rounded-[4px] border border-white/10 bg-black/45 px-3 py-2">
                    <span className="text-white">
                      Disable paid evidence acquisition
                    </span>
                    <input
                      type="checkbox"
                      checked={draft.paidEvidencePaused}
                      onChange={(e) =>
                        setDraft((d) => ({
                          ...d,
                          paidEvidencePaused: e.target.checked,
                        }))
                      }
                      className="h-3.5 w-3.5 accent-[var(--axiom-warn)]"
                    />
                  </label>

                  <div className="flex flex-wrap gap-2 pt-1">
                    <button
                      type="button"
                      onClick={handleEmergencyRestrictCrossChain}
                      className="rounded-[4px] border border-[var(--axiom-danger)]/45 bg-[var(--axiom-danger-dim)] px-3 py-1.5 font-manrope text-[11px] font-medium text-white"
                    >
                      Restrict Cross-Chain Funding
                    </button>
                  </div>
                </section>
              </div>
            </div>

            {server.isGenuine && server.serverId && <MonitoringControls workspaceId={server.serverId} />}
            {server.isGenuine && server.serverId && <AgentIdentityControlPanel workspaceId={server.serverId} />}

            {/* Approved Networks & Protocols */}
            <section
              aria-label="Approved networks and protocols"
              className="rounded-[6px] border border-white/12 bg-[#0B0E11]/78 backdrop-blur-md"
            >
              <div className="border-b border-white/10 px-4 py-3 flex flex-wrap items-center justify-between gap-2">
                <h2 className="font-display text-sm font-semibold text-white">
                  Approved Networks &amp; Protocols
                </h2>
                <Link
                  href="/app/trust"
                  className="inline-flex items-center gap-1 font-manrope text-[11px] text-[#AFDDFF] hover:underline"
                >
                  Provider &amp; ENS Registry
                  <ArrowRight className="h-3 w-3" />
                </Link>
              </div>
              <div className="overflow-x-auto">
                <table className="w-full min-w-[680px] border-collapse text-left text-xs">
                  <thead>
                    <tr className="border-b border-white/10 font-mono-tabular text-[10px] uppercase text-[var(--axiom-ink-secondary)]">
                      <th className="px-4 py-2 font-medium">Infrastructure</th>
                      <th className="px-3 py-2 font-medium">Type</th>
                      <th className="px-3 py-2 font-medium">Authorization</th>
                      <th className="px-3 py-2 font-medium">Availability</th>
                      <th className="px-4 py-2 font-medium">Restrictions</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-white/8">
                    {infraRows.map((row) => (
                      <tr key={row.id}>
                        <td className="px-4 py-2.5 font-medium text-white">
                          {row.name}
                        </td>
                        <td className="px-3 py-2.5 text-[var(--axiom-ink-secondary)]">
                          {row.kind}
                        </td>
                        <td className="px-3 py-2.5">
                          <span
                            className={`rounded-[3px] border px-1.5 py-0.5 font-mono-tabular text-[10px] ${
                              row.authorizationStatus === "Authorized"
                                ? "border-[var(--axiom-success)]/35 bg-[var(--axiom-success-dim)] text-[var(--axiom-success)]"
                                : "border-[var(--axiom-warn)]/40 bg-[var(--axiom-warn-dim)] text-[var(--axiom-warn)]"
                            }`}
                          >
                            {row.authorizationStatus}
                          </span>
                        </td>
                        <td className="px-3 py-2.5 font-mono-tabular text-white/80">
                          {row.availability}
                        </td>
                        <td className="px-4 py-2.5 text-[var(--axiom-ink-secondary)]">
                          {row.restrictions}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </section>
          </div>
        )}

        {/* TAB 3: WORKSPACE SETTINGS */}
        {activeTab === "workspace" && (
          <section
            aria-label="Workspace configuration"
            className="space-y-4 rounded-[6px] border border-white/12 bg-[#0B0E11]/78 p-4 text-xs backdrop-blur-md"
          >
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-white/10 pb-2.5">
              <div>
                <h2 className="font-display text-sm font-semibold text-white">
                  Treasury Workspace Binding
                </h2>
                <p className="text-[11px] text-[var(--axiom-ink-secondary)]">
                  Changing network environment or settlement account automatically resets incompatible cross-chain permissions.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setWalletDialogOpen(true)}
                className="inline-flex items-center gap-1.5 rounded-[4px] border border-white/15 bg-black/55 px-3 py-1.5 font-manrope text-xs text-white hover:border-[#AFDDFF]/60"
              >
                <Wallet className="h-3.5 w-3.5" />
                Connect Wallets
              </button>
            </div>

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
              <div>
                <label className="mb-1 block font-mono-tabular text-[10px] uppercase text-[var(--axiom-ink-secondary)]">
                  Workspace Name
                </label>
                <input
                  type="text"
                  value={draft.workspaceName}
                  onChange={(e) =>
                    setDraft((d) => ({ ...d, workspaceName: e.target.value }))
                  }
                  className="w-full rounded-[4px] border border-white/15 bg-black/60 px-3 py-2 text-white focus:border-[#AFDDFF] focus:outline-none"
                />
              </div>

              <div>
                <label className="mb-1 block font-mono-tabular text-[10px] uppercase text-[var(--axiom-ink-secondary)]">
                  Primary Hedera Settlement Account{server.isGenuine ? " (Bound)" : ""}
                </label>
                <input
                  type="text"
                  disabled={server.isGenuine}
                  value={draft.settlementAccountId}
                  onChange={(e) =>
                    setDraft((d) => ({
                      ...d,
                      settlementAccountId: e.target.value,
                    }))
                  }
                  className="w-full rounded-[4px] border border-white/15 bg-black/60 px-3 py-2 font-mono-tabular text-white focus:border-[#AFDDFF] focus:outline-none disabled:cursor-not-allowed disabled:opacity-60"
                />
              </div>

              <div>
                <label className="mb-1 block font-mono-tabular text-[10px] uppercase text-[var(--axiom-ink-secondary)]">
                  Optional External Unichain Address
                </label>
                <input
                  type="text"
                  value={draft.externalFundingAccountAddress}
                  onChange={(e) =>
                    setDraft((d) => ({
                      ...d,
                      externalFundingAccountAddress: e.target.value,
                    }))
                  }
                  placeholder="0x..."
                  className="w-full rounded-[4px] border border-white/15 bg-black/60 px-3 py-2 font-mono-tabular text-white focus:border-[#AFDDFF] focus:outline-none"
                />
              </div>

              <div>
                <label className="mb-1 block font-mono-tabular text-[10px] uppercase text-[var(--axiom-ink-secondary)]">
                  Hedera Environment{server.isGenuine ? " (Immutable)" : ""}
                </label>
                <select
                  disabled={server.isGenuine}
                  value={draft.environment}
                  onChange={(e) =>
                    setDraft((d) => ({
                      ...d,
                      environment: e.target.value as HederaEnvironment,
                    }))
                  }
                  className="w-full rounded-[4px] border border-white/15 bg-black/60 px-3 py-2 text-white disabled:cursor-not-allowed disabled:opacity-60"
                >
                  <option value="testnet">Hedera Testnet</option>
                  <option value="mainnet">Hedera Mainnet</option>
                </select>
              </div>

              <div>
                <label className="mb-1 block font-mono-tabular text-[10px] uppercase text-[var(--axiom-ink-secondary)]">
                  Unichain Environment
                </label>
                <select
                  value={draft.externalFundingEnvironment}
                  onChange={(e) =>
                    setDraft((d) => ({
                      ...d,
                      externalFundingEnvironment: e.target
                        .value as UnichainEnvironment,
                    }))
                  }
                  className="w-full rounded-[4px] border border-white/15 bg-black/60 px-3 py-2 text-white"
                >
                  <option value="unichain-sepolia">Unichain Sepolia</option>
                  <option value="unichain-mainnet">Unichain Mainnet</option>
                </select>
              </div>

              <div>
                <label className="mb-1 block font-mono-tabular text-[10px] uppercase text-[var(--axiom-ink-secondary)]">
                  Default Settlement Asset
                </label>
                <select
                  value={draft.defaultSettlementAsset}
                  onChange={(e) =>
                    setDraft((d) => ({
                      ...d,
                      defaultSettlementAsset: e.target.value as SettlementAsset,
                    }))
                  }
                  className="w-full rounded-[4px] border border-white/15 bg-black/60 px-3 py-2 text-white"
                >
                  <option value="USDC">USDC (Circle HTS)</option>
                  <option value="HBAR">HBAR (Native)</option>
                </select>
              </div>
            </div>
          </section>
        )}

        {/* TAB 4: APPLICATION PREFERENCES */}
        {activeTab === "preferences" && (
          <section
            aria-label="Application preferences"
            className="space-y-4 rounded-[6px] border border-white/12 bg-[#0B0E11]/78 p-4 text-xs backdrop-blur-md"
          >
            <div className="flex items-center gap-2 border-b border-white/10 pb-2.5">
              <Sliders className="h-4 w-4 text-[#AFDDFF]" />
              <h2 className="font-display text-sm font-semibold text-white">
                Display &amp; Notification Preferences
              </h2>
            </div>

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
              <div>
                <label className="mb-1 block font-mono-tabular text-[10px] uppercase text-[var(--axiom-ink-secondary)]">
                  Display Currency
                </label>
                <select
                  value={draft.displayCurrency}
                  onChange={(e) =>
                    setDraft((d) => ({
                      ...d,
                      displayCurrency: e.target.value as DisplayCurrency,
                    }))
                  }
                  className="w-full rounded-[4px] border border-white/15 bg-black/60 px-3 py-2 text-white"
                >
                  <option value="USD">USD ($)</option>
                  <option value="EUR">EUR (€)</option>
                  <option value="GBP">GBP (£)</option>
                </select>
              </div>

              <div>
                <label className="mb-1 block font-mono-tabular text-[10px] uppercase text-[var(--axiom-ink-secondary)]">
                  Timezone
                </label>
                <select
                  value={draft.timezone}
                  onChange={(e) =>
                    setDraft((d) => ({
                      ...d,
                      timezone: e.target.value as "local" | "UTC",
                    }))
                  }
                  className="w-full rounded-[4px] border border-white/15 bg-black/60 px-3 py-2 text-white"
                >
                  <option value="local">Local Browser Time</option>
                  <option value="UTC">Coordinated Universal Time (UTC)</option>
                </select>
              </div>

              <div>
                <label className="mb-1 block font-mono-tabular text-[10px] uppercase text-[var(--axiom-ink-secondary)]">
                  Number Formatting
                </label>
                <select
                  value={draft.numberFormat}
                  onChange={(e) =>
                    setDraft((d) => ({
                      ...d,
                      numberFormat: e.target.value as "standard" | "compact",
                    }))
                  }
                  className="w-full rounded-[4px] border border-white/15 bg-black/60 px-3 py-2 text-white"
                >
                  <option value="standard">Standard (1,250.00)</option>
                  <option value="compact">Compact (1.25K)</option>
                </select>
              </div>

              <div>
                <label className="mb-1 block font-mono-tabular text-[10px] uppercase text-[var(--axiom-ink-secondary)]">
                  Sidebar Layout
                </label>
                <select
                  value={draft.sidebarCollapsed ? "collapsed" : "expanded"}
                  onChange={(e) =>
                    setDraft((d) => ({
                      ...d,
                      sidebarCollapsed: e.target.value === "collapsed",
                    }))
                  }
                  className="w-full rounded-[4px] border border-white/15 bg-black/60 px-3 py-2 text-white"
                >
                  <option value="expanded">Expanded Navigation</option>
                  <option value="collapsed">Compact Rail (Collapsed)</option>
                </select>
              </div>
            </div>

            <div className="grid grid-cols-1 gap-2 border-t border-white/10 pt-3 sm:grid-cols-3">
              {(
                [
                  [
                    "notifyFinancial",
                    "Financial shortfall & limit alerts",
                    draft.notifyFinancial,
                  ],
                  [
                    "notifyEvidenceExpiry",
                    "Evidence expiry & revocation alerts",
                    draft.notifyEvidenceExpiry,
                  ],
                  [
                    "notifyExecutionSettlement",
                    "Execution & settlement updates",
                    draft.notifyExecutionSettlement,
                  ],
                ] as const
              ).map(([field, label, checked]) => (
                <label
                  key={field}
                  className="flex cursor-pointer items-center justify-between gap-2 rounded-[4px] border border-white/10 bg-black/45 px-3 py-2"
                >
                  <span className="text-white">{label}</span>
                  <input
                    type="checkbox"
                    checked={checked}
                    onChange={(e) =>
                      setDraft((d) => ({ ...d, [field]: e.target.checked }))
                    }
                    className="h-3.5 w-3.5 accent-[#AFDDFF]"
                  />
                </label>
              ))}
            </div>
          </section>
        )}

        {/* Contextual Links */}
        <section
          aria-label="Settings quick links"
          className="flex flex-wrap items-center justify-between gap-2 rounded-[6px] border border-white/12 bg-[#0B0E11]/78 px-4 py-3 text-xs backdrop-blur-md"
        >
          <span className="inline-flex items-center gap-1.5 text-[var(--axiom-ink-secondary)]">
            <ShieldCheck className="h-3.5 w-3.5 text-[#AFDDFF]" />
            Policies persist locally per workspace ({workspace.mode}/{workspace.environment}); signing &amp; enforcement await Phase 04+.
          </span>
          <div className="flex flex-wrap items-center gap-2">
            <Link
              href="/app/treasury/wallets"
              className="rounded-[4px] border border-white/15 bg-black/55 px-3 py-1.5 font-manrope font-medium text-white hover:border-[#AFDDFF]/60 hover:text-[#AFDDFF]"
            >
              Treasury Wallets
            </Link>
            <Link
              href="/app/intelligence/objectives/new"
              className="rounded-[4px] border border-white/15 bg-black/55 px-3 py-1.5 font-manrope font-medium text-white hover:border-[#AFDDFF]/60 hover:text-[#AFDDFF]"
            >
              New Objective
            </Link>
          </div>
        </section>
      </div>

      {/* Existing Onboarding Wallet Connection Dialog Reused Directly */}
      <WalletConnectionDialog
        open={walletDialogOpen}
        onOpenChange={setWalletDialogOpen}
        defaultTab="hedera"
        hederaEnvironment={workspace.environment}
        unichainEnvironment={
          workspace.externalFundingEnvironment ?? "unichain-sepolia"
        }
      />
    </PageContainer>
  );
}
