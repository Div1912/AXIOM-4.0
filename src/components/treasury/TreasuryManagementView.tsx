"use client";

import { HederaDefiStatus } from "@/components/execution/SwapPanel";
import { WorldModelPanel } from "@/components/execution/WorldModelPanel";
import { ExecutionLifecyclePanel } from "@/components/execution/ExecutionLifecyclePanel";
import { MonitoringStatus } from "@/components/monitoring/MonitoringStatus";
import {
  Fragment,
  useCallback,
  useMemo,
  useState,
  useSyncExternalStore,
  type FormEvent,
} from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import * as Dialog from "@radix-ui/react-dialog";
import {
  ArrowRight,
  ArrowUpDown,
  Check,
  ChevronDown,
  ChevronUp,
  Coins,
  Copy,
  ExternalLink,
  Layers,
  Pencil,
  Plus,
  RefreshCw,
  Search,
  ShieldAlert,
  ShieldCheck,
  Wallet,
  X,
} from "lucide-react";
import { PageContainer } from "@/components/app-shell/PageScaffold";
import { HederaMark, UnichainMark } from "@/components/icons/BrandMarks";
import { EthMark, UsdcMark } from "@/components/icons/WalletMarks";
import { WalletConnectionDialog } from "@/components/onboarding/WalletConnectionDialog";
import { useWallets } from "@/components/providers/WalletProvider";
import {
  CompactEmptyState,
  CompactErrorBanner,
  CompactLoadingSkeleton,
} from "@/components/ui/StatePanels";
import { SECTION_TABS } from "@/lib/app-navigation";
import { HEDERA_NETWORKS } from "@/lib/networks";
import {
  assetDecimals,
  getAllObjectivesSnapshot,
  subscribeObjectivesStore,
  type StoredFinancialObjective,
} from "@/lib/objectives";
import {
  buildTreasuryManagementModel,
  cancelStoredObligation,
  generateObligationId,
  getAllStoredObligationsSnapshot,
  saveStoredObligation,
  subscribeTreasuryObligationsStore,
  validateObligationInput,
  type AccountRoleLabel,
  type AssetReservationStatus,
  type StoredTreasuryObligation,
  type TreasuryAssetRow,
  type TreasuryTabKey,
  type TreasuryWalletAccount,
} from "@/lib/treasury-management";
import {
  formatIntegerTokenUnits,
  formatMicroUsd,
  formatObjectiveDeadline,
  type ObligationStatus,
} from "@/lib/treasury-overview";
import { useServerTreasury } from "@/lib/use-server-treasury";
import {
  addWorkspaceWallet,
  createWorkspaceObligation,
  updateWorkspaceObligation,
  updateWorkspaceWallet,
} from "@/lib/workspace-api";
import {
  getActiveWorkspaceSnapshot,
  subscribeWorkspaceStore,
  upsertWorkspace,
} from "@/lib/workspace-storage";
import type {
  SettlementAsset,
  TreasuryWorkspace,
} from "@/types/onboarding";

const EMPTY_OBJECTIVES: StoredFinancialObjective[] = [];
const EMPTY_OBLIGATIONS: StoredTreasuryObligation[] = [];

type AssetSortKey = "symbol" | "network" | "usd" | "available";

const ASSET_STATUS_CLS: Record<AssetReservationStatus, string> = {
  Unreserved: "border-white/15 bg-black/50 text-white/75",
  "Partially reserved (Planning)":
    "border-[var(--axiom-warn)]/40 bg-[var(--axiom-warn-dim)] text-[var(--axiom-warn)]",
  "Fully allocated":
    "border-[#AFDDFF]/45 bg-[#AFDDFF]/12 text-[#AFDDFF]",
  "External sourcing":
    "border-[var(--axiom-accent-border)] bg-[var(--axiom-accent-dim)] text-[var(--axiom-accent)]",
  "Not associated":
    "border-[var(--axiom-warn)]/40 bg-[var(--axiom-warn-dim)] text-[var(--axiom-warn)]",
  Unavailable:
    "border-[var(--axiom-danger)]/40 bg-[var(--axiom-danger-dim)] text-[var(--axiom-danger)]",
};

