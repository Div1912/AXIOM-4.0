"use client";

import { HederaDefiStatus } from "@/components/execution/SwapPanel";
import { TrustAndX402StatusBar } from "@/components/execution/Web3InfraPanels";
import { WorldModelPanel } from "@/components/execution/WorldModelPanel";
import { IntelligenceDecisionPanel } from "@/components/intelligence/IntelligenceDecisionPanel";
import {
  Fragment,
  useCallback,
  useEffect,
  useMemo,
  useState,
  useSyncExternalStore,
  type FormEvent,
} from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import * as Dialog from "@radix-ui/react-dialog";
import {
  AlertTriangle,
  ArrowRight,
  ChevronDown,
  ChevronUp,
  Coins,
  FileSearch,
  Lock,
  Plus,
  RefreshCw,
  Search,
  ShieldAlert,
  ShieldCheck,
  X,
} from "lucide-react";
import { PageContainer } from "@/components/app-shell/PageScaffold";
import { CompactEmptyState, CompactLoadingSkeleton } from "@/components/ui/StatePanels";
import { TechnicalDisclosure } from "@/components/ui/TechnicalDisclosure";
import { SECTION_TABS } from "@/lib/app-navigation";
import {
  getAllObjectivesSnapshot,
  subscribeObjectivesStore,
  type StoredFinancialObjective,
} from "@/lib/objectives";
import { formatObjectiveDeadline } from "@/lib/treasury-overview";
import {
  buildTrustCenterModel,
  generateTrustProviderId,
  getAllStoredProvidersSnapshot,
  resolveEnsProviderIdentity,
  saveStoredProvider,
  subscribeTrustStore,
  validateNewProviderInput,
  type EnsResolutionStatus,
  type EvidenceValidityStatus,
  type ProviderAuthStatus,
  type ServiceCategory,
  type StoredTrustProvider,
  type TrustProviderRow,
  type TrustTabKey,
} from "@/lib/trust-center";
import { useServerTreasury } from "@/lib/use-server-treasury";
import {
  fetchWorkspaceProviders,
  previewWorkspaceProviderEns,
  registerWorkspaceProvider,
  updateWorkspaceProvider,
} from "@/lib/workspace-api";
import {
  getActiveWorkspaceSnapshot,
  subscribeWorkspaceStore,
} from "@/lib/workspace-storage";
import type { TreasuryWorkspace } from "@/types/onboarding";

const EMPTY_OBJECTIVES: StoredFinancialObjective[] = [];
const EMPTY_PROVIDERS: StoredTrustProvider[] = [];

const SERVICE_CATEGORIES: ServiceCategory[] = [
  "Liquidity Probe",
  "Bridge Relay Telemetry",
  "Slippage Oracle",
  "Risk & Attestation",
  "Mirror Node Read",
];

const AUTH_CLS: Record<ProviderAuthStatus, string> = {
  Authorized:
    "border-[var(--axiom-success)]/35 bg-[var(--axiom-success-dim)] text-[var(--axiom-success)]",
  Restricted:
    "border-[var(--axiom-warn)]/40 bg-[var(--axiom-warn-dim)] text-[var(--axiom-warn)]",
  Revoked:
    "border-[var(--axiom-danger)]/45 bg-[var(--axiom-danger-dim)] text-[var(--axiom-danger)]",
  "Pending Authorization": "border-white/15 bg-black/50 text-[#AFDDFF]",
};

const ENS_CLS: Record<EnsResolutionStatus, string> = {
  "Resolved (Standard ENS)":
    "border-[var(--axiom-accent-border)] bg-[var(--axiom-accent-dim)] text-[var(--axiom-accent)]",
  Simulated:
    "border-[var(--axiom-warn)]/35 bg-[var(--axiom-warn-dim)] text-[var(--axiom-warn)]",
  "Pending Verification": "border-white/15 bg-black/50 text-white/75",
  Unresolved: "border-white/15 bg-white/5 text-white/60",
  Unsupported:
    "border-[var(--axiom-danger)]/35 bg-[var(--axiom-danger-dim)] text-[var(--axiom-danger)]",
};

const EVIDENCE_CLS: Record<EvidenceValidityStatus, string> = {
  Valid:
    "border-[var(--axiom-success)]/35 bg-[var(--axiom-success-dim)] text-[var(--axiom-success)]",
  Expired:
    "border-[var(--axiom-warn)]/45 bg-[var(--axiom-warn-dim)] text-[var(--axiom-warn)]",
  Revoked:
    "border-[var(--axiom-danger)]/45 bg-[var(--axiom-danger-dim)] text-[var(--axiom-danger)]",
  Unverified: "border-white/15 bg-white/5 text-white/65",
  Conflicting:
    "border-[var(--axiom-danger)]/45 bg-[var(--axiom-danger-dim)] text-[var(--axiom-danger)]",
  Unknown: "border-white/15 bg-black/50 text-white/60",
};