const OBLIGATION_BADGE: Record<ObligationStatus, { label: string; cls: string }> =
  {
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

const ROLE_BADGE: Record<AccountRoleLabel, string> = {
  "Primary settlement account":
    "border-[#AFDDFF]/45 bg-[#AFDDFF]/12 text-[#AFDDFF]",
  "External funding account":
    "border-[var(--axiom-accent-border)] bg-[var(--axiom-accent-dim)] text-[var(--axiom-accent)]",
  "Read-only account": "border-white/15 bg-black/50 text-white/75",
};

const TONE_COLOR: Record<"ice" | "accent" | "warn" | "muted", string> = {
  ice: "bg-[#AFDDFF]",
  accent: "bg-emerald-400/80",
  warn: "bg-[var(--axiom-warn)]",
  muted: "bg-white/35",
};

function AssetGlyph({ kind }: { kind: TreasuryAssetRow["iconKind"] }) {
  if (kind === "usdc") return <UsdcMark className="h-5 w-5 shrink-0" />;
  if (kind === "hbar") return <HederaMark className="h-5 w-5 shrink-0 text-white" />;
  if (kind === "eth") return <EthMark className="h-5 w-5 shrink-0" />;
  return <Coins className="h-4 w-4 shrink-0 text-[#AFDDFF]" />;
}

function toLocalDateTimeInput(msOrIso: number | string): string {
  const dt = new Date(msOrIso);
  if (Number.isNaN(dt.getTime())) return "";
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${dt.getFullYear()}-${pad(dt.getMonth() + 1)}-${pad(dt.getDate())}T${pad(
    dt.getHours()
  )}:${pad(dt.getMinutes())}`;
}

export function TreasuryManagementView({
  defaultTab = "assets",
}: {
  defaultTab?: TreasuryTabKey;
}) {
  const searchParams = useSearchParams();
  const queryTab = searchParams.get("tab");
  const activeTab: TreasuryTabKey =
    queryTab === "assets" ||
    queryTab === "wallets" ||
    queryTab === "obligations" ||
    queryTab === "allocation"
      ? queryTab
      : defaultTab;

  const { wallets, verifyHederaOwnership, disconnectHedera, disconnectEvm } = useWallets();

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

  const [nowMs, setNowMs] = useState(() => Date.now());
  const server = useServerTreasury(workspace);
  const [serverError, setServerError] = useState<string | null>(null);
  const [oblSubmitting, setOblSubmitting] = useState(false);
  const [mutatingWalletId, setMutatingWalletId] = useState<string | null>(null);

  const effectiveWorkspace = server.isGenuine ? (server.workspace ?? workspace) : workspace;
  const activeHedera = server.isGenuine ? server.hederaInspection : null;
  const activeUnichain = server.isGenuine ? server.unichainInspection : null;
  const effectiveObjectives = server.isGenuine ? server.objectives : storedObjectives;
  const effectiveObligations = server.isGenuine ? server.obligations : storedObligations;
  const liveLoading = server.isGenuine && (server.status === "loading" || server.isRefreshing);
  const isRefreshing = server.isRefreshing;

  const refreshBalances = useCallback(async () => {
    if (!server.isGenuine) return;
    setServerError(null);
    const err = await server.refreshBalances();
    if (err) setServerError(err);
    setNowMs(Date.now());
  }, [server]);

  // Assets tab state
  const [assetQuery, setAssetQuery] = useState("");
  const [networkFilter, setNetworkFilter] = useState<
    "all" | "hedera" | "unichain"
  >("all");
  const [assetSort, setAssetSort] = useState<AssetSortKey>("usd");
  const [sortAsc, setSortAsc] = useState(false);
  const [expandedAssetId, setExpandedAssetId] = useState<string | null>(null);

  // Wallets tab state
  const [walletDialogOpen, setWalletDialogOpen] = useState(false);
  const [walletDialogTab, setWalletDialogTab] = useState<"hedera" | "evm">(
    "hedera"
  );
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [confirmDisconnect, setConfirmDisconnect] = useState<
    "hedera" | "unichain" | null
  >(null);

  // Obligations modal state
  const [oblDialogOpen, setOblDialogOpen] = useState(false);
  const [editingOblId, setEditingOblId] = useState<string | null>(null);
  const [oblName, setOblName] = useState("");
  const [oblAmount, setOblAmount] = useState("");
  const [oblAsset, setOblAsset] = useState<SettlementAsset>("USDC");
  const [oblDestAccount, setOblDestAccount] = useState("");
  const [oblDeadlineLocal, setOblDeadlineLocal] = useState("");
  const [oblErrors, setOblErrors] = useState<string[]>([]);

  const model = useMemo(() => {
    if (!effectiveWorkspace) return null;
    return buildTreasuryManagementModel({
      workspace: effectiveWorkspace,
      wallets,
      hederaInspection: activeHedera,
      unichainInspection: activeUnichain,
      storedObjectives: effectiveObjectives,
      storedObligations: effectiveObligations,
      referenceNowMs: nowMs,
    });
  }, [
    activeHedera,
    activeUnichain,
    effectiveObligations,
    effectiveObjectives,
    effectiveWorkspace,
    nowMs,
    wallets,
  ]);

  const filteredAssets = useMemo(() => {
    if (!model) return [];
    const q = assetQuery.trim().toLowerCase();
    const list = model.assets.filter((row) => {
      if (networkFilter !== "all" && row.networkId !== networkFilter) {
        return false;
      }
      if (!q) return true;
      return (
        row.symbol.toLowerCase().includes(q) ||
        row.name.toLowerCase().includes(q) ||
        row.tokenIdentifier.toLowerCase().includes(q)
      );
    });
    const dir = sortAsc ? 1 : -1;
    return list.sort((a, b) => {
      if (assetSort === "symbol") return a.symbol.localeCompare(b.symbol) * dir;
      if (assetSort === "network")
        return a.networkName.localeCompare(b.networkName) * dir;
      if (assetSort === "usd") {
        const uA =
          a.estimatedUsdMicro !== null ? Number(a.estimatedUsdMicro) : -1;
        const uB =
          b.estimatedUsdMicro !== null ? Number(b.estimatedUsdMicro) : -1;
        return (uA - uB) * dir;
      }
      return (a.balanceNumeric - b.balanceNumeric) * dir;
    });
  }, [assetQuery, assetSort, model, networkFilter, sortAsc]);

  if (workspace === undefined) {
    return (
      <PageContainer layout="table">
        <CompactLoadingSkeleton rows={4} label="Loading treasury..." />
      </PageContainer>
    );
  }

  if (!effectiveWorkspace || !model) return null;

  const hederaNet = HEDERA_NETWORKS[effectiveWorkspace.environment];

  const handleSort = (key: AssetSortKey) => {
    if (assetSort === key) {
      setSortAsc((prev) => !prev);
      return;
    }
    setAssetSort(key);
    setSortAsc(key === "symbol" || key === "network");
  };

  const openAddObligation = (existing?: StoredTreasuryObligation) => {
    setOblErrors([]);
    if (existing) {
      setEditingOblId(existing.id);
      setOblName(existing.name);
      setOblAmount(existing.amountFormatted);
      setOblAsset(existing.asset);
      setOblDestAccount(existing.destinationAccountId);
      setOblDeadlineLocal(toLocalDateTimeInput(existing.deadlineIso));
    } else {
      setEditingOblId(null);
      setOblName("");
      setOblAmount("");
      setOblAsset("USDC");
      setOblDestAccount(effectiveWorkspace.settlementAccountId);
      setOblDeadlineLocal(toLocalDateTimeInput(Date.now() + 4 * 3600 * 1000));
    }
    setOblDialogOpen(true);
  };

  const handleObligationSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (oblSubmitting) return;
    const checkNow = Date.now();
    const isoDeadline = oblDeadlineLocal
      ? new Date(oblDeadlineLocal).toISOString()
      : "";
    const validation = validateObligationInput({
      name: oblName,
      amountRaw: oblAmount,
      asset: oblAsset,
      destinationAccountId: oblDestAccount,
      deadlineIso: isoDeadline,
      nowMs: checkNow,
    });
    if (!validation.valid || validation.amountBaseUnits === null) {
      setOblErrors(validation.errors);
      return;
    }

    if (server.isGenuine) {
      if (!server.serverId) {
        setOblErrors([server.error ?? "Workspace session not authenticated."]);
        return;
      }
      setOblSubmitting(true);
      setOblErrors([]);
      try {
        const res = editingOblId
          ? await updateWorkspaceObligation(server.serverId, editingOblId, {
              name: oblName.trim(),
              asset: oblAsset,
              amount: validation.amountBaseUnits.toString(),
              destinationAccountId: oblDestAccount.trim(),
              deadline: isoDeadline,
            })
          : await createWorkspaceObligation(server.serverId, {
              name: oblName.trim(),
              asset: oblAsset,
              amount: validation.amountBaseUnits.toString(),
              destinationAccountId: oblDestAccount.trim(),
              deadline: isoDeadline,
            });
        if ("error" in res) {
          setOblErrors([res.error.message]);
          return;
        }
        await server.reload();
        setNowMs(Date.now());
        setOblDialogOpen(false);
      } finally {
        setOblSubmitting(false);
      }
      return;
    }

    const dec = assetDecimals(oblAsset);
    const formatted = formatIntegerTokenUnits(validation.amountBaseUnits, dec, 2).replace(
      /,/g,
      ""
    );
    const nowIso = new Date(checkNow).toISOString();

    saveStoredObligation({
      id: editingOblId ?? generateObligationId(),
      workspaceId: effectiveWorkspace.id,
      mode: effectiveWorkspace.mode,
      environment: effectiveWorkspace.environment,
      name: oblName.trim(),
      asset: oblAsset,
      amountBaseUnits: validation.amountBaseUnits.toString(),
      amountFormatted: formatted,
      settlementNetwork: "hedera",
      destinationAccountId: oblDestAccount.trim(),
      deadlineIso: isoDeadline,
      status: "active",
      createdAt:
        effectiveObligations.find((o) => o.id === editingOblId)?.createdAt ??
        nowIso,
      updatedAt: nowIso,
    });

    setNowMs(checkNow);
    setOblDialogOpen(false);
  };

  const handleCancelObligation = async (obligationId: string) => {
    setServerError(null);
    if (server.isGenuine && server.serverId) {
      const res = await updateWorkspaceObligation(server.serverId, obligationId, {
        status: "cancelled",
      });
      if ("error" in res) {
        setServerError(res.error.message);
        return;
      }
      await server.reload();
      return;
    }
    cancelStoredObligation(obligationId);
  };

  const handleCopy = (id: string, value: string) => {
    if (typeof navigator !== "undefined" && navigator.clipboard) {
      navigator.clipboard.writeText(value).catch(() => {});
    }
    setCopiedId(id);
    window.setTimeout(() => setCopiedId((prev) => (prev === id ? null : prev)), 1500);
  };

  const handleRequestDisconnect = (acc: TreasuryWalletAccount) => {
    if (acc.role === "Read-only account") {
      if (acc.kind === "hedera") disconnectHedera();
      else disconnectEvm();
      return;
    }
    if (model.disconnectImpact.hasActiveCommitments) {
      setConfirmDisconnect(acc.kind);
      return;
    }
    if (acc.kind === "hedera") disconnectHedera();
    else disconnectEvm();
  };

  const handleBindConnectedEvm = async () => {
    if (!wallets.evm.connected || !wallets.evm.address) return;
    setServerError(null);
    const unichainEnv =
      wallets.evm.chainId === 130 ? "unichain-mainnet" : "unichain-sepolia";
    if (server.isGenuine && server.serverId) {
      setMutatingWalletId("bind-evm");
      try {
        const res = await addWorkspaceWallet(server.serverId, {
          network: unichainEnv,
          address: wallets.evm.address,
          role: "read_only",
        });
        if ("error" in res) {
          setServerError(res.error.message);
          return;
        }
        await server.refreshBalances();
      } finally {
        setMutatingWalletId(null);
      }
      return;
    }
    upsertWorkspace({
      ...effectiveWorkspace,
      externalFundingNetwork: "unichain",
      externalFundingEnvironment: unichainEnv,
      externalFundingAccountAddress: wallets.evm.address,
      updatedAt: new Date().toISOString(),
    });
  };

  const handleDisableServerWallet = async (walletId: string) => {
    if (!server.isGenuine || !server.serverId) return;
    setServerError(null);
    setMutatingWalletId(walletId);
    try {
      const res = await updateWorkspaceWallet(server.serverId, {
        walletId,
        disabled: true,
      });
      if ("error" in res) {
        setServerError(res.error.message);
        return;
      }
      await server.reload();
    } finally {
      setMutatingWalletId(null);
    }
  };

  const m = model.metrics;

  return (
    <PageContainer layout="table">
      <div className="space-y-4">
        {/* 1. Page Header + Contextual Treasury Tabs */}
        <div className="border-b border-white/10 pb-4">
          <div className="flex flex-col justify-between gap-3 lg:flex-row lg:items-end">
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2 font-mono-tabular text-[11px]">
                <span className="text-[#AFDDFF]">
                  [ TREASURY // CAPITAL ]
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
                  {model.isDemo
                    ? "SIMULATION"
                    : hederaNet.name.toUpperCase()}
                </span>
              </div>
              <h1 className="mt-1 font-graphik text-2xl tracking-tight text-white sm:text-[28px]">
                Treasury
              </h1>
              <p className="mt-0.5 text-xs text-[var(--axiom-ink-secondary)]">
                Manage capital across networks.
              </p>
            </div>

            <div className="flex shrink-0 flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() => {
                  setWalletDialogTab("hedera");
                  setWalletDialogOpen(true);
                }}
                className="inline-flex min-h-[36px] items-center gap-1.5 rounded-[4px] border border-white/15 bg-black/55 px-3 font-manrope text-xs font-medium text-white transition-colors hover:border-[#AFDDFF]/60 hover:text-[#AFDDFF]"
              >
                <Wallet className="h-3.5 w-3.5" />
                Add Wallet
              </button>

              {!model.isDemo && (
                <button
                  type="button"
                  disabled={isRefreshing || liveLoading}
                  onClick={refreshBalances}
                  className="inline-flex min-h-[36px] items-center gap-1.5 rounded-[4px] border border-white/15 bg-black/55 px-3 font-manrope text-xs font-medium text-white transition-colors hover:border-[#AFDDFF]/60 hover:text-[#AFDDFF] disabled:opacity-50"
                >
                  <RefreshCw
                    className={`h-3.5 w-3.5 ${
                      isRefreshing || liveLoading ? "animate-spin" : ""
                    }`}
                  />
                  Refresh Balances
                </button>
              )}

              {activeTab === "obligations" && (
                <button
                  type="button"
                  onClick={() => openAddObligation()}
                  className="inline-flex min-h-[36px] items-center gap-1.5 rounded-[4px] bg-[#AFDDFF] px-3.5 font-manrope text-xs font-medium text-black transition-colors hover:bg-[#c8e8ff]"
                >
                  <Plus className="h-3.5 w-3.5" />
                  Add Obligation
                </button>
              )}
            </div>
          </div>

          <nav
            aria-label="Treasury sections"
            className="mt-4 -mb-[17px] flex items-center gap-1 overflow-x-auto pb-px"
          >
            {SECTION_TABS.treasury.map((tab) => {
              const tabKey: TreasuryTabKey = tab.href.includes("wallets")
                ? "wallets"
                : tab.href.includes("obligations")
                  ? "obligations"
                  : tab.href.includes("allocation")
                    ? "allocation"
                    : "assets";
              const isCurrent = activeTab === tabKey;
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
                  : "Unable to load persisted treasury"
              }
              message={server.error ?? "Server persistence error."}
              onRetry={() => void server.reload()}
              actionLabel={
                server.status === "unauthorized" ? "Sign in / Import" : undefined
              }
              actionHref={
                server.status === "unauthorized" ? "/onboarding" : undefined
              }
            />
          )}

        {serverError && (
          <CompactErrorBanner
            title="Treasury action failed"
            message={serverError}
            onRetry={() => {
              setServerError(null);
              void server.reload();
            }}
          />
        )}

        {/* Live Mirror / RPC Failure Recovery Banner */}
        {!model.isDemo &&
          server.status === "ready" &&
          (activeHedera?.status === "error" ||
            activeUnichain?.status === "error") && (
            <CompactErrorBanner
              title="Balance retrieval failed"
              message="Unable to verify live multichain balances from Mirror/RPC endpoints."
              technicalDetail={
                [activeHedera?.error, activeUnichain?.error]
                  .filter(Boolean)
                  .join(" · ") || null
              }
              onRetry={() => void refreshBalances()}
            />
          )}

        {server.isGenuine && server.serverId && <MonitoringStatus workspaceId={server.serverId} />}
        {server.isGenuine && server.serverId && <HederaDefiStatus workspaceId={server.serverId} />}
        {server.isGenuine && server.serverId && (
          <WorldModelPanel workspaceId={server.serverId} focus="treasury" compact />
        )}
        {server.isGenuine && server.serverId && (
          <ExecutionLifecyclePanel workspaceId={server.serverId} focus="treasury" compact />
        )}

        {/* 2. Compact Treasury Metrics Strip */}
        <section
          aria-label="Treasury metrics"
          className={`grid grid-cols-1 gap-3 sm:grid-cols-2 ${
            m.showInFlight ? "lg:grid-cols-4" : "lg:grid-cols-3"
          }`}
        >
          <div className="rounded-[6px] border border-white/12 bg-[#0B0E11]/78 px-4 py-3 backdrop-blur-md">
            <div className="font-mono-tabular text-[10px] uppercase text-[var(--axiom-ink-secondary)]">
              Total Treasury Value
            </div>
            <div className="mt-1 font-mono-tabular text-lg font-medium text-white">
              {liveLoading
                ? "Querying..."
                : m.totalTreasuryUsdMicro !== null
                  ? formatMicroUsd(m.totalTreasuryUsdMicro)
                  : "Unavailable"}
            </div>
            <div className="mt-0.5 text-[11px] text-[var(--axiom-ink-secondary)]">
              {m.totalValuationPartial
                ? "Partial USD valuation (HBAR/ETH unpriced)"
                : "USD stablecoin reserves"}
            </div>
          </div>

          <div className="rounded-[6px] border border-white/12 bg-[#0B0E11]/78 px-4 py-3 backdrop-blur-md">
            <div className="font-mono-tabular text-[10px] uppercase text-[var(--axiom-ink-secondary)]">
              Available Capital (Hedera)
            </div>
            <div className="mt-1 font-mono-tabular text-lg font-medium text-[#AFDDFF]">
              {liveLoading
                ? "Querying..."
                : m.availableCapitalUsdcMicro !== null
                  ? `${formatMicroUsd(m.availableCapitalUsdcMicro)} USDC`
                  : "Unavailable"}
            </div>
            <div className="mt-0.5 text-[11px] text-[var(--axiom-ink-secondary)]">
              Unreserved settlement liquidity (excludes Unichain)
            </div>
          </div>

          <div className="rounded-[6px] border border-white/12 bg-[#0B0E11]/78 px-4 py-3 backdrop-blur-md">
            <div className="flex items-center justify-between gap-2 font-mono-tabular text-[10px] uppercase text-[var(--axiom-ink-secondary)]">
              <span>Reserved Capital (Planning)</span>
              <span>Committed: {formatMicroUsd(m.committedCapitalUsdcMicro)}</span>
            </div>
            <div className="mt-1 font-mono-tabular text-lg font-medium text-white">
              {formatMicroUsd(m.reservedCapitalUsdcMicro)} USDC
            </div>
            <div className="mt-0.5 text-[11px] text-[var(--axiom-ink-secondary)]">
              {m.reservationScopeNote}
            </div>
          </div>

          {m.showInFlight && (
            <div className="rounded-[6px] border border-[var(--axiom-warn)]/35 bg-[#0B0E11]/78 px-4 py-3 backdrop-blur-md">
              <div className="font-mono-tabular text-[10px] uppercase text-[var(--axiom-warn)]">
                In-Flight Capital
              </div>
              <div className="mt-1 font-mono-tabular text-lg font-medium text-white">
                {formatMicroUsd(m.inFlightCapitalUsdcMicro)} USDC
              </div>
              <div className="mt-0.5 text-[11px] text-[var(--axiom-ink-secondary)]">
                Pending verification on destination network
              </div>
            </div>
          )}
        </section>

        {/* 3. Tab Content — Only render content relevant to activeTab */}
        {activeTab === "assets" && (
          <section
            aria-label="Treasury assets"
            className="rounded-[6px] border border-white/12 bg-[#0B0E11]/78 backdrop-blur-md"
          >
            <div className="flex flex-wrap items-center justify-between gap-3 border-b border-white/10 px-4 py-3">
              <div className="flex flex-wrap items-center gap-2">
                <div className="relative">
                  <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-white/45" />
                  <input
                    type="search"
                    value={assetQuery}
                    onChange={(e) => setAssetQuery(e.target.value)}
                    placeholder="Filter asset or token ID..."
                    aria-label="Search treasury assets"
                    className="min-h-[32px] w-[200px] rounded-[4px] border border-white/15 bg-black/55 pl-8 pr-2.5 text-xs text-white placeholder:text-white/40 focus:border-[#AFDDFF] focus:outline-none"
                  />
                </div>

                <div className="inline-flex rounded-[4px] border border-white/12 bg-black/50 p-0.5 font-mono-tabular text-[10px]">
                  {(
                    [
                      ["all", "All Networks"],
                      ["hedera", "Hedera"],
                      ["unichain", "Unichain"],
                    ] as const
                  ).map(([key, label]) => (
                    <button
                      key={key}
                      type="button"
                      onClick={() => setNetworkFilter(key)}
                      className={`rounded-[3px] px-2 py-1 transition-colors ${
                        networkFilter === key
                          ? "bg-[#AFDDFF] text-black"
                          : "text-white/70 hover:text-white"
                      }`}
                    >
                      {label}
                    </button>
                  ))}
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-1.5 font-mono-tabular text-[10px]">
                <span className="text-[var(--axiom-ink-secondary)]">Sort:</span>
                {(
                  [
                    ["usd", "USD Value"],
                    ["available", "Balance"],
                    ["symbol", "Asset"],
                    ["network", "Network"],
                  ] as const
                ).map(([k, lbl]) => (
                  <button
                    key={k}
                    type="button"
                    onClick={() => handleSort(k)}
                    className={`inline-flex items-center gap-1 rounded-[3px] border px-2 py-1 ${
                      assetSort === k
                        ? "border-[#AFDDFF]/45 bg-[#AFDDFF]/12 text-[#AFDDFF]"
                        : "border-white/12 bg-black/45 text-white/70 hover:text-white"
                    }`}
                  >
                    {lbl}
                    {assetSort === k && <ArrowUpDown className="h-2.5 w-2.5" />}
                  </button>
                ))}
              </div>
            </div>

            {liveLoading ? (
              <div className="p-4">
                <CompactLoadingSkeleton
                  rows={4}
                  label="Retrieving live multichain assets..."
                />
              </div>
            ) : filteredAssets.length === 0 ? (
              <CompactEmptyState
                icon={<Search className="h-4 w-4 text-[#AFDDFF]" />}
                message="No matching assets on selected network filter."
                actionLabel={
                  assetQuery || networkFilter !== "all"
                    ? "Reset Filters"
                    : undefined
                }
                onAction={
                  assetQuery || networkFilter !== "all"
                    ? () => {
                        setAssetQuery("");
                        setNetworkFilter("all");
                      }
                    : undefined
                }
              />
            ) : (
            <div className="overflow-x-auto">
              <table className="w-full min-w-[780px] border-collapse text-left text-xs">
                <thead>
                  <tr className="border-b border-white/10 font-mono-tabular text-[10px] uppercase text-[var(--axiom-ink-secondary)]">
                    <th className="px-4 py-2.5 font-medium">Asset</th>
                    <th className="px-3 py-2.5 font-medium">Network</th>
                    <th className="px-3 py-2.5 font-medium">Balance</th>
                    <th className="px-3 py-2.5 font-medium">Est. USD Value</th>
                    <th className="px-3 py-2.5 font-medium">Available</th>
                    <th className="px-3 py-2.5 font-medium">Status</th>
                    <th className="px-4 py-2.5 text-right font-medium">Details</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-white/8">
                  {filteredAssets.map((row) => {
                      const expanded = expandedAssetId === row.id;
                      return (
                        <Fragment key={row.id}>
                          <tr
                            onClick={() =>
                              setExpandedAssetId(expanded ? null : row.id)
                            }
                            className="cursor-pointer transition-colors hover:bg-white/[0.03]"
                          >
                            <td className="px-4 py-3">
                              <div className="flex items-center gap-2.5">
                                <AssetGlyph kind={row.iconKind} />
                                <div>
                                  <div className="font-medium text-white">
                                    {row.symbol}
                                  </div>
                                  <div className="text-[11px] text-[var(--axiom-ink-secondary)]">
                                    {row.name}
                                  </div>
                                </div>
                              </div>
                            </td>
                            <td className="px-3 py-3 text-white/85">
                              {row.networkName}
                            </td>
                            <td className="px-3 py-3 font-mono-tabular text-white">
                              {liveLoading ? "Querying..." : row.balanceFormatted}
                            </td>
                            <td className="px-3 py-3 font-mono-tabular text-white/85">
                              {liveLoading ? "Querying..." : row.estimatedUsdLabel}
                            </td>
                            <td className="px-3 py-3 font-mono-tabular text-[#AFDDFF]">
                              {liveLoading
                                ? "Querying..."
                                : row.availableBalanceLabel}
                            </td>
                            <td className="px-3 py-3">
                              <span
                                className={`inline-block rounded-[3px] border px-1.5 py-0.5 font-mono-tabular text-[10px] ${ASSET_STATUS_CLS[row.reservationStatus]}`}
                              >
                                {row.reservationStatus}
                              </span>
                            </td>
                            <td className="px-4 py-3 text-right">
                              <button
                                type="button"
                                aria-expanded={expanded}
                                onClick={(e) => {
                                  e.stopPropagation();
                                  setExpandedAssetId(expanded ? null : row.id);
                                }}
                                className="inline-flex items-center gap-1 rounded-[3px] border border-white/12 bg-black/45 px-2 py-1 font-mono-tabular text-[10px] text-white/80 hover:border-[#AFDDFF]/50"
                              >
                                {expanded ? "Hide" : "Inspect"}
                                {expanded ? (
                                  <ChevronUp className="h-3 w-3" />
                                ) : (
                                  <ChevronDown className="h-3 w-3" />
                                )}
                              </button>
                            </td>
                          </tr>
                          {expanded && (
                            <tr className="bg-black/35">
                              <td colSpan={7} className="px-4 py-3 text-xs">
                                <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-6">
                                  <div>
                                    <div className="font-mono-tabular text-[10px] uppercase text-[var(--axiom-ink-secondary)]">
                                      Total Balance
                                    </div>
                                    <div className="mt-0.5 font-mono-tabular text-white">
                                      {row.balanceFormatted}
                                    </div>
                                  </div>
                                  <div>
                                    <div className="font-mono-tabular text-[10px] uppercase text-[var(--axiom-ink-secondary)]">
                                      Committed (Objectives)
                                    </div>
                                    <div className="mt-0.5 font-mono-tabular text-white">
                                      {row.totalBaseUnits !== null
                                        ? formatIntegerTokenUnits(
                                            row.committedBaseUnits,
                                            row.decimals,
                                            2
                                          )
                                        : "0.00"}{" "}
                                      {row.symbol}
                                    </div>
                                  </div>
                                  <div>
                                    <div className="font-mono-tabular text-[10px] uppercase text-[var(--axiom-ink-secondary)]">
                                      Reserved (Planning)
                                    </div>
                                    <div className="mt-0.5 font-mono-tabular text-[var(--axiom-warn)]">
                                      {row.totalBaseUnits !== null
                                        ? formatIntegerTokenUnits(
                                            row.reservedBaseUnits,
                                            row.decimals,
                                            2
                                          )
                                        : "0.00"}{" "}
                                      {row.symbol}
                                    </div>
                                  </div>
                                  <div>
                                    <div className="font-mono-tabular text-[10px] uppercase text-[var(--axiom-ink-secondary)]">
                                      Available Settlement
                                    </div>
                                    <div className="mt-0.5 font-mono-tabular text-[#AFDDFF]">
                                      {row.availableBalanceLabel}
                                    </div>
                                  </div>
                                  <div>
                                    <div className="font-mono-tabular text-[10px] uppercase text-[var(--axiom-ink-secondary)]">
                                      Token ID / Decimals
                                    </div>
                                    <div className="mt-0.5 truncate font-mono-tabular text-white">
                                      {row.tokenIdentifier} ({row.decimals}d)
                                    </div>
                                  </div>
                                  <div>
                                    <div className="font-mono-tabular text-[10px] uppercase text-[var(--axiom-ink-secondary)]">
                                      Source
                                    </div>
                                    <div className="mt-0.5 flex items-center gap-1.5 text-white/85">
                                      <span className="truncate">
                                        {row.verifiedSource}
                                      </span>
                                      {row.explorerUrl && !row.isSimulated && (
                                        <a
                                          href={row.explorerUrl}
                                          target="_blank"
                                          rel="noreferrer"
                                          className="text-[#AFDDFF] hover:underline"
                                          aria-label={`Open ${row.symbol} on explorer`}
                                        >
                                          <ExternalLink className="h-3 w-3" />
                                        </a>
                                      )}
                                    </div>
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

        {activeTab === "wallets" && (
          <section
            aria-label="Connected wallets and funding accounts"
            className="space-y-3"
          >
            {confirmDisconnect && (
              <div className="flex flex-wrap items-center justify-between gap-3 rounded-[6px] border border-[var(--axiom-warn)]/45 bg-[var(--axiom-warn-dim)]/55 px-4 py-3 text-xs">
                <div className="flex items-start gap-2 text-white">
                  <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0 text-[var(--axiom-warn)]" />
                  <div>
                    <div className="font-medium">
                      Active commitments detected on treasury workspace
                    </div>
                    <p className="text-[var(--axiom-ink-secondary)]">
                      {model.disconnectImpact.reason}
                    </p>
                  </div>
                </div>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => setConfirmDisconnect(null)}
                    className="rounded-[4px] border border-white/15 bg-black/60 px-3 py-1.5 font-manrope text-xs text-white"
                  >
                    Keep Connected
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      if (confirmDisconnect === "hedera") disconnectHedera();
                      else disconnectEvm();
                      setConfirmDisconnect(null);
                    }}
                    className="rounded-[4px] bg-[var(--axiom-danger)] px-3 py-1.5 font-manrope text-xs font-medium text-white"
                  >
                    Confirm Disconnect
                  </button>
                </div>
              </div>
            )}

            <div className="grid grid-cols-1 gap-3 lg:grid-cols-2">
              {model.accounts.map((acc) => {
                const copied = copiedId === acc.id;
                const serverWallet = server.summary?.wallets.find(
                  (w) =>
                    !w.disabledAt &&
                    w.address.toLowerCase() === acc.identifier.toLowerCase()
                );
                return (
                  <div
                    key={acc.id}
                    className="flex flex-col justify-between gap-3 rounded-[6px] border border-white/12 bg-[#0B0E11]/78 p-4 backdrop-blur-md"
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className="flex items-center gap-2.5">
                        <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-[4px] border border-white/12 bg-black/55 text-white">
                          {acc.kind === "hedera" ? (
                            <HederaMark className="h-4 w-4" />
                          ) : (
                            <UnichainMark className="h-4 w-4" />
                          )}
                        </span>
                        <div className="min-w-0">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span className="font-display text-sm font-semibold text-white">
                              {acc.walletName}
                            </span>
                            <span
                              className={`rounded-[3px] border px-1.5 py-0.5 font-mono-tabular text-[10px] ${ROLE_BADGE[acc.role]}`}
                            >
                              {acc.role}
                            </span>
                          </div>
                          <div className="mt-0.5 flex items-center gap-1.5 font-mono-tabular text-xs text-[var(--axiom-ink-secondary)]">
                            <span className="truncate">{acc.identifier}</span>
                            <button
                              type="button"
                              onClick={() => handleCopy(acc.id, acc.identifier)}
                              aria-label="Copy address"
                              className="text-white/55 hover:text-[#AFDDFF]"
                            >
                              {copied ? (
                                <Check className="h-3 w-3 text-[var(--axiom-success)]" />
                              ) : (
                                <Copy className="h-3 w-3" />
                              )}
                            </button>
                          </div>
                        </div>
                      </div>

                      <span
                        className={`shrink-0 rounded-[3px] border px-1.5 py-0.5 font-mono-tabular text-[10px] ${
                          acc.connectionStatus === "Connected"
                            ? "border-[var(--axiom-success)]/35 bg-[var(--axiom-success-dim)] text-[var(--axiom-success)]"
                            : acc.connectionStatus === "Session mismatch"
                              ? "border-[var(--axiom-warn)]/35 bg-[var(--axiom-warn-dim)] text-[var(--axiom-warn)]"
                              : "border-white/15 bg-black/50 text-white/70"
                        }`}
                      >
                        {acc.connectionStatus}
                      </span>
                    </div>

                    <div className="grid grid-cols-2 gap-2 rounded-[4px] border border-white/10 bg-black/45 px-3 py-2 text-xs sm:grid-cols-3">
                      <div>
                        <div className="font-mono-tabular text-[10px] uppercase text-[var(--axiom-ink-secondary)]">
                          Network
                        </div>
                        <div className="mt-0.5 text-white">{acc.networkName}</div>
                      </div>
                      <div>
                        <div className="font-mono-tabular text-[10px] uppercase text-[var(--axiom-ink-secondary)]">
                          Available Value
                        </div>
                        <div className="mt-0.5 font-mono-tabular text-white">
                          {liveLoading ? "Querying..." : acc.availableValueLabel}
                          {acc.nativeBalanceLabel && !liveLoading && (
                            <span className="ml-1.5 text-[11px] text-[var(--axiom-ink-secondary)]">
                              ({acc.nativeBalanceLabel})
                            </span>
                          )}
                        </div>
                      </div>
                      {acc.kind === "hedera" && (
                        <div>
                          <div className="font-mono-tabular text-[10px] uppercase text-[var(--axiom-ink-secondary)]">
                            HTS USDC
                          </div>
                          <div className="mt-0.5 font-mono-tabular text-white">
                            {activeHedera?.usdcAssociated === true
                              ? "Associated"
                              : activeHedera?.usdcAssociated === false
                                ? "Not associated"
                                : "Unknown"}
                          </div>
                        </div>
                      )}
                    </div>

                    <div className="flex flex-wrap items-center justify-between gap-2 border-t border-white/10 pt-2.5 text-xs">
                      <span className="inline-flex items-center gap-1 text-[11px] text-[var(--axiom-ink-secondary)]">
                        <ShieldCheck className="h-3.5 w-3.5 text-[#AFDDFF]" />
                        {acc.ownershipVerified
                          ? "Ownership verified"
                          : "Non-custodial read access"}
                      </span>

                      <div className="flex flex-wrap items-center gap-1.5">
                        {acc.kind === "hedera" &&
                          acc.connectionStatus === "Connected" &&
                          !acc.ownershipVerified && (
                            <button
                              type="button"
                              disabled={mutatingWalletId === "verify-hedera"}
                              onClick={async () => {
                                setServerError(null);
                                setMutatingWalletId("verify-hedera");
                                const res = await verifyHederaOwnership();
                                setMutatingWalletId(null);
                                if (!res.verified && res.error) setServerError(res.error);
                              }}
                              className="rounded-[3px] border border-[#AFDDFF]/45 bg-[#AFDDFF]/12 px-2.5 py-1 font-manrope text-[11px] text-[#AFDDFF] hover:bg-[#AFDDFF]/20 disabled:opacity-50"
                            >
                              {mutatingWalletId === "verify-hedera"
                                ? "Verifying..."
                                : "Verify Ownership"}
                            </button>
                          )}
                        <button
                          type="button"
                          onClick={() => {
                            setWalletDialogTab(
                              acc.kind === "hedera" ? "hedera" : "evm"
                            );
                            setWalletDialogOpen(true);
                          }}
                          className="rounded-[3px] border border-white/15 bg-black/50 px-2.5 py-1 font-manrope text-[11px] text-white hover:border-[#AFDDFF]/60 hover:text-[#AFDDFF]"
                        >
                          {acc.connectionStatus === "Connected"
                            ? "Reconnect"
                            : "Connect"}
                        </button>

                        {acc.role === "Read-only account" &&
                          acc.kind === "unichain" && (
                            <button
                              type="button"
                              disabled={mutatingWalletId === "bind-evm"}
                              onClick={() => void handleBindConnectedEvm()}
                              className="rounded-[3px] border border-[#AFDDFF]/45 bg-[#AFDDFF]/12 px-2.5 py-1 font-manrope text-[11px] text-[#AFDDFF] hover:bg-[#AFDDFF]/20 disabled:opacity-50"
                            >
                              Bind External Account
                            </button>
                          )}

                        {server.isGenuine &&
                          serverWallet &&
                          serverWallet.role !== "settlement" && (
                            <button
                              type="button"
                              disabled={mutatingWalletId === serverWallet.id}
                              onClick={() => void handleDisableServerWallet(serverWallet.id)}
                              className="rounded-[3px] border border-white/15 bg-black/50 px-2.5 py-1 font-manrope text-[11px] text-white/80 hover:border-[var(--axiom-danger)]/60 hover:text-[var(--axiom-danger)] disabled:opacity-50"
                            >
                              Disable
                            </button>
                          )}

                        {acc.canDisconnect && (
                          <button
                            type="button"
                            onClick={() => handleRequestDisconnect(acc)}
                            className="rounded-[3px] border border-white/15 bg-black/50 px-2.5 py-1 font-manrope text-[11px] text-white/80 hover:border-[var(--axiom-danger)]/60 hover:text-[var(--axiom-danger)]"
                          >
                            Disconnect
                          </button>
                        )}

                        <Link
                          href="/app/settings"
                          className="rounded-[3px] border border-white/15 bg-black/50 px-2.5 py-1 font-manrope text-[11px] text-white hover:border-[#AFDDFF]/60"
                        >
                          Manage
                        </Link>
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          </section>
        )}

        {activeTab === "obligations" && (
          <section
            aria-label="Treasury obligations"
            className="rounded-[6px] border border-white/12 bg-[#0B0E11]/78 backdrop-blur-md"
          >
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-white/10 px-4 py-3">
              <div>
                <h2 className="font-display text-sm font-semibold text-white">
                  Scheduled Payment Obligations
                </h2>
                <p className="text-[11px] text-[var(--axiom-ink-secondary)]">
                  Commitment records for liquidity planning — not payment execution authority.
                </p>
              </div>
              <button
                type="button"
                onClick={() => openAddObligation()}
                className="inline-flex items-center gap-1 rounded-[4px] border border-white/15 bg-black/50 px-3 py-1.5 font-manrope text-xs font-medium text-white hover:border-[#AFDDFF]/60 hover:text-[#AFDDFF]"
              >
                <Plus className="h-3.5 w-3.5" />
                Add Obligation
              </button>
            </div>

            {model.obligations.length === 0 ? (
              <CompactEmptyState
                icon={<Layers className="h-4 w-4 text-[#AFDDFF]" />}
                message={`No payment obligations configured for ${effectiveWorkspace.name}.`}
                actionLabel="Add Obligation"
                onAction={() => openAddObligation()}
              />
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full min-w-[820px] border-collapse text-left text-xs">
                  <thead>
                    <tr className="border-b border-white/10 font-mono-tabular text-[10px] uppercase text-[var(--axiom-ink-secondary)]">
                      <th className="px-4 py-2.5 font-medium">Obligation</th>
                      <th className="px-3 py-2.5 font-medium">Required Amount</th>
                      <th className="px-3 py-2.5 font-medium">Destination</th>
                      <th className="px-3 py-2.5 font-medium">Deadline</th>
                      <th className="px-3 py-2.5 font-medium">
                        Reserved (Planning)
                      </th>
                      <th className="px-3 py-2.5 font-medium">Status</th>
                      <th className="px-4 py-2.5 text-right font-medium">Actions</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-white/8">
                    {model.obligations.map((entry) => {
                      const obl = entry.obligation;
                      const badge = OBLIGATION_BADGE[obl.status];
                      const amountStr =
                        obl.requiredAsset === "HBAR"
                          ? `${formatIntegerTokenUnits(obl.amountMicro, 8, 2)} HBAR`
                          : `${formatMicroUsd(obl.amountMicro)} USDC`;
                      const plainNum =
                        entry.source?.amountFormatted ??
                        (Number(obl.amountMicro) / 1_000_000).toFixed(2);
                      const objectiveHref = `/app/intelligence/objectives/new?name=${encodeURIComponent(
                        `Fund: ${obl.name}`
                      )}&amount=${encodeURIComponent(
                        plainNum
                      )}&asset=${encodeURIComponent(
                        obl.requiredAsset
                      )}&deadline=${encodeURIComponent(obl.deadlineIso)}`;

                      return (
                        <tr key={obl.id} className="hover:bg-white/[0.02]">
                          <td className="px-4 py-3 font-medium text-white">
                            {obl.name}
                          </td>
                          <td className="px-3 py-3 font-mono-tabular text-white">
                            {amountStr}
                          </td>
                          <td className="px-3 py-3 font-mono-tabular text-[var(--axiom-ink-secondary)]">
                            {entry.destinationAccountId} · {obl.settlementNetwork}
                          </td>
                          <td className="px-3 py-3 font-mono-tabular text-white/85">
                            {formatObjectiveDeadline(obl.deadlineIso)}
                          </td>
                          <td className="px-3 py-3 font-mono-tabular text-[#AFDDFF]">
                            {entry.reservedFormatted}
                          </td>
                          <td className="px-3 py-3">
                            <span
                              className={`inline-block rounded-[3px] border px-1.5 py-0.5 font-mono-tabular text-[10px] ${badge.cls}`}
                            >
                              {badge.label}
                            </span>
                          </td>
                          <td className="px-4 py-3">
                            <div className="flex items-center justify-end gap-1.5">
                              <Link
                                href={objectiveHref}
                                className="inline-flex items-center gap-1 rounded-[3px] border border-[#AFDDFF]/45 bg-[#AFDDFF]/12 px-2 py-1 font-manrope text-[11px] font-medium text-[#AFDDFF] hover:bg-[#AFDDFF]/20"
                              >
                                Objective
                                <ArrowRight className="h-3 w-3" />
                              </Link>
                              {entry.isEditable && entry.source && (
                                <>
                                  <button
                                    type="button"
                                    aria-label={`Edit ${obl.name}`}
                                    onClick={() => openAddObligation(entry.source)}
                                    className="rounded-[3px] border border-white/15 bg-black/50 p-1.5 text-white/75 hover:border-[#AFDDFF]/60 hover:text-white"
                                  >
                                    <Pencil className="h-3 w-3" />
                                  </button>
                                  <button
                                    type="button"
                                    aria-label={`Cancel ${obl.name}`}
                                    onClick={() => void handleCancelObligation(obl.id)}
                                    className="rounded-[3px] border border-white/15 bg-black/50 p-1.5 text-white/75 hover:border-[var(--axiom-danger)]/60 hover:text-[var(--axiom-danger)]"
                                  >
                                    <X className="h-3 w-3" />
                                  </button>
                                </>
                              )}
                            </div>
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

        {activeTab === "allocation" && (
          <section
            aria-label="Capital allocation breakdown"
            className="space-y-4"
          >
            {model.allocation.concentrationNote && (
              <div className="flex items-center gap-2 rounded-[6px] border border-[var(--axiom-warn)]/35 bg-[var(--axiom-warn-dim)]/45 px-4 py-2.5 text-xs text-white">
                <Layers className="h-4 w-4 shrink-0 text-[var(--axiom-warn)]" />
                <span>{model.allocation.concentrationNote}</span>
              </div>
            )}

            <div className="grid grid-cols-1 gap-4 lg:grid-cols-3">
              {[
                { title: "By Network", items: model.allocation.byNetwork },
                { title: "By Asset", items: model.allocation.byAsset },
                {
                  title: "By Availability Status",
                  items: model.allocation.byAvailability,
                },
              ].map((group) => (
                <div
                  key={group.title}
                  className="space-y-3 rounded-[6px] border border-white/12 bg-[#0B0E11]/78 p-4 backdrop-blur-md"
                >
                  <h2 className="border-b border-white/10 pb-2 font-display text-sm font-semibold text-white">
                    {group.title}
                  </h2>
                  <div className="space-y-3">
                    {group.items.map((item) => (
                      <div key={item.id} className="space-y-1 text-xs">
                        <div className="flex items-center justify-between gap-2">
                          <span className="font-medium text-white">
                            {item.label}
                          </span>
                          <span className="font-mono-tabular text-white">
                            {item.amountLabel}
                            {item.sharePct !== null ? ` (${item.sharePct}%)` : ""}
                          </span>
                        </div>
                        <div className="h-1.5 w-full overflow-hidden rounded-[2px] bg-white/10">
                          <div
                            style={{ width: `${item.sharePct ?? 0}%` }}
                            className={`h-full ${TONE_COLOR[item.tone]}`}
                          />
                        </div>
                        <div className="text-[11px] text-[var(--axiom-ink-secondary)]">
                          {item.sublabel}
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              ))}
            </div>
          </section>
        )}

        {/* 4. Compact Financial Intelligence Horizon Integration */}
        <section
          aria-label="Financial intelligence signals"
          className="rounded-[6px] border border-white/12 bg-[#0B0E11]/78 p-4 backdrop-blur-md"
        >
          <div className="mb-2.5 flex items-center justify-between gap-2">
            <span className="font-mono-tabular text-[10px] uppercase tracking-wider text-[#AFDDFF]">
              Financial Intelligence Context
            </span>
            <Link
              href="/app/intelligence"
              className="inline-flex items-center gap-1 font-manrope text-xs font-medium text-[#AFDDFF] hover:underline"
            >
              Open Intelligence Workspace
              <ArrowRight className="h-3 w-3" />
            </Link>
          </div>
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-4">
            {model.intelligenceSignals.map((sig) => (
              <div
                key={sig.engine}
                className="rounded-[4px] border border-white/10 bg-black/45 px-3 py-2 text-xs"
              >
                <div className="flex items-center justify-between gap-1 font-mono-tabular text-[10px]">
                  <span className="truncate font-semibold text-white">
                    {sig.engine}
                  </span>
                  <span
                    className={
                      sig.status === "Notice"
                        ? "text-[var(--axiom-warn)]"
                        : sig.status === "Active"
                          ? "text-[#AFDDFF]"
                          : "text-white/50"
                    }
                  >
                    {sig.status}
                  </span>
                </div>
                <p className="mt-1 text-[11px] text-[var(--axiom-ink-secondary)]">
                  {sig.message}
                </p>
              </div>
            ))}
          </div>
        </section>
      </div>

      {/* Existing Onboarding Wallet Connection Dialog Reused Directly */}
      <WalletConnectionDialog
        open={walletDialogOpen}
        onOpenChange={setWalletDialogOpen}
        defaultTab={walletDialogTab}
        hederaEnvironment={effectiveWorkspace.environment}
        unichainEnvironment={
          effectiveWorkspace.externalFundingEnvironment ?? "unichain-sepolia"
        }
        onConnected={() => {
          void refreshBalances();
        }}
      />

      {/* Compact Obligation Creation / Edit Dialog */}
      <Dialog.Root open={oblDialogOpen} onOpenChange={setOblDialogOpen}>
        <Dialog.Portal>
          <Dialog.Overlay className="fixed inset-0 z-50 bg-black/75 backdrop-blur-sm" />
          <Dialog.Content className="fixed left-1/2 top-1/2 z-50 w-[94vw] max-w-md -translate-x-1/2 -translate-y-1/2 rounded-[6px] border border-white/15 bg-[#0B0E11] p-5 text-white shadow-2xl">
            <div className="flex items-start justify-between gap-3 border-b border-white/10 pb-3">
              <div>
                <Dialog.Title className="font-display text-base font-semibold text-white">
                  {editingOblId ? "Edit Obligation" : "Add Obligation"}
                </Dialog.Title>
                <Dialog.Description className="text-xs text-[var(--axiom-ink-secondary)]">
                  Commitment record for liquidity planning (never executes funds).
                </Dialog.Description>
              </div>
              <Dialog.Close className="rounded p-1 text-white/60 hover:text-white">
                <X className="h-4 w-4" />
              </Dialog.Close>
            </div>

            <form onSubmit={handleObligationSubmit} className="mt-4 space-y-3 text-xs">
              {oblErrors.length > 0 && (
                <div className="rounded-[4px] border border-[var(--axiom-danger)]/45 bg-[var(--axiom-danger-dim)] px-3 py-2 text-[11px] text-white">
                  {oblErrors.map((err) => (
                    <div key={err}>{err}</div>
                  ))}
                </div>
              )}

              <div>
                <label className="mb-1 block font-mono-tabular text-[10px] uppercase text-[var(--axiom-ink-secondary)]">
                  Obligation Name
                </label>
                <input
                  type="text"
                  required
                  value={oblName}
                  onChange={(e) => setOblName(e.target.value)}
                  placeholder="e.g. Vendor Settlement Tranche"
                  className="w-full rounded-[4px] border border-white/15 bg-black/60 px-3 py-2 text-xs text-white focus:border-[#AFDDFF] focus:outline-none"
                />
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="mb-1 block font-mono-tabular text-[10px] uppercase text-[var(--axiom-ink-secondary)]">
                    Amount
                  </label>
                  <input
                    type="text"
                    required
                    value={oblAmount}
                    onChange={(e) => setOblAmount(e.target.value)}
                    placeholder="50.00"
                    className="w-full rounded-[4px] border border-white/15 bg-black/60 px-3 py-2 font-mono-tabular text-xs text-white focus:border-[#AFDDFF] focus:outline-none"
                  />
                </div>
                <div>
                  <label className="mb-1 block font-mono-tabular text-[10px] uppercase text-[var(--axiom-ink-secondary)]">
                    Settlement Asset
                  </label>
                  <select
                    value={oblAsset}
                    onChange={(e) =>
                      setOblAsset(e.target.value as SettlementAsset)
                    }
                    className="w-full rounded-[4px] border border-white/15 bg-black/60 px-3 py-2 text-xs text-white focus:border-[#AFDDFF] focus:outline-none"
                  >
                    <option value="USDC">USDC (Circle HTS)</option>
                    <option value="HBAR">HBAR (Native)</option>
                  </select>
                </div>
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="mb-1 block font-mono-tabular text-[10px] uppercase text-[var(--axiom-ink-secondary)]">
                    Settlement Network
                  </label>
                  <input
                    type="text"
                    readOnly
                    value={hederaNet.name}
                    className="w-full cursor-not-allowed rounded-[4px] border border-white/10 bg-black/40 px-3 py-2 text-xs text-white/65"
                  />
                </div>
                <div>
                  <label className="mb-1 block font-mono-tabular text-[10px] uppercase text-[var(--axiom-ink-secondary)]">
                    Destination Account
                  </label>
                  <input
                    type="text"
                    required
                    value={oblDestAccount}
                    onChange={(e) => setOblDestAccount(e.target.value)}
                    placeholder="0.0.123456"
                    className="w-full rounded-[4px] border border-white/15 bg-black/60 px-3 py-2 font-mono-tabular text-xs text-white focus:border-[#AFDDFF] focus:outline-none"
                  />
                </div>
              </div>

              <div>
                <label className="mb-1 block font-mono-tabular text-[10px] uppercase text-[var(--axiom-ink-secondary)]">
                  Settlement Deadline
                </label>
                <input
                  type="datetime-local"
                  required
                  value={oblDeadlineLocal}
                  onChange={(e) => setOblDeadlineLocal(e.target.value)}
                  className="w-full rounded-[4px] border border-white/15 bg-black/60 px-3 py-2 font-mono-tabular text-xs text-white focus:border-[#AFDDFF] focus:outline-none"
                />
              </div>

              <div className="flex justify-end gap-2 border-t border-white/10 pt-3">
                <Dialog.Close asChild>
                  <button
                    type="button"
                    className="rounded-[4px] border border-white/15 bg-black/60 px-3 py-1.5 font-manrope text-xs text-white"
                  >
                    Cancel
                  </button>
                </Dialog.Close>
                <button
                  type="submit"
                  disabled={oblSubmitting}
                  className="rounded-[4px] bg-[#AFDDFF] px-4 py-1.5 font-manrope text-xs font-medium text-black hover:bg-[#c8e8ff] disabled:opacity-50"
                >
                  {oblSubmitting
                    ? "Saving..."
                    : editingOblId
                      ? "Save Changes"
                      : "Save Obligation"}
                </button>
              </div>
            </form>
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>
    </PageContainer>
  );
}