export function TrustCenterView({
  defaultTab = "providers",
  intelligenceNav = false,
}: {
  defaultTab?: TrustTabKey;
  intelligenceNav?: boolean;
} = {}) {
  const searchParams = useSearchParams();
  const urlTab = searchParams.get("tab");
  const initialTab: TrustTabKey =
    urlTab === "evidence" || urlTab === "spending" || urlTab === "providers"
      ? urlTab
      : defaultTab;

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

  const [tabOverride, setTabOverride] = useState<TrustTabKey | null>(null);
  const activeTab = tabOverride ?? initialTab;

  const [nowMs, setNowMs] = useState(() => Date.now());
  const [isRefreshing, setIsRefreshing] = useState(false);

  // Providers filters & details
  const [providerQuery, setProviderQuery] = useState("");
  const [authFilter, setAuthFilter] = useState<"all" | ProviderAuthStatus>("all");
  const [expandedProvId, setExpandedProvId] = useState<string | null>(null);
  const [pendingAuthConfirm, setPendingAuthConfirm] = useState<{
    row: TrustProviderRow;
    nextStatus: ProviderAuthStatus;
  } | null>(null);

  // Evidence filters & details
  const [evProviderFilter, setEvProviderFilter] = useState("all");
  const [evObjectiveFilter, setEvObjectiveFilter] = useState("all");
  const [evValidityFilter, setEvValidityFilter] = useState<
    "all" | EvidenceValidityStatus
  >("all");
  const [expandedEvId, setExpandedEvId] = useState<string | null>(null);

  // Spending EVSI expansion
  const [expandedPurId, setExpandedPurId] = useState<string | null>(null);

  // Add Provider modal
  const [addOpen, setAddOpen] = useState(false);
  const [newEnsName, setNewEnsName] = useState("");
  const [newCategory, setNewCategory] =
    useState<ServiceCategory>("Liquidity Probe");
  const [newEndpoint, setNewEndpoint] = useState("");
  const [newMaxPrice, setNewMaxPrice] = useState("0.15");
  const [newScope, setNewScope] = useState("Read-only market telemetry");
  const [addErrors, setAddErrors] = useState<string[]>([]);
  const [isResolvingEns, setIsResolvingEns] = useState(false);
  const [resolvedPreview, setResolvedPreview] = useState<{
    status: EnsResolutionStatus;
    address: string | null;
    note: string;
  } | null>(null);
  const server = useServerTreasury(workspace);

  const [serverProviders, setServerProviders] = useState<StoredTrustProvider[]>([]);
  const [actionFeedback, setActionFeedback] = useState<string | null>(null);
  const [providerBusy, setProviderBusy] = useState(false);

  const effectiveWorkspace = server.isGenuine ? (server.workspace ?? workspace) : workspace;
  const effectiveObjectives = server.isGenuine ? server.objectives : storedObjectives;

  const mapServerProvider = useCallback(
    (raw: Record<string, unknown>, ws: TreasuryWorkspace): StoredTrustProvider => {
      const effectiveStatus = String(raw.effectiveStatus ?? raw.authorizationStatus ?? "pending");
      const authorizationStatus: ProviderAuthStatus =
        effectiveStatus === "authorized"
          ? "Authorized"
          : effectiveStatus === "restricted"
            ? "Restricted"
            : effectiveStatus === "revoked" || effectiveStatus === "untrusted"
              ? "Revoked"
              : "Pending Authorization";

      const ensRaw = String(raw.ensStatus ?? "unresolved");
      const ensResolutionStatus: EnsResolutionStatus =
        ensRaw === "resolved"
          ? "Resolved (Standard ENS)"
          : ensRaw === "unsupported"
            ? "Unsupported"
            : ensRaw === "pending"
              ? "Pending Verification"
              : "Unresolved";

      const maxBase = Number(raw.maxPriceUsdc ?? 0);
      const parsedUsdc = Number.isFinite(maxBase) ? maxBase / 1_000_000 : 0;

      return {
        id: String(raw.id ?? ""),
        workspaceId: ws.id,
        mode: ws.mode,
        environment: ws.environment,
        ensName: String(raw.ensName ?? ""),
        resolvedAddress: raw.resolvedAddress ? String(raw.resolvedAddress) : null,
        serviceCategory: (String(raw.serviceCategory ?? "Risk & Attestation") as ServiceCategory),
        supportedEndpoint: String(raw.endpoint ?? ""),
        maxPurchasePriceUsdc: parsedUsdc,
        authorizationScope: String(raw.authorizationScope ?? "Read-only evidence telemetry"),
        authorizationStatus,
        ensResolutionStatus,
        ensStandardNote: String(
          raw.standardsNote ??
            (raw.reverseMatch === true
              ? "ENS L1 resolved + ENSIP-19 reverse binding verified (Draft ENSIP-25/26/31 extensions)."
              : "ENSv2 Draft ENSIP-25/26/31 extension metadata checked.")
        ),
        lastVerifiedAt: raw.verifiedAt ? String(raw.verifiedAt) : null,
        createdAt: String(raw.createdAt ?? ws.createdAt),
        updatedAt: String(raw.updatedAt ?? ws.updatedAt),
      };
    },
    []
  );

  const loadServerProviders = useCallback(async () => {
    if (!server.isGenuine || !server.serverId || !effectiveWorkspace) return;
    const res = await fetchWorkspaceProviders(server.serverId);
    if ("data" in res) {
      const list = Array.isArray(res.data) ? res.data : (res.data.providers ?? []);
      setServerProviders(list.map((row) => mapServerProvider(row, effectiveWorkspace)));
    }
  }, [effectiveWorkspace, mapServerProvider, server.isGenuine, server.serverId]);

  useEffect(() => {
    if (!server.isGenuine || !server.serverId || !effectiveWorkspace) return;
    let closed = false;
    void fetchWorkspaceProviders(server.serverId).then((res) => {
      if (closed || !("data" in res)) return;
      const list = Array.isArray(res.data) ? res.data : (res.data.providers ?? []);
      setServerProviders(list.map((row) => mapServerProvider(row, effectiveWorkspace)));
    });
    return () => {
      closed = true;
    };
  }, [effectiveWorkspace, mapServerProvider, server.isGenuine, server.serverId]);

  const model = useMemo(() => {
    if (!effectiveWorkspace) return null;
    return buildTrustCenterModel({
      workspace: effectiveWorkspace,
      storedObjectives: effectiveObjectives,
      storedProviders: server.isGenuine ? serverProviders : storedProviders,
      referenceNowMs: nowMs,
    });
  }, [effectiveObjectives, effectiveWorkspace, nowMs, server.isGenuine, serverProviders, storedProviders]);

  const handleRefreshAll = useCallback(async () => {
    if (!effectiveWorkspace) return;
    setIsRefreshing(true);
    setActionFeedback(null);
    try {
      if (server.isGenuine && server.serverId) {
        const res = await fetchWorkspaceProviders(server.serverId);
        if ("data" in res) {
          const list = Array.isArray(res.data) ? res.data : (res.data.providers ?? []);
          await Promise.all(
            list.map((prov) =>
              prov.id
                ? updateWorkspaceProvider(server.serverId!, String(prov.id), { refresh: true })
                : Promise.resolve(null)
            )
          );
          await loadServerProviders();
        }
        await server.reload();
        setNowMs(Date.now());
        return;
      }

      const userCustom = storedProviders.filter(
        (p) =>
          p.workspaceId === effectiveWorkspace.id &&
          p.mode === effectiveWorkspace.mode &&
          p.environment === effectiveWorkspace.environment &&
          p.id !== "demo-prov-x402"
      );
      await Promise.all(
        userCustom.map(async (prov) => {
          const res = await resolveEnsProviderIdentity(prov.ensName);
          saveStoredProvider({
            ...prov,
            ensResolutionStatus: res.ensResolutionStatus,
            resolvedAddress: res.resolvedAddress,
            ensStandardNote: res.note,
            lastVerifiedAt:
              res.ensResolutionStatus === "Resolved (Standard ENS)"
                ? res.checkedAtIso
                : prov.lastVerifiedAt,
            updatedAt: res.checkedAtIso,
          });
        })
      );
      setNowMs(Date.now());
    } finally {
      setIsRefreshing(false);
    }
  }, [effectiveWorkspace, loadServerProviders, server, storedProviders]);

  if (workspace === undefined) {
    return (
      <PageContainer layout="management">
        <CompactLoadingSkeleton rows={4} label="Loading trust center..." />
      </PageContainer>
    );
  }

  if (!workspace || !model) return null;

  const filteredProviders = model.providers.filter((p) => {
    if (authFilter !== "all" && p.authorizationStatus !== authFilter) {
      return false;
    }
    const q = providerQuery.trim().toLowerCase();
    if (!q) return true;
    return (
      p.ensIdentity.toLowerCase().includes(q) ||
      p.serviceCategory.toLowerCase().includes(q) ||
      (p.resolvedAddress ?? "").toLowerCase().includes(q)
    );
  });

  const filteredEvidence = model.evidence.filter((e) => {
    if (evProviderFilter !== "all" && e.providerIdentity !== evProviderFilter) {
      return false;
    }
    if (
      evObjectiveFilter !== "all" &&
      (e.relatedObjectiveId ?? "none") !== evObjectiveFilter
    ) {
      return false;
    }
    if (
      evValidityFilter !== "all" &&
      e.verificationStatus !== evValidityFilter
    ) {
      return false;
    }
    return true;
  });

  const applyConfirmedAuthChange = async () => {
    if (!pendingAuthConfirm) return;
    const { row, nextStatus } = pendingAuthConfirm;
    setActionFeedback(null);

    if (server.isGenuine && server.serverId) {
      const mappedStatus =
        nextStatus === "Authorized"
          ? "authorized"
          : nextStatus === "Restricted"
            ? "restricted"
            : nextStatus === "Revoked"
              ? "revoked"
              : "pending";
      setProviderBusy(true);
      try {
        const res = await updateWorkspaceProvider(server.serverId, row.id, {
          status: mappedStatus,
          ...(mappedStatus === "revoked"
            ? { reason: `Provider ${row.ensIdentity} revoked via Trust Center.` }
            : {}),
        });
        if ("error" in res) {
          setActionFeedback(res.error.message);
        } else {
          const inv = (res.data as { invalidation?: { invalidatedStrategyIds?: string[]; blockedRunIds?: string[] } | null })?.invalidation;
          if (inv) {
            setActionFeedback(
              `Revoked ${row.ensIdentity}: invalidated ${inv.invalidatedStrategyIds?.length ?? 0} dependent strategies and blocked ${inv.blockedRunIds?.length ?? 0} runs.`
            );
          } else {
            setActionFeedback(`Updated ${row.ensIdentity} authorization to ${nextStatus}.`);
          }
          await loadServerProviders();
          await server.reload();
        }
      } finally {
        setProviderBusy(false);
        setPendingAuthConfirm(null);
        setNowMs(Date.now());
      }
      return;
    }

    const base = row.stored;
    if (!base) {
      setPendingAuthConfirm(null);
      return;
    }
    saveStoredProvider({
      ...base,
      authorizationStatus: nextStatus,
      updatedAt: new Date().toISOString(),
    });
    setPendingAuthConfirm(null);
    setNowMs(Date.now());
  };

  const handleResolvePreview = async () => {
    setAddErrors([]);
    setIsResolvingEns(true);
    try {
      if (server.isGenuine && server.serverId) {
        const srv = await previewWorkspaceProviderEns(server.serverId, newEnsName);
        if ("data" in srv) {
          const r = srv.data.resolution as {
            ensStatus?: string;
            resolvedAddress?: string | null;
            endpoint?: string | null;
            detail?: string;
            reverseMatch?: boolean;
          };
          const status: EnsResolutionStatus =
            r.ensStatus === "resolved"
              ? "Resolved (Standard ENS)"
              : r.ensStatus === "unsupported"
                ? "Unsupported"
                : r.ensStatus === "pending"
                  ? "Pending Verification"
                  : "Unresolved";
          setResolvedPreview({
            status,
            address: r.resolvedAddress ?? null,
            note: `${r.detail ?? "ENS L1 resolution completed."} (ENSIP-19 reverse=${String(Boolean(r.reverseMatch))})`,
          });
          if (r.endpoint && !newEndpoint.trim()) {
            setNewEndpoint(r.endpoint);
          }
          return;
        }
      }

      const res = await resolveEnsProviderIdentity(newEnsName);
      setResolvedPreview({
        status: res.ensResolutionStatus,
        address: res.resolvedAddress,
        note: res.note,
      });
      if (res.verifiedEndpointText && !newEndpoint.trim()) {
        setNewEndpoint(res.verifiedEndpointText);
      }
    } finally {
      setIsResolvingEns(false);
    }
  };

  const handleAddProviderSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (!effectiveWorkspace) return;
    const check = validateNewProviderInput({
      ensName: newEnsName,
      supportedEndpoint: newEndpoint,
      maxPriceRaw: newMaxPrice,
      policyIntelCapUsdc: effectiveWorkspace.policy.maxIntelligenceBudgetUsdc,
      authorizationScope: newScope,
    });
    if (!check.valid) {
      setAddErrors(check.errors);
      return;
    }

    setIsResolvingEns(true);
    try {
      if (server.isGenuine && server.serverId) {
        const maxPriceBaseUnits = String(Math.max(1, Math.round(check.parsedMaxPrice * 1_000_000)));
        const res = await registerWorkspaceProvider(server.serverId, {
          ensName: newEnsName.trim(),
          serviceCategory: newCategory,
          endpoint: newEndpoint.trim(),
          authorizationScope: newScope.trim(),
          maxPriceUsdc: maxPriceBaseUnits,
        });
        if ("error" in res) {
          setAddErrors([res.error.message]);
          return;
        }
        await loadServerProviders();
        await server.reload();
        setAddOpen(false);
        setNewEnsName("");
        setNewEndpoint("");
        setResolvedPreview(null);
        setAddErrors([]);
        setActionFeedback(`Registered provider ${newEnsName.trim()} via server ENS verification.`);
        setNowMs(Date.now());
        return;
      }

      const ensRes = await resolveEnsProviderIdentity(newEnsName);
      const nowIso = new Date().toISOString();
      // Never silently authorize unverified providers during onboarding/add flow
      saveStoredProvider({
        id: generateTrustProviderId(),
        workspaceId: effectiveWorkspace.id,
        mode: effectiveWorkspace.mode,
        environment: effectiveWorkspace.environment,
        ensName: newEnsName.trim(),
        resolvedAddress: ensRes.resolvedAddress,
        serviceCategory: newCategory,
        supportedEndpoint: newEndpoint.trim(),
        maxPurchasePriceUsdc: check.parsedMaxPrice,
        authorizationScope: newScope.trim(),
        authorizationStatus: "Pending Authorization",
        ensResolutionStatus: ensRes.ensResolutionStatus,
        ensStandardNote: ensRes.note,
        lastVerifiedAt:
          ensRes.ensResolutionStatus === "Resolved (Standard ENS)"
            ? ensRes.checkedAtIso
            : null,
        createdAt: nowIso,
        updatedAt: nowIso,
      });
      setAddOpen(false);
      setNewEnsName("");
      setNewEndpoint("");
      setResolvedPreview(null);
      setAddErrors([]);
      setNowMs(Date.now());
    } finally {
      setIsResolvingEns(false);
    }
  };

  const tm = model.metrics;

  return (
    <PageContainer layout="management">
      <div className="space-y-4">
        {/* 1. Page Header + Contextual Tabs */}
        <div className="border-b border-white/10 pb-4">
          <div className="flex flex-col justify-between gap-3 lg:flex-row lg:items-end">
            <div className="min-w-0">
              <h1 className="font-graphik text-2xl tracking-tight text-white sm:text-[28px]">
                {intelligenceNav ? "Evidence & x402 Review" : "Trust Center"}
              </h1>
              <p className="mt-1 text-sm text-[var(--axiom-ink-secondary)]">
                {intelligenceNav
                  ? "Evaluate evidence provenance, EVSI acquisition rationale, and x402 budget usage."
                  : "Manage trusted intelligence sources, ENS verification status, and evidence spending limits."}
              </p>
              {intelligenceNav && (
                <nav
                  aria-label="Intelligence sections"
                  className="mt-3 flex flex-wrap items-center gap-1.5 text-xs"
                >
                  {SECTION_TABS.intelligence.map((tab) => {
                    const active = tab.href === "/app/intelligence/evidence";
                    return (
                      <Link
                        key={tab.href}
                        href={tab.href}
                        aria-current={active ? "page" : undefined}
                        className={`rounded-[4px] border px-2.5 py-1 font-manrope transition-colors ${
                          active
                            ? "border-[#AFDDFF]/55 bg-[#AFDDFF]/12 text-[#AFDDFF]"
                            : "border-white/12 bg-black/45 text-[var(--axiom-ink-secondary)] hover:text-white"
                        }`}
                      >
                        {tab.label}
                      </Link>
                    );
                  })}
                </nav>
              )}
            </div>

            <div className="flex shrink-0 flex-wrap items-center gap-2">
              <button
                type="button"
                disabled={isRefreshing}
                onClick={handleRefreshAll}
                className="inline-flex min-h-[36px] items-center gap-1.5 rounded-[4px] border border-white/15 bg-black/55 px-3 font-manrope text-xs font-medium text-white hover:border-[#AFDDFF]/60 hover:text-[#AFDDFF] disabled:opacity-50"
              >
                <RefreshCw
                  className={`h-3.5 w-3.5 ${isRefreshing ? "animate-spin" : ""}`}
                />
                Refresh Status
              </button>

              <button
                type="button"
                onClick={() => {
                  setAddErrors([]);
                  setResolvedPreview(null);
                  setAddOpen(true);
                }}
                className="inline-flex min-h-[36px] items-center gap-1.5 rounded-[4px] bg-[#AFDDFF] px-3.5 font-manrope text-xs font-medium text-black hover:bg-[#c8e8ff]"
              >
                <Plus className="h-3.5 w-3.5" />
                Add Provider
              </button>
            </div>
          </div>

          <nav
            aria-label="Trust Center sections"
            className="mt-4 -mb-[17px] flex items-center gap-1 overflow-x-auto pb-px"
          >
            {(
              [
                ["providers", "Providers"],
                ["evidence", "Evidence"],
                ["spending", "Intelligence Spending"],
              ] as const
            ).map(([key, label]) => {
              const active = activeTab === key;
              return (
                <button
                  key={key}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  onClick={() => setTabOverride(key)}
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

        {server.isGenuine && server.serverId && <TrustAndX402StatusBar workspaceId={server.serverId} />}
        {actionFeedback && (
          <div className="rounded-[6px] border border-[#AFDDFF]/35 bg-[#AFDDFF]/10 px-4 py-2.5 font-mono-tabular text-xs text-[#AFDDFF]">
            {actionFeedback}
          </div>
        )}
        {/* 2. Compact Provider & Evidence Metrics */}
        <section
          aria-label="Trust Center metrics"
          className="grid grid-cols-2 gap-3 lg:grid-cols-4"
        >
          <div className="rounded-[6px] border border-white/12 bg-[#0B0E11]/78 px-4 py-3 backdrop-blur-md">
            <div className="font-mono-tabular text-[10px] uppercase text-[var(--axiom-ink-secondary)]">
              Authorized Providers
            </div>
            <div className="mt-1 font-mono-tabular text-lg font-medium text-white">
              {tm.authorizedProviderCount} / {tm.totalProviderCount}
            </div>
          </div>
          <div className="rounded-[6px] border border-white/12 bg-[#0B0E11]/78 px-4 py-3 backdrop-blur-md">
            <div className="font-mono-tabular text-[10px] uppercase text-[var(--axiom-ink-secondary)]">
              Valid Evidence
            </div>
            <div className="mt-1 font-mono-tabular text-lg font-medium text-[#AFDDFF]">
              {tm.validEvidenceCount}
            </div>
          </div>
          <div className="rounded-[6px] border border-white/12 bg-[#0B0E11]/78 px-4 py-3 backdrop-blur-md">
            <div className="font-mono-tabular text-[10px] uppercase text-[var(--axiom-ink-secondary)]">
              Flagged / Revoked
            </div>
            <div
              className={`mt-1 font-mono-tabular text-lg font-medium ${
                tm.flaggedEvidenceCount > 0
                  ? "text-[var(--axiom-danger)]"
                  : "text-white"
              }`}
            >
              {tm.flaggedEvidenceCount}
            </div>
          </div>
          <div className="rounded-[6px] border border-white/12 bg-[#0B0E11]/78 px-4 py-3 backdrop-blur-md">
            <div className="font-mono-tabular text-[10px] uppercase text-[var(--axiom-ink-secondary)]">
              Remaining Intel Budget
            </div>
            <div className="mt-1 font-mono-tabular text-lg font-medium text-white">
              ${model.spending.remainingBudgetUsdc.toFixed(2)} USDC
            </div>
          </div>
        </section>

        {/* Global Evidence Invalidation Banner when decisions are affected */}
        {model.invalidatedImpacts.length > 0 && (
          <section
            aria-label="Dependent decisions affected by invalid evidence"
            className="space-y-2 rounded-[6px] border border-[var(--axiom-danger)]/45 bg-[var(--axiom-danger-dim)]/35 p-4 text-xs backdrop-blur-md"
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2 font-display font-semibold text-white">
                <ShieldAlert className="h-4 w-4 text-[var(--axiom-danger)]" />
                <span>
                  Evidence Invalidation Impact ({model.invalidatedImpacts.length})
                </span>
              </div>
              <Link
                href="/app/intelligence/strategies"
                className="inline-flex items-center gap-1 font-manrope text-xs font-medium text-[#AFDDFF] hover:underline"
              >
                Re-evaluate Strategies
                <ArrowRight className="h-3 w-3" />
              </Link>
            </div>
            <div className="space-y-1.5">
              {model.invalidatedImpacts.map((imp) => (
                <div
                  key={imp.id}
                  className="rounded-[4px] border border-white/10 bg-black/50 px-3 py-2 text-[11px]"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2 text-white">
                    <span className="font-medium">
                      {imp.providerIdentity}: {imp.reason}
                    </span>
                    <span className="font-mono-tabular text-[10px] text-[var(--axiom-warn)]">
                      Objective: {imp.objectiveName}
                    </span>
                  </div>
                  <div className="mt-0.5 text-[var(--axiom-ink-secondary)]">
                    Flagged paths: {imp.strategyReferences.join(", ")} ·{" "}
                    {imp.completedTxNote}
                  </div>
                </div>
              ))}
            </div>
          </section>
        )}

        {/* Confirmation Prompt for Provider Authorization Change */}
        {pendingAuthConfirm && (
          <section
            aria-label="Confirm provider authorization change"
            className="flex flex-wrap items-center justify-between gap-3 rounded-[6px] border border-[var(--axiom-warn)]/45 bg-[var(--axiom-warn-dim)]/55 px-4 py-3 text-xs"
          >
            <div className="space-y-0.5">
              <div className="font-medium text-white">
                Set {pendingAuthConfirm.row.ensIdentity} to{" "}
                <span className="font-mono-tabular text-[#AFDDFF]">
                  {pendingAuthConfirm.nextStatus}
                </span>
                ?
              </div>
              <p className="text-[11px] text-[var(--axiom-ink-secondary)]">
                {server.isGenuine
                  ? "Persists workspace provider authorization and, on revocation, invalidates dependent strategies, x402 challenges, and unexecuted runs."
                  : "Updates local workspace authorization only — does not sign or execute an on-chain ENS/x402 revocation."}
              </p>
            </div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                disabled={providerBusy}
                onClick={() => setPendingAuthConfirm(null)}
                className="rounded-[4px] border border-white/15 bg-black/60 px-3 py-1.5 text-white disabled:opacity-50"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={providerBusy}
                onClick={() => void applyConfirmedAuthChange()}
                className="rounded-[4px] bg-[#AFDDFF] px-3 py-1.5 font-medium text-black disabled:opacity-50"
              >
                {providerBusy ? "Applying..." : "Confirm Change"}
              </button>
            </div>
          </section>
        )}

        {/* TAB 1: PROVIDERS */}
        {activeTab === "providers" && (
          <section
            aria-label="Evidence providers"
            className="rounded-[6px] border border-white/12 bg-[#0B0E11]/78 backdrop-blur-md"
          >
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-white/10 px-4 py-3">
              <div className="relative">
                <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-white/45" />
                <input
                  type="search"
                  value={providerQuery}
                  onChange={(e) => setProviderQuery(e.target.value)}
                  placeholder="Search ENS identity or address..."
                  aria-label="Search providers"
                  className="min-h-[32px] w-[220px] rounded-[4px] border border-white/15 bg-black/55 pl-8 pr-2.5 text-xs text-white placeholder:text-white/40 focus:border-[#AFDDFF] focus:outline-none"
                />
              </div>

              <div className="flex flex-wrap items-center gap-1 font-mono-tabular text-[10px]">
                {(
                  [
                    ["all", "All"],
                    ["Authorized", "Authorized"],
                    ["Restricted", "Restricted"],
                    ["Revoked", "Revoked"],
                    ["Pending Authorization", "Pending"],
                  ] as const
                ).map(([val, lbl]) => (
                  <button
                    key={val}
                    type="button"
                    onClick={() => setAuthFilter(val)}
                    className={`rounded-[3px] border px-2 py-1 ${
                      authFilter === val
                        ? "border-[#AFDDFF]/55 bg-[#AFDDFF]/15 text-[#AFDDFF]"
                        : "border-white/12 bg-black/45 text-white/70 hover:text-white"
                    }`}
                  >
                    {lbl}
                  </button>
                ))}
              </div>
            </div>

            {filteredProviders.length === 0 ? (
              <CompactEmptyState
                icon={<Search className="h-4 w-4 text-[#AFDDFF]" />}
                message="No providers match current search or authorization filters."
                actionLabel={
                  authFilter !== "all" || providerQuery
                    ? "Clear Filters"
                    : undefined
                }
                onAction={
                  authFilter !== "all" || providerQuery
                    ? () => {
                        setAuthFilter("all");
                        setProviderQuery("");
                      }
                    : undefined
                }
              />
            ) : (
            <div className="overflow-x-auto">
              <table className="w-full min-w-[780px] border-collapse text-left text-xs">
                <thead>
                  <tr className="border-b border-white/10 font-mono-tabular text-[10px] uppercase text-[var(--axiom-ink-secondary)]">
                    <th className="px-4 py-2.5 font-medium">ENS Identity</th>
                    <th className="px-3 py-2.5 font-medium">Category</th>
                    <th className="px-3 py-2.5 font-medium">ENS Resolution</th>
                    <th className="px-3 py-2.5 font-medium">Authorization</th>
                    <th className="px-3 py-2.5 font-medium">Evidence</th>
                    <th className="px-3 py-2.5 font-medium">Last Verified</th>
                    <th className="px-3 py-2.5 font-medium">Reliability</th>
                    <th className="px-4 py-2.5 text-right font-medium">Details</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-white/8">
                  {filteredProviders.map((prov) => {
                    const open = expandedProvId === prov.id;
                    return (
                      <Fragment key={prov.id}>
                        <tr
                          onClick={() =>
                            setExpandedProvId(open ? null : prov.id)
                          }
                          className="cursor-pointer transition-colors hover:bg-white/[0.03]"
                        >
                          <td className="px-4 py-3 font-mono-tabular font-medium text-white">
                            {prov.ensIdentity}
                          </td>
                          <td className="px-3 py-3 text-[var(--axiom-ink-secondary)]">
                            {prov.serviceCategory}
                          </td>
                          <td className="px-3 py-3">
                            <span
                              className={`inline-block rounded-[3px] border px-1.5 py-0.5 font-mono-tabular text-[10px] ${ENS_CLS[prov.ensResolutionStatus]}`}
                            >
                              {prov.ensResolutionStatus}
                            </span>
                          </td>
                          <td className="px-3 py-3">
                            <span
                              className={`inline-block rounded-[3px] border px-1.5 py-0.5 font-mono-tabular text-[10px] ${AUTH_CLS[prov.authorizationStatus]}`}
                            >
                              {prov.authorizationStatus}
                            </span>
                          </td>
                          <td className="px-3 py-3">
                            <span
                              className={`inline-block rounded-[3px] border px-1.5 py-0.5 font-mono-tabular text-[10px] ${EVIDENCE_CLS[prov.evidenceVerificationStatus]}`}
                            >
                              {prov.evidenceVerificationStatus}
                            </span>
                          </td>
                          <td className="px-3 py-3 font-mono-tabular text-white/80">
                            {prov.lastVerifiedAt
                              ? formatObjectiveDeadline(prov.lastVerifiedAt)
                              : "Never"}
                          </td>
                          <td className="px-3 py-3 font-mono-tabular text-white/60">
                            {prov.reliabilityLabel ?? "Unavailable"}
                          </td>
                          <td className="px-4 py-3 text-right">
                            <button
                              type="button"
                              aria-expanded={open}
                              onClick={(e) => {
                                e.stopPropagation();
                                setExpandedProvId(open ? null : prov.id);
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
                                    Resolved Address
                                  </div>
                                  <div className="mt-0.5 truncate font-mono-tabular text-white">
                                    {prov.resolvedAddress ?? "Unresolved"}
                                  </div>
                                </div>
                                <div>
                                  <div className="font-mono-tabular text-[10px] uppercase text-[var(--axiom-ink-secondary)]">
                                    Endpoint &amp; Pricing
                                  </div>
                                  <div className="mt-0.5 truncate text-white">
                                    {prov.supportedEndpoint} ({prov.pricingLabel})
                                  </div>
                                </div>
                                <div>
                                  <div className="font-mono-tabular text-[10px] uppercase text-[var(--axiom-ink-secondary)]">
                                    Authorization Scope
                                  </div>
                                  <div className="mt-0.5 text-white">
                                    {prov.authorizationScope}
                                  </div>
                                </div>
                                <div>
                                  <div className="font-mono-tabular text-[10px] uppercase text-[var(--axiom-ink-secondary)]">
                                    Evidence Types &amp; Notes
                                  </div>
                                  <div className="mt-0.5 text-white/85">
                                    {prov.supportedEvidenceTypes.join(", ")} ·{" "}
                                    {prov.ensStandardNote}
                                  </div>
                                </div>
                              </div>

                              <div className="flex flex-wrap items-center justify-between gap-2 border-t border-white/10 pt-2.5">
                                <span className="text-[11px] text-[var(--axiom-ink-secondary)]">
                                  {prov.authorizationLayerNote}. ENS resolution does not validate data accuracy.
                                </span>

                                {prov.canManageAuth && (
                                  <div className="flex flex-wrap items-center gap-1.5">
                                    {prov.authorizationStatus !== "Authorized" && (
                                      <button
                                        type="button"
                                        onClick={() =>
                                          setPendingAuthConfirm({
                                            row: prov,
                                            nextStatus: "Authorized",
                                          })
                                        }
                                        className="rounded-[3px] border border-[var(--axiom-success)]/45 bg-[var(--axiom-success-dim)] px-2.5 py-1 font-manrope text-[11px] text-[var(--axiom-success)]"
                                      >
                                        Authorize
                                      </button>
                                    )}
                                    {prov.authorizationStatus !== "Restricted" && (
                                      <button
                                        type="button"
                                        onClick={() =>
                                          setPendingAuthConfirm({
                                            row: prov,
                                            nextStatus: "Restricted",
                                          })
                                        }
                                        className="rounded-[3px] border border-[var(--axiom-warn)]/45 bg-[var(--axiom-warn-dim)] px-2.5 py-1 font-manrope text-[11px] text-[var(--axiom-warn)]"
                                      >
                                        Restrict
                                      </button>
                                    )}
                                    {prov.authorizationStatus !== "Revoked" && (
                                      <button
                                        type="button"
                                        onClick={() =>
                                          setPendingAuthConfirm({
                                            row: prov,
                                            nextStatus: "Revoked",
                                          })
                                        }
                                        className="rounded-[3px] border border-[var(--axiom-danger)]/45 bg-[var(--axiom-danger-dim)] px-2.5 py-1 font-manrope text-[11px] text-[var(--axiom-danger)]"
                                      >
                                        Revoke
                                      </button>
                                    )}
                                  </div>
                                )}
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

        {/* TAB 2: EVIDENCE */}
        {activeTab === "evidence" && (
          <section
            aria-label="Evidence inventory"
            className="rounded-[6px] border border-white/12 bg-[#0B0E11]/78 backdrop-blur-md"
          >
            <div className="flex flex-wrap items-center gap-2 border-b border-white/10 px-4 py-3 text-xs">
              <select
                aria-label="Filter by provider"
                value={evProviderFilter}
                onChange={(e) => setEvProviderFilter(e.target.value)}
                className="rounded-[4px] border border-white/15 bg-black/60 px-2.5 py-1.5 text-white"
              >
                <option value="all">All Providers</option>
                {Array.from(
                  new Set(model.evidence.map((e) => e.providerIdentity))
                ).map((id) => (
                  <option key={id} value={id}>
                    {id}
                  </option>
                ))}
              </select>

              <select
                aria-label="Filter by objective"
                value={evObjectiveFilter}
                onChange={(e) => setEvObjectiveFilter(e.target.value)}
                className="rounded-[4px] border border-white/15 bg-black/60 px-2.5 py-1.5 text-white"
              >
                <option value="all">All Objectives</option>
                {model.evidence.map((e) => (
                  <option
                    key={e.relatedObjectiveId ?? "none"}
                    value={e.relatedObjectiveId ?? "none"}
                  >
                    {e.relatedObjectiveName}
                  </option>
                ))}
              </select>

              <select
                aria-label="Filter by evidence validity"
                value={evValidityFilter}
                onChange={(e) =>
                  setEvValidityFilter(
                    e.target.value as "all" | EvidenceValidityStatus
                  )
                }
                className="rounded-[4px] border border-white/15 bg-black/60 px-2.5 py-1.5 text-white"
              >
                <option value="all">All Validity Statuses</option>
                <option value="Valid">Valid</option>
                <option value="Expired">Expired</option>
                <option value="Revoked">Revoked</option>
                <option value="Unverified">Unverified</option>
                <option value="Conflicting">Conflicting</option>
                <option value="Unknown">Unknown</option>
              </select>
            </div>

            {filteredEvidence.length === 0 ? (
              <CompactEmptyState
                icon={<FileSearch className="h-4 w-4 text-[#AFDDFF]" />}
                message={`No evidence records match current filters for ${workspace.name}.`}
                actionLabel={
                  evProviderFilter !== "all" ||
                  evObjectiveFilter !== "all" ||
                  evValidityFilter !== "all"
                    ? "Reset Filters"
                    : undefined
                }
                onAction={
                  evProviderFilter !== "all" ||
                  evObjectiveFilter !== "all" ||
                  evValidityFilter !== "all"
                    ? () => {
                        setEvProviderFilter("all");
                        setEvObjectiveFilter("all");
                        setEvValidityFilter("all");
                      }
                    : undefined
                }
              />
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full min-w-[820px] border-collapse text-left text-xs">
                  <thead>
                    <tr className="border-b border-white/10 font-mono-tabular text-[10px] uppercase text-[var(--axiom-ink-secondary)]">
                      <th className="px-4 py-2.5 font-medium">Evidence Type</th>
                      <th className="px-3 py-2.5 font-medium">Provider</th>
                      <th className="px-3 py-2.5 font-medium">Objective</th>
                      <th className="px-3 py-2.5 font-medium">Cost</th>
                      <th className="px-3 py-2.5 font-medium">Timestamp / Expiry</th>
                      <th className="px-3 py-2.5 font-medium">Status</th>
                      <th className="px-3 py-2.5 font-medium">Applicability</th>
                      <th className="px-4 py-2.5 text-right font-medium">
                        Provenance
                      </th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-white/8">
                    {filteredEvidence.map((ev) => {
                      const open = expandedEvId === ev.id;
                      return (
                        <Fragment key={ev.id}>
                          <tr
                            onClick={() => setExpandedEvId(open ? null : ev.id)}
                            className="cursor-pointer transition-colors hover:bg-white/[0.03]"
                          >
                            <td className="px-4 py-3 font-medium text-white">
                              {ev.evidenceType}
                            </td>
                            <td className="px-3 py-3 font-mono-tabular text-[var(--axiom-ink-secondary)]">
                              {ev.providerIdentity}
                            </td>
                            <td className="px-3 py-3 text-white/85">
                              {ev.relatedObjectiveName}
                            </td>
                            <td className="px-3 py-3 font-mono-tabular text-white">
                              {ev.acquisitionCostLabel}
                            </td>
                            <td className="px-3 py-3 font-mono-tabular text-[11px] text-white/75">
                              {formatObjectiveDeadline(ev.timestampIso)}
                              {ev.expiryIso
                                ? ` / Exp ${formatObjectiveDeadline(ev.expiryIso)}`
                                : ""}
                            </td>
                            <td className="px-3 py-3">
                              <span
                                className={`inline-block rounded-[3px] border px-1.5 py-0.5 font-mono-tabular text-[10px] ${EVIDENCE_CLS[ev.verificationStatus]}`}
                              >
                                {ev.verificationStatus}
                              </span>
                            </td>
                            <td className="px-3 py-3 text-xs text-white/85">
                              {ev.applicabilityStatus}
                            </td>
                            <td className="px-4 py-3 text-right">
                              <button
                                type="button"
                                aria-expanded={open}
                                onClick={(e) => {
                                  e.stopPropagation();
                                  setExpandedEvId(open ? null : ev.id);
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
                                colSpan={8}
                                className="grid grid-cols-1 gap-3 px-4 py-3 text-xs sm:grid-cols-2 lg:grid-cols-4"
                              >
                                <div>
                                  <div className="font-mono-tabular text-[10px] uppercase text-[var(--axiom-ink-secondary)]">
                                    Provenance &amp; Signature
                                  </div>
                                  <div className="mt-0.5 text-white">
                                    {ev.provenance} ({ev.signatureStatus})
                                  </div>
                                </div>
                                <div>
                                  <div className="font-mono-tabular text-[10px] uppercase text-[var(--axiom-ink-secondary)]">
                                    Content Hash
                                  </div>
                                  <div className="mt-0.5 font-mono-tabular text-white/75">
                                    {ev.contentHash ?? "Unavailable"}
                                  </div>
                                </div>
                                <div>
                                  <div className="font-mono-tabular text-[10px] uppercase text-[var(--axiom-ink-secondary)]">
                                    Affected Strategies
                                  </div>
                                  <div className="mt-0.5 text-white">
                                    {ev.affectedStrategies.join(", ")}
                                  </div>
                                </div>
                                <div>
                                  <div className="font-mono-tabular text-[10px] uppercase text-[var(--axiom-ink-secondary)]">
                                    Assumptions
                                  </div>
                                  <div className="mt-0.5 text-white/85">
                                    {ev.assumptions.join(" · ")}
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

        {/* TAB 3: INTELLIGENCE SPENDING */}
        {activeTab === "spending" && (
          <section
            aria-label="Intelligence spending and EVSI purchases"
            className="space-y-4"
          >
            <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
              <div className="rounded-[6px] border border-white/12 bg-[#0B0E11]/78 px-4 py-3 backdrop-blur-md">
                <div className="font-mono-tabular text-[10px] uppercase text-[var(--axiom-ink-secondary)]">
                  Authorized Intel Budget
                </div>
                <div className="mt-1 font-mono-tabular text-base font-medium text-white">
                  ${model.spending.authorizedBudgetUsdc.toFixed(2)} USDC
                </div>
              </div>
              <div className="rounded-[6px] border border-white/12 bg-[#0B0E11]/78 px-4 py-3 backdrop-blur-md">
                <div className="font-mono-tabular text-[10px] uppercase text-[var(--axiom-ink-secondary)]">
                  Actual Intel Spending
                </div>
                <div className="mt-1 font-mono-tabular text-base font-medium text-white">
                  ${model.spending.actualSpendingUsdc.toFixed(2)} USDC
                </div>
              </div>
              <div className="rounded-[6px] border border-white/12 bg-[#0B0E11]/78 px-4 py-3 backdrop-blur-md">
                <div className="font-mono-tabular text-[10px] uppercase text-[var(--axiom-ink-secondary)]">
                  Remaining Intel Budget
                </div>
                <div className="mt-1 font-mono-tabular text-base font-medium text-[#AFDDFF]">
                  ${model.spending.remainingBudgetUsdc.toFixed(2)} USDC
                </div>
              </div>
              <div className="rounded-[6px] border border-white/12 bg-[#0B0E11]/78 px-4 py-3 backdrop-blur-md">
                <div className="font-mono-tabular text-[10px] uppercase text-[var(--axiom-ink-secondary)]">
                  Verified Purchases
                </div>
                <div className="mt-1 font-mono-tabular text-base font-medium text-white">
                  {model.spending.verifiedPurchaseCount}
                </div>
              </div>
            </div>

            <div className="rounded-[6px] border border-white/12 bg-[#0B0E11]/78 backdrop-blur-md">
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-white/10 px-4 py-3">
                <div className="flex items-center gap-2">
                  <Coins className="h-4 w-4 text-[#AFDDFF]" />
                  <h2 className="font-display text-sm font-semibold text-white">
                    Intelligence Acquisition History
                  </h2>
                </div>
                <span className="font-mono-tabular text-[10px] text-[var(--axiom-ink-secondary)]">
                  Separate from swap &amp; execution budgets · x402 payments offline in Phase 03.10
                </span>
              </div>

              {model.spending.rows.length === 0 ? (
                <CompactEmptyState
                  icon={<Coins className="h-4 w-4 text-[#AFDDFF]" />}
                  message="No x402 intelligence purchases recorded in live mode. Live EVSI acquisition connects in Phase 04.04."
                  actionLabel="View Strategy Lab"
                  actionHref="/app/intelligence/strategies"
                />
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full min-w-[720px] border-collapse text-left text-xs">
                    <thead>
                      <tr className="border-b border-white/10 font-mono-tabular text-[10px] uppercase text-[var(--axiom-ink-secondary)]">
                        <th className="px-4 py-2.5 font-medium">Provider</th>
                        <th className="px-3 py-2.5 font-medium">Evidence Purchased</th>
                        <th className="px-3 py-2.5 font-medium">Cost</th>
                        <th className="px-3 py-2.5 font-medium">Objective</th>
                        <th className="px-3 py-2.5 font-medium">Payment Status</th>
                        <th className="px-3 py-2.5 font-medium">Tx Ref</th>
                        <th className="px-4 py-2.5 text-right font-medium">EVSI</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-white/8">
                      {model.spending.rows.map((pur) => {
                        const open = expandedPurId === pur.id;
                        return (
                          <Fragment key={pur.id}>
                            <tr
                              onClick={() =>
                                setExpandedPurId(open ? null : pur.id)
                              }
                              className="cursor-pointer transition-colors hover:bg-white/[0.03]"
                            >
                              <td className="px-4 py-3 font-mono-tabular text-white">
                                {pur.providerIdentity}
                              </td>
                              <td className="px-3 py-3 text-white">
                                {pur.evidencePurchased}
                              </td>
                              <td className="px-3 py-3 font-mono-tabular text-white">
                                {pur.costLabel}
                              </td>
                              <td className="px-3 py-3 text-[var(--axiom-ink-secondary)]">
                                {pur.relatedObjectiveLabel}
                              </td>
                              <td className="px-3 py-3 font-mono-tabular text-[var(--axiom-warn)]">
                                {pur.paymentStatus}
                              </td>
                              <td className="px-3 py-3 font-mono-tabular text-white/60">
                                {pur.txReference ?? "None (No live x402 tx)"}
                              </td>
                              <td className="px-4 py-3 text-right">
                                {pur.evsi && (
                                  <button
                                    type="button"
                                    aria-expanded={open}
                                    onClick={(e) => {
                                      e.stopPropagation();
                                      setExpandedPurId(open ? null : pur.id);
                                    }}
                                    className="inline-flex items-center gap-1 rounded-[3px] border border-white/12 bg-black/45 px-2 py-1 font-mono-tabular text-[10px] text-[#AFDDFF]"
                                  >
                                    {open ? "Hide" : "EVSI"}
                                    {open ? (
                                      <ChevronUp className="h-3 w-3" />
                                    ) : (
                                      <ChevronDown className="h-3 w-3" />
                                    )}
                                  </button>
                                )}
                              </td>
                            </tr>
                            {open && pur.evsi && (
                              <tr className="bg-black/35">
                                <td colSpan={7} className="px-4 py-3 text-xs">
                                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
                                    <div>
                                      <div className="font-mono-tabular text-[10px] uppercase text-[var(--axiom-ink-secondary)]">
                                        Information Gap
                                      </div>
                                      <div className="mt-0.5 text-white">
                                        {pur.evsi.informationGap}
                                      </div>
                                    </div>
                                    <div>
                                      <div className="font-mono-tabular text-[10px] uppercase text-[var(--axiom-ink-secondary)]">
                                        Estimated Value (EVSI)
                                      </div>
                                      <div className="mt-0.5 font-mono-tabular text-[var(--axiom-success)]">
                                        {pur.evsi.estimatedValueLabel}
                                      </div>
                                    </div>
                                    <div>
                                      <div className="font-mono-tabular text-[10px] uppercase text-[var(--axiom-ink-secondary)]">
                                        Decision
                                      </div>
                                      <div className="mt-0.5 text-white">
                                        {pur.evsi.decisionLabel}
                                      </div>
                                    </div>
                                    <div>
                                      <div className="font-mono-tabular text-[10px] uppercase text-[var(--axiom-ink-secondary)]">
                                        Assumptions
                                      </div>
                                      <div className="mt-0.5 text-white/85">
                                        {pur.evsi.assumptions.join(" · ")}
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
            </div>
          </section>
        )}

        {/* Contextual Footer Links */}
        <section
          aria-label="Trust Center navigation links"
          className="flex flex-wrap items-center justify-between gap-2 rounded-[6px] border border-white/12 bg-[#0B0E11]/78 px-4 py-3 text-xs backdrop-blur-md"
        >
          <span className="inline-flex items-center gap-1.5 text-[var(--axiom-ink-secondary)]">
            <Lock className="h-3.5 w-3.5 text-[#AFDDFF]" />
            Workspace permissions are non-custodial UI controls; live x402 payments require backend authorization.
          </span>
            <div className="flex flex-wrap items-center gap-2">
            <Link
              href="/app/intelligence/evidence"
              className="inline-flex items-center gap-1 rounded-[5px] border border-white/15 bg-black/55 px-3 py-1.5 font-manrope font-medium text-white hover:border-[#AFDDFF]/60 hover:text-[#AFDDFF]"
            >
              <FileSearch className="h-3.5 w-3.5" />
              Evidence Explorer
            </Link>
            <Link
              href="/app/intelligence/strategies"
              className="rounded-[5px] border border-white/15 bg-black/55 px-3 py-1.5 font-manrope font-medium text-white hover:border-[#AFDDFF]/60 hover:text-[#AFDDFF]"
            >
              Strategy Comparison
            </Link>
            <Link
              href="/app/intelligence"
              className="inline-flex items-center gap-1 rounded-[5px] bg-[#AFDDFF] px-3 py-1.5 font-manrope font-medium text-black hover:bg-[#c8e8ff]"
            >
              Intelligence
              <ArrowRight className="h-3.5 w-3.5" />
            </Link>
          </div>
        </section>

        {server.isGenuine && server.serverId && (
          <TechnicalDisclosure
            title="Advanced Technical Details"
            subtitle="EVSI evaluation portfolio, World Model evidence state, and Hedera DeFi capability checks"
          >
            <HederaDefiStatus workspaceId={server.serverId} />
            <WorldModelPanel workspaceId={server.serverId} focus="evidence" compact />
            <IntelligenceDecisionPanel workspaceId={server.serverId} focus="evidence" compact />
          </TechnicalDisclosure>
        )}
      </div>

      {/* Add Provider Dialog */}
      <Dialog.Root open={addOpen} onOpenChange={setAddOpen}>
        <Dialog.Portal>
          <Dialog.Overlay className="fixed inset-0 z-50 bg-black/75 backdrop-blur-sm" />
          <Dialog.Content className="fixed left-1/2 top-1/2 z-50 w-[94vw] max-w-md -translate-x-1/2 -translate-y-1/2 rounded-[6px] border border-white/15 bg-[#0B0E11] p-5 text-white shadow-2xl">
            <div className="flex items-start justify-between gap-3 border-b border-white/10 pb-3">
              <div>
                <Dialog.Title className="font-display text-base font-semibold text-white">
                  Add Evidence Provider
                </Dialog.Title>
                <Dialog.Description className="text-xs text-[var(--axiom-ink-secondary)]">
                  Resolves standard ENS records without silent authorization.
                </Dialog.Description>
              </div>
              <Dialog.Close className="rounded p-1 text-white/60 hover:text-white">
                <X className="h-4 w-4" />
              </Dialog.Close>
            </div>

            <form onSubmit={handleAddProviderSubmit} className="mt-4 space-y-3 text-xs">
              {addErrors.length > 0 && (
                <div className="rounded-[4px] border border-[var(--axiom-danger)]/45 bg-[var(--axiom-danger-dim)] px-3 py-2 text-[11px] text-white">
                  {addErrors.map((err) => (
                    <div key={err}>{err}</div>
                  ))}
                </div>
              )}

              <div>
                <label className="mb-1 block font-mono-tabular text-[10px] uppercase text-[var(--axiom-ink-secondary)]">
                  ENS Identity
                </label>
                <div className="flex gap-2">
                  <input
                    type="text"
                    required
                    value={newEnsName}
                    onChange={(e) => setNewEnsName(e.target.value)}
                    placeholder="e.g. oracle.eth"
                    className="flex-1 rounded-[4px] border border-white/15 bg-black/60 px-3 py-2 font-mono-tabular text-xs text-white focus:border-[#AFDDFF] focus:outline-none"
                  />
                  <button
                    type="button"
                    disabled={isResolvingEns || !newEnsName.trim()}
                    onClick={handleResolvePreview}
                    className="rounded-[4px] border border-white/15 bg-black/55 px-3 py-2 font-manrope text-xs font-medium text-white hover:border-[#AFDDFF]/60 disabled:opacity-50"
                  >
                    {isResolvingEns ? "Resolving..." : "Resolve"}
                  </button>
                </div>
                {resolvedPreview && (
                  <div className="mt-1.5 rounded-[4px] border border-white/10 bg-black/45 px-2.5 py-2 text-[11px]">
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-mono-tabular text-[#AFDDFF]">
                        {resolvedPreview.status}
                      </span>
                      {resolvedPreview.address && (
                        <span className="truncate font-mono-tabular text-white/80">
                          {resolvedPreview.address}
                        </span>
                      )}
                    </div>
                    <p className="mt-0.5 text-[var(--axiom-ink-secondary)]">
                      {resolvedPreview.note}
                    </p>
                  </div>
                )}
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="mb-1 block font-mono-tabular text-[10px] uppercase text-[var(--axiom-ink-secondary)]">
                    Service Category
                  </label>
                  <select
                    value={newCategory}
                    onChange={(e) =>
                      setNewCategory(e.target.value as ServiceCategory)
                    }
                    className="w-full rounded-[4px] border border-white/15 bg-black/60 px-2.5 py-2 text-xs text-white focus:border-[#AFDDFF] focus:outline-none"
                  >
                    {SERVICE_CATEGORIES.map((cat) => (
                      <option key={cat} value={cat}>
                        {cat}
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label className="mb-1 block font-mono-tabular text-[10px] uppercase text-[var(--axiom-ink-secondary)]">
                    Max Price (USDC)
                  </label>
                  <input
                    type="text"
                    required
                    value={newMaxPrice}
                    onChange={(e) => setNewMaxPrice(e.target.value)}
                    placeholder="0.15"
                    className="w-full rounded-[4px] border border-white/15 bg-black/60 px-3 py-2 font-mono-tabular text-xs text-white focus:border-[#AFDDFF] focus:outline-none"
                  />
                </div>
              </div>

              <div>
                <label className="mb-1 block font-mono-tabular text-[10px] uppercase text-[var(--axiom-ink-secondary)]">
                  Evidence Endpoint URL
                </label>
                <input
                  type="url"
                  required
                  value={newEndpoint}
                  onChange={(e) => setNewEndpoint(e.target.value)}
                  placeholder="https://provider.example/v1/quote"
                  className="w-full rounded-[4px] border border-white/15 bg-black/60 px-3 py-2 text-xs text-white focus:border-[#AFDDFF] focus:outline-none"
                />
              </div>

              <div>
                <label className="mb-1 block font-mono-tabular text-[10px] uppercase text-[var(--axiom-ink-secondary)]">
                  Authorization Scope
                </label>
                <input
                  type="text"
                  required
                  value={newScope}
                  onChange={(e) => setNewScope(e.target.value)}
                  className="w-full rounded-[4px] border border-white/15 bg-black/60 px-3 py-2 text-xs text-white focus:border-[#AFDDFF] focus:outline-none"
                />
              </div>

              <div className="flex items-center justify-between gap-2 rounded-[4px] border border-white/10 bg-black/45 px-3 py-2 text-[11px] text-[var(--axiom-ink-secondary)]">
                <span className="inline-flex items-center gap-1.5">
                  <ShieldCheck className="h-3.5 w-3.5 text-[#AFDDFF]" />
                  Added as Pending Authorization
                </span>
                <AlertTriangle className="h-3.5 w-3.5 text-[var(--axiom-warn)]" />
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
                  disabled={isResolvingEns}
                  className="rounded-[4px] bg-[#AFDDFF] px-4 py-1.5 font-manrope text-xs font-medium text-black hover:bg-[#c8e8ff] disabled:opacity-50"
                >
                  Save Provider
                </button>
              </div>
            </form>
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>
    </PageContainer>
  );
}
