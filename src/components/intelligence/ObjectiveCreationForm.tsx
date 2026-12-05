"use client";

import { useMemo, useState, useSyncExternalStore } from "react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import {
  AlertTriangle,
  ArrowLeft,
  ArrowRight,
  Check,
  ChevronDown,
  ChevronUp,
  Lock,
  Plus,
  ShieldCheck,
  Sparkles,
  Trash2,
} from "lucide-react";
import { PageContainer } from "@/components/app-shell/PageScaffold";
import {
  CompactErrorBanner,
  CompactLoadingSkeleton,
} from "@/components/ui/StatePanels";
import { SECTION_TABS } from "@/lib/app-navigation";
import { HEDERA_NETWORKS } from "@/lib/networks";
import {
  assetDecimals,
  computeDeadlineIsoFromPreset,
  decimalToBaseUnits,
  deleteStoredObjective,
  extractObjectiveFromPrompt,
  generateObjectiveId,
  getAllObjectivesSnapshot,
  getObjectivesForWorkspace,
  saveStoredObjective,
  subscribeObjectivesStore,
  validateObjectiveSubmission,
  type AllowedFundingAsset,
  type DeadlinePreset,
  type FundingSourceOption,
  type ObjectiveConstraints,
  type StoredFinancialObjective,
} from "@/lib/objectives";
import {
  computeLiquidityShortfallMicro,
  formatIntegerTokenUnits,
  formatMicroUsd,
  formatObjectiveAmount,
  formatObjectiveDeadline,
  OBJECTIVE_STATUS_LABELS,
  parseBaseUnits,
} from "@/lib/treasury-overview";
import type { StoredTreasuryObligation } from "@/lib/treasury-management";
import { useServerTreasury } from "@/lib/use-server-treasury";
import {
  createWorkspaceObjective,
  updateWorkspaceObjective,
} from "@/lib/workspace-api";
import {
  getActiveWorkspaceSnapshot,
  subscribeWorkspaceStore,
} from "@/lib/workspace-storage";
import type {
  AllowedExecutionNetwork,
  SettlementAsset,
  TreasuryWorkspace,
} from "@/types/onboarding";

const EMPTY_OBJECTIVES: StoredFinancialObjective[] = [];
const ZERO = BigInt(0);
const PRESETS: { key: DeadlinePreset; label: string }[] = [
  { key: "5m", label: "5 min" },
  { key: "10m", label: "10 min" },
  { key: "30m", label: "30 min" },
  { key: "1h", label: "1 hour" },
  { key: "24h", label: "24 hours" },
  { key: "custom", label: "Custom" },
];

export function ObjectivesDirectoryView() {
  const workspace = useSyncExternalStore<TreasuryWorkspace | null | undefined>(
    subscribeWorkspaceStore,
    getActiveWorkspaceSnapshot,
    () => undefined
  );
  const allObjectives = useSyncExternalStore<StoredFinancialObjective[]>(
    subscribeObjectivesStore,
    getAllObjectivesSnapshot,
    () => EMPTY_OBJECTIVES
  );
  const server = useServerTreasury(workspace);
  const [actionError, setActionError] = useState<string | null>(null);
  const [cancellingId, setCancellingId] = useState<string | null>(null);

  const effectiveWorkspace = server.isGenuine ? (server.workspace ?? workspace) : workspace;
  if (!effectiveWorkspace) return null;

  const sourceObjectives = server.isGenuine ? server.objectives : allObjectives;
  const list = getObjectivesForWorkspace(effectiveWorkspace, sourceObjectives, true);
  const hederaNet = HEDERA_NETWORKS[effectiveWorkspace.environment];

  const handleRemoveObjective = async (item: StoredFinancialObjective) => {
    setActionError(null);
    if (server.isGenuine) {
      if (!server.serverId) {
        setActionError(server.error ?? "Workspace session not authenticated.");
        return;
      }
      setCancellingId(item.id);
      try {
        const res = await updateWorkspaceObjective(server.serverId, item.id, {
          status: "cancelled",
        });
        if ("error" in res) {
          setActionError(res.error.message);
          return;
        }
        await server.reload();
      } finally {
        setCancellingId(null);
      }
      return;
    }
    deleteStoredObjective(item.id);
  };

  return (
    <PageContainer layout="intelligence">
      <div className="space-y-5">
        <div className="border-b border-white/10 pb-5">
          <div className="flex flex-col justify-between gap-4 sm:flex-row sm:items-end">
            <div>
              <div className="font-mono-tabular text-[11px] text-[#AFDDFF]">
                [ INTELLIGENCE // OBJECTIVES ]
              </div>
              <h1 className="mt-1.5 font-graphik text-2xl tracking-tight text-white sm:text-[28px]">
                Financial Objectives
              </h1>
              <p className="mt-1 text-xs text-[var(--axiom-ink-secondary)]">
                Configured settlement goals and drafts for {effectiveWorkspace.name} (
                {effectiveWorkspace.mode === "demo" ? "Simulation" : hederaNet.name}).
              </p>
            </div>
            <Link
              href="/app/intelligence/objectives/new"
              className="inline-flex min-h-[38px] shrink-0 items-center gap-1.5 rounded-[4px] bg-[#AFDDFF] px-3.5 font-manrope text-xs font-medium text-black hover:bg-[#c8e8ff]"
            >
              <Plus className="h-3.5 w-3.5" />
              New Objective
            </Link>
          </div>

          <nav
            aria-label="Intelligence sections"
            className="mt-4 -mb-[21px] flex items-center gap-1 overflow-x-auto pb-px"
          >
            {SECTION_TABS.intelligence.map((tab) => {
              const active = tab.href === "/app/intelligence/objectives";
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

        {server.isGenuine && server.status === "loading" && (
          <CompactLoadingSkeleton rows={3} label="Loading persisted objectives..." />
        )}

        {server.isGenuine &&
          (server.status === "unauthorized" || server.status === "error") && (
            <CompactErrorBanner
              title={
                server.status === "unauthorized"
                  ? "Workspace authentication required"
                  : "Unable to load objectives"
              }
              message={server.error ?? "Server authentication check failed."}
              onRetry={() => void server.reload()}
              actionLabel={server.status === "unauthorized" ? "Sign in / Import" : undefined}
              actionHref={server.status === "unauthorized" ? "/onboarding" : undefined}
            />
          )}

        {actionError && (
          <CompactErrorBanner
            title="Unable to cancel objective"
            message={actionError}
          />
        )}

        {list.length === 0 ? (
          <div className="flex flex-col items-start justify-between gap-4 rounded-[6px] border border-dashed border-white/15 bg-[#0B0E11]/72 p-6 backdrop-blur-md sm:flex-row sm:items-center">
            <div>
              <div className="font-display text-base font-semibold text-white">
                No financial objectives configured
              </div>
              <p className="mt-1 text-xs text-[var(--axiom-ink-secondary)]">
                Define a target Hedera settlement balance, deadline, and budget constraints.
              </p>
            </div>
            <Link
              href="/app/intelligence/objectives/new"
              className="inline-flex items-center gap-1.5 rounded-[4px] bg-[#AFDDFF] px-4 py-2 font-manrope text-xs font-medium text-black hover:bg-[#c8e8ff]"
            >
              <Plus className="h-3.5 w-3.5" />
              New Objective
            </Link>
          </div>
        ) : (
          <div className="divide-y divide-white/10 rounded-[6px] border border-white/12 bg-[#0B0E11]/78 backdrop-blur-md">
            {list.map((item) => {
              const baseUnits = BigInt(item.targetAmountBaseUnits);
              return (
                <div
                  key={item.id}
                  className="flex flex-wrap items-center justify-between gap-3 p-4"
                >
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-display text-sm font-semibold text-white">
                        {item.name}
                      </span>
                      <span className="rounded-[3px] border border-[#AFDDFF]/35 bg-[#AFDDFF]/10 px-2 py-0.5 font-mono-tabular text-[10px] text-[#AFDDFF]">
                        {OBJECTIVE_STATUS_LABELS[item.status]}
                      </span>
                    </div>
                    <div className="mt-1 font-mono-tabular text-xs text-[var(--axiom-ink-secondary)]">
                      Target:{" "}
                      {formatObjectiveAmount({
                        amountMicro: baseUnits,
                        asset: item.asset,
                      })}{" "}
                      · {item.settlementAccountId} · Due{" "}
                      {formatObjectiveDeadline(item.deadlineIso)}
                    </div>
                  </div>
                  <div className="flex items-center gap-2">
                    <Link
                      href={
                        item.status === "draft"
                          ? `/app/intelligence/objectives/new?draft=${encodeURIComponent(item.id)}`
                          : `/app/intelligence?objective=${encodeURIComponent(item.id)}`
                      }
                      className="inline-flex items-center gap-1 rounded-[4px] border border-white/15 bg-black/50 px-3 py-1.5 font-manrope text-xs text-white hover:border-[#AFDDFF]/60 hover:text-[#AFDDFF]"
                    >
                      {item.status === "draft" ? "Resume Draft" : "Inspect"}
                      <ArrowRight className="h-3 w-3" />
                    </Link>
                    <button
                      type="button"
                      disabled={cancellingId === item.id}
                      onClick={() => void handleRemoveObjective(item)}
                      aria-label={server.isGenuine ? `Cancel ${item.name}` : `Remove ${item.name}`}
                      className="inline-flex h-8 w-8 items-center justify-center rounded-[4px] border border-white/12 bg-black/50 text-white/55 hover:border-[var(--axiom-danger)]/50 hover:text-[var(--axiom-danger)] disabled:opacity-45"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </PageContainer>
  );
}

interface ObligationPrefill {
  name: string;
  amount: string;
  asset: SettlementAsset;
  deadlineLocal: string;
}

function isoToLocalInput(iso: string): string {
  const dt = new Date(iso);
  if (Number.isNaN(dt.getTime())) return "";
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${dt.getFullYear()}-${pad(dt.getMonth() + 1)}-${pad(dt.getDate())}T${pad(
    dt.getHours()
  )}:${pad(dt.getMinutes())}`;
}

function ObjectiveFormBody({
  workspace,
  allObjectives,
  server,
}: {
  workspace: TreasuryWorkspace;
  allObjectives: StoredFinancialObjective[];
  server: ReturnType<typeof useServerTreasury>;
}) {
  const searchParams = useSearchParams();
  const draftId = searchParams.get("draft");
  const prefillName = searchParams.get("name");
  const prefillAmount = searchParams.get("amount");
  const prefillAsset = searchParams.get("asset");
  const prefillDeadline = searchParams.get("deadline");

  const effectiveWorkspace = server.isGenuine ? (server.workspace ?? workspace) : workspace;
  const sourceObjectives = server.isGenuine ? server.objectives : allObjectives;
  const activeObligations = useMemo(
    () =>
      server.isGenuine
        ? server.obligations.filter((o) => o.status === "active")
        : [],
    [server.isGenuine, server.obligations]
  );

  const existingDraft =
    draftId
      ? sourceObjectives.find(
          (o) => o.id === draftId && o.workspaceId === effectiveWorkspace.id
        ) ?? null
      : null;

  const initialPrefill: ObligationPrefill | null =
    !existingDraft && (prefillName || prefillAmount)
      ? {
          name: prefillName ?? "",
          amount: prefillAmount ?? "100",
          asset: prefillAsset === "HBAR" ? "HBAR" : workspace.defaultSettlementAsset,
          deadlineLocal: prefillDeadline ? isoToLocalInput(prefillDeadline) : "",
        }
      : null;

  return (
    <ObjectiveCreationInner
      key={`${effectiveWorkspace.id}:${existingDraft?.id ?? initialPrefill?.name ?? "new"}`}
      workspace={effectiveWorkspace}
      existingDraft={existingDraft}
      initialPrefill={initialPrefill}
      server={server}
      activeObligations={activeObligations}
    />
  );
}

function ObjectiveCreationInner({
  workspace,
  existingDraft,
  initialPrefill,
  server,
  activeObligations,
}: {
  workspace: TreasuryWorkspace;
  existingDraft: StoredFinancialObjective | null;
  initialPrefill: ObligationPrefill | null;
  server: ReturnType<typeof useServerTreasury>;
  activeObligations: StoredTreasuryObligation[];
}) {
  const effectiveWorkspace = workspace;
  const router = useRouter();
  const hederaNet = HEDERA_NETWORKS[workspace.environment];
  const hasUnichain = Boolean(workspace.externalFundingAccountAddress);
  const workspaceAllowsCrossChain =
    hasUnichain &&
    workspace.policy.allowCrossChainFunding &&
    workspace.policy.allowedExecutionNetworks.includes("unichain");

  const [promptText, setPromptText] = useState(
    existingDraft?.description ?? ""
  );
  const [extractionNote, setExtractionNote] = useState<string | null>(null);
  const [extractionConfirmed, setExtractionConfirmed] = useState(true);

  const [name, setName] = useState(
    existingDraft?.name ?? initialPrefill?.name ?? ""
  );
  const [targetAmount, setTargetAmount] = useState(
    existingDraft?.targetAmountFormatted ?? initialPrefill?.amount ?? "100"
  );
  const [asset, setAsset] = useState<SettlementAsset>(
    existingDraft?.asset ?? initialPrefill?.asset ?? workspace.defaultSettlementAsset
  );
  const [deadlinePreset, setDeadlinePreset] = useState<DeadlinePreset>(
    existingDraft?.deadlinePreset ??
      (initialPrefill?.deadlineLocal ? "custom" : "10m")
  );
  const [customDeadline, setCustomDeadline] = useState(
    existingDraft?.deadlinePreset === "custom"
      ? existingDraft.deadlineIso
      : initialPrefill?.deadlineLocal ?? ""
  );
  const [referenceNowMs, setReferenceNowMs] = useState(() => Date.now());

  const policyExecCap = Math.min(
    workspace.policy.maxPerOperationUsdc,
    workspace.policy.maxExecutionCostUsdc ?? workspace.policy.maxPerOperationUsdc
  );
  const policyCapEx = Math.min(
    workspace.policy.maxDailySpendUsdc,
    workspace.policy.maxCapitalExpenditureUsdc ??
      workspace.policy.maxDailySpendUsdc
  );
  const policySlippageCap = workspace.policy.maxSlippageBps ?? 100;
  const policyMinReserve = workspace.policy.minTreasuryReserveUsdc ?? 0;

  const [maxExecutionCost, setMaxExecutionCost] = useState(
    String(
      existingDraft?.constraints.maxExecutionCostUsdc ??
        Math.min(5, policyExecCap)
    )
  );
  const [maxIntelBudget, setMaxIntelBudget] = useState(
    String(
      existingDraft?.constraints.maxIntelligenceBudgetUsdc ??
        workspace.policy.maxIntelligenceBudgetUsdc
    )
  );
  const [maxCapEx, setMaxCapEx] = useState(
    String(
      existingDraft?.constraints.maxCapitalExpenditureUsdc ?? policyCapEx
    )
  );
  const [allowCrossChain, setAllowCrossChain] = useState(
    existingDraft
      ? existingDraft.constraints.allowCrossChainFunding && workspaceAllowsCrossChain
      : workspaceAllowsCrossChain
  );
  const [requireApproval, setRequireApproval] = useState(
    workspace.policy.requireHumanApproval ||
      (existingDraft?.constraints.requireHumanApproval ?? true)
  );

  // Advanced settings
  const [showAdvanced, setShowAdvanced] = useState(false);
  const [maxSlippageBps, setMaxSlippageBps] = useState(
    String(
      existingDraft?.constraints.maxSlippageBps ?? Math.min(50, policySlippageCap)
    )
  );
  const [minReserveUsdc, setMinReserveUsdc] = useState(
    String(
      existingDraft?.constraints.minTreasuryReserveUsdc ?? policyMinReserve
    )
  );
  const [fundingSources, setFundingSources] = useState<FundingSourceOption[]>(
    existingDraft?.constraints.allowedFundingSources ??
      (workspaceAllowsCrossChain ? ["hedera_local", "mixed"] : ["hedera_local"])
  );
  const [fundingAssets, setFundingAssets] = useState<AllowedFundingAsset[]>(
    existingDraft?.constraints.allowedFundingAssets ??
      (workspaceAllowsCrossChain ? ["USDC", "HBAR", "ETH"] : ["USDC", "HBAR"])
  );
  const [executionRestrictions, setExecutionRestrictions] = useState(
    existingDraft?.constraints.executionRestrictions ?? ""
  );

  const [errors, setErrors] = useState<string[]>([]);
  const [draftSavedNotice, setDraftSavedNotice] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [amountInterpretation, setAmountInterpretation] = useState<
    "target_total_balance" | "additional_amount"
  >("target_total_balance");
  const [associatedObligationIds, setAssociatedObligationIds] = useState<
    string[]
  >([]);

  const hederaInspection = server.isGenuine ? server.hederaInspection : null;

  const previewDeadlineIso = useMemo(
    () => computeDeadlineIsoFromPreset(deadlinePreset, customDeadline, referenceNowMs),
    [customDeadline, deadlinePreset, referenceNowMs]
  );

  const targetBaseUnits = useMemo(
    () => decimalToBaseUnits(targetAmount, assetDecimals(asset)),
    [asset, targetAmount]
  );

  // Eligible finalized Hedera balance matching selected settlement asset
  const eligibleHederaBaseUnits = useMemo<bigint | null>(() => {
    if (effectiveWorkspace.mode === "demo") {
      return asset === "HBAR" ? BigInt(142_050_000_000) : BigInt(20_000_000);
    }
    if (hederaInspection?.status !== "ready") return null;
    return asset === "HBAR"
      ? parseBaseUnits(hederaInspection.hbarTinybars)
      : parseBaseUnits(hederaInspection.usdcBaseUnits);
  }, [asset, effectiveWorkspace.mode, hederaInspection]);

  const effectiveTargetBaseUnits = useMemo<bigint | null>(() => {
    if (targetBaseUnits === null) return null;
    if (amountInterpretation === "additional_amount") {
      return eligibleHederaBaseUnits !== null
        ? eligibleHederaBaseUnits + targetBaseUnits
        : targetBaseUnits;
    }
    return targetBaseUnits;
  }, [amountInterpretation, eligibleHederaBaseUnits, targetBaseUnits]);

  const fundingGapBaseUnits = useMemo(
    () =>
      computeLiquidityShortfallMicro({
        availableMicro: eligibleHederaBaseUnits,
        reservedMicro: ZERO,
        obligationsMicro: effectiveTargetBaseUnits,
      }),
    [effectiveTargetBaseUnits, eligibleHederaBaseUnits]
  );

  function handleExtract() {
    const res = extractObjectiveFromPrompt(promptText);
    if (!res) {
      setExtractionNote("Could not parse amount or deadline. Configure fields manually below.");
      return;
    }
    if (res.name) setName(res.name);
    if (res.targetAmount) setTargetAmount(res.targetAmount);
    if (res.asset) setAsset(res.asset);
    if (res.deadlinePreset) {
      setDeadlinePreset(res.deadlinePreset);
      setReferenceNowMs(Date.now());
    }
    setExtractionConfirmed(false);
    setExtractionNote(
      `Extracted (${res.matchedFields.join(", ")}) via deterministic parser.`
    );
  }

  function buildConstraints(): ObjectiveConstraints {
    const allowedNetworks: AllowedExecutionNetwork[] = allowCrossChain
      ? ["hedera", "unichain"]
      : ["hedera"];
    return {
      maxExecutionCostUsdc: Number(maxExecutionCost),
      maxIntelligenceBudgetUsdc: Number(maxIntelBudget),
      maxCapitalExpenditureUsdc: Number(maxCapEx),
      maxSlippageBps: Math.max(0, Number(maxSlippageBps) || 50),
      minTreasuryReserveUsdc: Math.max(0, Number(minReserveUsdc) || 0),
      allowCrossChainFunding: allowCrossChain && workspaceAllowsCrossChain,
      requireHumanApproval: effectiveWorkspace.policy.requireHumanApproval
        ? true
        : requireApproval,
      allowedFundingSources:
        fundingSources.length > 0 ? fundingSources : ["hedera_local"],
      allowedFundingNetworks: allowedNetworks,
      allowedFundingAssets:
        fundingAssets.length > 0 ? fundingAssets : ["USDC"],
      executionRestrictions: executionRestrictions.trim(),
    };
  }

  async function handleSave(isDraft: boolean) {
    if (isSubmitting) return;
    if (!isDraft && !extractionConfirmed) {
      setErrors(["Please confirm extracted parameters before creating the objective."]);
      return;
    }

    const nowMs = Date.now();
    const constraints = buildConstraints();
    const deadlineIso = computeDeadlineIsoFromPreset(
      deadlinePreset,
      customDeadline,
      nowMs
    );
    const resolvedName =
      name.trim() ||
      (isDraft ? `Draft ${targetAmount || "0"} ${asset}` : "");

    const validationErrors = validateObjectiveSubmission({
      workspace: effectiveWorkspace,
      name: resolvedName,
      targetAmount,
      asset,
      deadlineIso,
      constraints,
      isDraft,
      nowMs,
    });

    if (validationErrors.length > 0 || !deadlineIso) {
      setErrors(validationErrors);
      return;
    }

    const baseUnits = decimalToBaseUnits(targetAmount, assetDecimals(asset));
    if (!baseUnits) return;

    setIsSubmitting(true);
    setErrors([]);
    setDraftSavedNotice(null);

    if (server.isGenuine) {
      if (!server.serverId) {
        setIsSubmitting(false);
        setErrors([server.error ?? "Workspace session not authenticated."]);
        return;
      }
      try {
        const res = existingDraft
          ? await updateWorkspaceObjective(server.serverId, existingDraft.id, {
              name: resolvedName,
              description: promptText.trim(),
              destinationAccountId: effectiveWorkspace.settlementAccountId,
              asset,
              targetAmount: baseUnits.toString(),
              amountInterpretation,
              deadlinePreset,
              deadline: deadlineIso,
              constraints,
              status: isDraft ? "draft" : "created",
            })
          : await createWorkspaceObjective(server.serverId, {
              prompt: promptText.trim() || undefined,
              name: resolvedName,
              description: promptText.trim(),
              destinationAccountId: effectiveWorkspace.settlementAccountId,
              asset,
              targetAmount: baseUnits.toString(),
              amountInterpretation,
              associatedObligationIds:
                associatedObligationIds.length > 0
                  ? associatedObligationIds
                  : undefined,
              deadlinePreset,
              deadline: deadlineIso,
              constraints,
              status: isDraft ? "draft" : "created",
            });
        if ("error" in res) {
          setErrors([res.error.message]);
          return;
        }
        if (isDraft) {
          await server.reload();
          setDraftSavedNotice("Draft saved to workspace.");
          return;
        }
        router.push(
          `/app/intelligence?objective=${encodeURIComponent(res.data.id)}`
        );
      } finally {
        setIsSubmitting(false);
      }
      return;
    }

    const nowIso = new Date(nowMs).toISOString();
    const record: StoredFinancialObjective = {
      id: existingDraft?.id ?? generateObjectiveId(),
      workspaceId: effectiveWorkspace.id,
      name: resolvedName,
      description: promptText.trim(),
      objectiveType: "target_settlement_balance",
      settlementNetwork: effectiveWorkspace.environment,
      settlementAccountId: effectiveWorkspace.settlementAccountId,
      asset,
      targetAmountBaseUnits: baseUnits.toString(),
      targetAmountFormatted: targetAmount.trim(),
      deadlinePreset,
      deadlineIso,
      constraints,
      status: isDraft ? "draft" : "created",
      mode: effectiveWorkspace.mode,
      environment: effectiveWorkspace.environment,
      createdAt: existingDraft?.createdAt ?? nowIso,
      updatedAt: nowIso,
    };

    const result = saveStoredObjective(record);
    if (!result.saved) {
      setIsSubmitting(false);
      setErrors([
        result.duplicate
          ? "An identical active objective already exists for this deadline."
          : "Unable to save objective to local storage.",
      ]);
      return;
    }

    if (isDraft) {
      setIsSubmitting(false);
      setDraftSavedNotice("Draft saved locally.");
      return;
    }

    router.push(`/app/intelligence?objective=${encodeURIComponent(record.id)}`);
  }

  function formatAssetValue(units: bigint | null): string {
    if (units === null) {
      return effectiveWorkspace.mode !== "demo" && !hederaInspection
        ? "Querying..."
        : "Unavailable";
    }
    return asset === "HBAR"
      ? `${formatIntegerTokenUnits(units, 8, 2)} HBAR`
      : `${formatMicroUsd(units).slice(1)} USDC`;
  }

  function toggleSource(src: FundingSourceOption) {
    setFundingSources((prev) =>
      prev.includes(src) ? prev.filter((x) => x !== src) : [...prev, src]
    );
  }

  function toggleAsset(a: AllowedFundingAsset) {
    setFundingAssets((prev) =>
      prev.includes(a) ? prev.filter((x) => x !== a) : [...prev, a]
    );
  }

  return (
    <PageContainer layout="intelligence">
      <div className="space-y-5">
        {/* 1. Compact Header */}
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-white/10 pb-4">
          <div className="flex items-center gap-3">
            <Link
              href="/app/intelligence/objectives"
              aria-label="Back to objectives"
              className="inline-flex h-9 w-9 items-center justify-center rounded-[4px] border border-white/15 bg-black/50 text-white/80 hover:border-[#AFDDFF]/60 hover:text-white"
            >
              <ArrowLeft className="h-4 w-4" />
            </Link>
            <div>
              <h1 className="font-graphik text-xl tracking-tight text-white sm:text-2xl">
                New Objective
              </h1>
              <p className="text-xs text-[var(--axiom-ink-secondary)]">
                Define your goal. AXIOM finds the strategy.
              </p>
            </div>
          </div>

          <span
            className={`rounded-[3px] border px-2.5 py-1 font-mono-tabular text-[10px] ${
              workspace.mode === "demo"
                ? "border-[var(--axiom-warn)]/40 bg-[var(--axiom-warn-dim)] text-[var(--axiom-warn)]"
                : "border-white/15 bg-black/50 text-[#AFDDFF]"
            }`}
          >
            {workspace.mode === "demo"
              ? "SIMULATION MODE"
              : `${hederaNet.name.toUpperCase()} · ${workspace.settlementAccountId}`}
          </span>
        </div>

        {/* 2. Compact Two-Column Layout */}
        <div className="grid grid-cols-1 gap-5 lg:grid-cols-12">
          {/* Left Column: Unified Objective Configuration Form */}
          <div className="divide-y divide-white/10 rounded-[6px] border border-white/12 bg-[#0B0E11]/78 backdrop-blur-md lg:col-span-7">
            {/* Natural Language Input */}
            <div className="space-y-2.5 p-4 sm:p-5">
              <div className="flex items-center justify-between gap-2">
                <label
                  htmlFor="nl-objective"
                  className="font-mono-tabular text-[11px] font-medium text-[#AFDDFF]"
                >
                  NATURAL LANGUAGE INPUT (OPTIONAL)
                </label>
                <button
                  type="button"
                  onClick={handleExtract}
                  disabled={!promptText.trim()}
                  className="inline-flex items-center gap-1 rounded-[3px] border border-[#AFDDFF]/45 bg-[#AFDDFF]/10 px-2.5 py-1 font-manrope text-[11px] font-medium text-[#AFDDFF] hover:bg-[#AFDDFF]/20 disabled:opacity-45"
                >
                  <Sparkles className="h-3 w-3" />
                  Extract Details
                </button>
              </div>
              <textarea
                id="nl-objective"
                rows={2}
                value={promptText}
                onChange={(e) => setPromptText(e.target.value)}
                placeholder="I need 100 USDC on Hedera within 10 minutes."
                className="w-full resize-none rounded-[4px] border border-white/12 bg-black/55 px-3 py-2 font-manrope text-xs text-white placeholder:text-white/40 focus:border-[#AFDDFF] focus:outline-none"
              />
              {extractionNote && (
                <div className="flex flex-wrap items-center justify-between gap-2 rounded-[4px] border border-white/12 bg-black/45 px-3 py-1.5 text-[11px]">
                  <span className="text-white/80">{extractionNote}</span>
                  {!extractionConfirmed && (
                    <button
                      type="button"
                      onClick={() => setExtractionConfirmed(true)}
                      className="inline-flex items-center gap-1 rounded-[3px] bg-[#AFDDFF] px-2 py-0.5 font-manrope text-[10px] font-medium text-black"
                    >
                      <Check className="h-3 w-3" />
                      Confirm Fields
                    </button>
                  )}
                </div>
              )}
            </div>

            {/* Financial Goal Configuration */}
            <div className="space-y-3 p-4 sm:p-5">
              <div className="flex items-center justify-between">
                <span className="font-mono-tabular text-[11px] font-medium text-[#AFDDFF]">
                  FINANCIAL GOAL · REACH TARGET SETTLEMENT BALANCE
                </span>
              </div>

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div className="sm:col-span-2">
                  <label
                    htmlFor="obj-name"
                    className="mb-1 block font-manrope text-xs text-white/80"
                  >
                    Objective Name
                  </label>
                  <input
                    id="obj-name"
                    type="text"
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                    placeholder="Reach 100 USDC on Hedera"
                    className="h-9 w-full rounded-[4px] border border-white/12 bg-black/55 px-3 text-xs text-white focus:border-[#AFDDFF] focus:outline-none"
                  />
                </div>

                <div>
                  <label
                    htmlFor="obj-amount"
                    className="mb-1 block font-manrope text-xs text-white/80"
                  >
                    Target Balance
                  </label>
                  <input
                    id="obj-amount"
                    type="text"
                    inputMode="decimal"
                    value={targetAmount}
                    onChange={(e) => setTargetAmount(e.target.value)}
                    className="h-9 w-full rounded-[4px] border border-white/12 bg-black/55 px-3 font-mono-tabular text-xs text-white focus:border-[#AFDDFF] focus:outline-none"
                  />
                </div>

                <div>
                  <label
                    htmlFor="obj-asset"
                    className="mb-1 block font-manrope text-xs text-white/80"
                  >
                    Settlement Asset
                  </label>
                  <select
                    id="obj-asset"
                    value={asset}
                    onChange={(e) => setAsset(e.target.value as SettlementAsset)}
                    className="h-9 w-full rounded-[4px] border border-white/12 bg-black/55 px-2.5 font-mono-tabular text-xs text-white focus:border-[#AFDDFF] focus:outline-none"
                  >
                    <option value="USDC">USDC ({hederaNet.usdcAsset.identifier})</option>
                    <option value="HBAR">HBAR (Native Hedera)</option>
                  </select>
                </div>

                <div className="sm:col-span-2">
                  <div className="mb-1 flex items-center justify-between gap-2">
                    <span className="font-manrope text-xs text-white/80">
                      Amount Interpretation
                    </span>
                    <div className="inline-flex rounded-[4px] border border-white/12 bg-black/55 p-0.5 font-mono-tabular text-[10px]">
                      <button
                        type="button"
                        onClick={() => setAmountInterpretation("target_total_balance")}
                        className={`rounded-[3px] px-2 py-0.5 ${
                          amountInterpretation === "target_total_balance"
                            ? "bg-[#AFDDFF] text-black font-medium"
                            : "text-white/70 hover:text-white"
                        }`}
                      >
                        Target total balance
                      </button>
                      <button
                        type="button"
                        onClick={() => setAmountInterpretation("additional_amount")}
                        className={`rounded-[3px] px-2 py-0.5 ${
                          amountInterpretation === "additional_amount"
                            ? "bg-[#AFDDFF] text-black font-medium"
                            : "text-white/70 hover:text-white"
                        }`}
                      >
                        Additional amount
                      </button>
                    </div>
                  </div>
                </div>

                {activeObligations.length > 0 && (
                  <div className="sm:col-span-2">
                    <div className="mb-1 font-manrope text-xs text-white/80">
                      Associate Active Obligations (Optional)
                    </div>
                    <div className="flex flex-wrap gap-1.5">
                      {activeObligations.map((obl) => {
                        const selected = associatedObligationIds.includes(obl.id);
                        return (
                          <button
                            key={obl.id}
                            type="button"
                            onClick={() =>
                              setAssociatedObligationIds((prev) =>
                                prev.includes(obl.id)
                                  ? prev.filter((id) => id !== obl.id)
                                  : [...prev, obl.id]
                              )
                            }
                            className={`rounded-[3px] border px-2 py-1 font-mono-tabular text-[10px] ${
                              selected
                                ? "border-[#AFDDFF] bg-[#AFDDFF]/15 text-[#AFDDFF]"
                                : "border-white/12 bg-black/45 text-white/70 hover:text-white"
                            }`}
                          >
                            {obl.name} ({obl.amountFormatted} {obl.asset})
                          </button>
                        );
                      })}
                    </div>
                  </div>
                )}

                <div>
                  <div className="mb-1 font-manrope text-xs text-white/80">
                    Settlement Network
                  </div>
                  <div className="flex h-9 items-center rounded-[4px] border border-white/10 bg-black/35 px-3 font-mono-tabular text-xs text-white/85">
                    {hederaNet.name}
                  </div>
                </div>

                <div>
                  <div className="mb-1 font-manrope text-xs text-white/80">
                    Destination Account
                  </div>
                  <div className="flex h-9 items-center truncate rounded-[4px] border border-white/10 bg-black/35 px-3 font-mono-tabular text-xs text-[#AFDDFF]">
                    {workspace.settlementAccountId}
                  </div>
                </div>
              </div>
            </div>

            {/* Financial Deadline */}
            <div className="space-y-3 p-4 sm:p-5">
              <span className="block font-mono-tabular text-[11px] font-medium text-[#AFDDFF]">
                DEADLINE
              </span>
              <div className="grid grid-cols-3 gap-1.5 sm:grid-cols-6">
                {PRESETS.map((p) => (
                  <button
                    key={p.key}
                    type="button"
                    onClick={() => {
                      setDeadlinePreset(p.key);
                      setReferenceNowMs(Date.now());
                    }}
                    aria-pressed={deadlinePreset === p.key}
                    className={`h-8 rounded-[4px] border font-mono-tabular text-[11px] transition-colors ${
                      deadlinePreset === p.key
                        ? "border-[#AFDDFF] bg-[#AFDDFF] font-semibold text-black"
                        : "border-white/12 bg-black/45 text-white/75 hover:border-white/30"
                    }`}
                  >
                    {p.label}
                  </button>
                ))}
              </div>

              {deadlinePreset === "custom" && (
                <input
                  type="datetime-local"
                  value={customDeadline}
                  onChange={(e) => setCustomDeadline(e.target.value)}
                  aria-label="Custom deadline UTC/local"
                  className="h-9 w-full rounded-[4px] border border-white/12 bg-black/55 px-3 font-mono-tabular text-xs text-white focus:border-[#AFDDFF] focus:outline-none"
                />
              )}

              <div className="font-mono-tabular text-[11px] text-[var(--axiom-ink-secondary)]">
                Exact deadline:{" "}
                <span className="text-white">
                  {previewDeadlineIso
                    ? `${new Date(previewDeadlineIso).toLocaleString()} (${previewDeadlineIso.slice(11, 16)} UTC)`
                    : "Select a valid future date"}
                </span>
              </div>
            </div>

            {/* Financial Constraints */}
            <div className="space-y-3 p-4 sm:p-5">
              <span className="block font-mono-tabular text-[11px] font-medium text-[#AFDDFF]">
                FINANCIAL CONSTRAINTS (CAPPED BY WORKSPACE POLICY)
              </span>

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                <div>
                  <label
                    htmlFor="max-exec-cost"
                    className="mb-1 block font-manrope text-[11px] text-white/80"
                  >
                    Max Exec Cost (USDC)
                  </label>
                  <input
                    id="max-exec-cost"
                    type="number"
                    min="0.01"
                    step="0.01"
                    max={workspace.policy.maxPerOperationUsdc}
                    value={maxExecutionCost}
                    onChange={(e) => setMaxExecutionCost(e.target.value)}
                    className="h-9 w-full rounded-[4px] border border-white/12 bg-black/55 px-2.5 font-mono-tabular text-xs text-white focus:border-[#AFDDFF] focus:outline-none"
                  />
                </div>
                <div>
                  <label
                    htmlFor="intel-budget"
                    className="mb-1 block font-manrope text-[11px] text-white/80"
                  >
                    Intel Budget (USDC)
                  </label>
                  <input
                    id="intel-budget"
                    type="number"
                    min="0"
                    step="0.05"
                    max={workspace.policy.maxIntelligenceBudgetUsdc}
                    value={maxIntelBudget}
                    onChange={(e) => setMaxIntelBudget(e.target.value)}
                    className="h-9 w-full rounded-[4px] border border-white/12 bg-black/55 px-2.5 font-mono-tabular text-xs text-white focus:border-[#AFDDFF] focus:outline-none"
                  />
                </div>
                <div>
                  <label
                    htmlFor="max-capex"
                    className="mb-1 block font-manrope text-[11px] text-white/80"
                  >
                    Max Capital Spend (USDC)
                  </label>
                  <input
                    id="max-capex"
                    type="number"
                    min="1"
                    step="1"
                    max={workspace.policy.maxDailySpendUsdc}
                    value={maxCapEx}
                    onChange={(e) => setMaxCapEx(e.target.value)}
                    className="h-9 w-full rounded-[4px] border border-white/12 bg-black/55 px-2.5 font-mono-tabular text-xs text-white focus:border-[#AFDDFF] focus:outline-none"
                  />
                </div>
              </div>

              <div className="flex flex-wrap gap-4 pt-1 text-xs">
                <label className="inline-flex items-center gap-2 text-white/85">
                  <input
                    type="checkbox"
                    checked={allowCrossChain}
                    disabled={!workspaceAllowsCrossChain}
                    onChange={(e) => setAllowCrossChain(e.target.checked)}
                    className="h-3.5 w-3.5 accent-[#AFDDFF] disabled:opacity-45"
                  />
                  <span>
                    Allow cross-chain funding
                    {!workspaceAllowsCrossChain && " (disabled by workspace)"}
                  </span>
                </label>

                <label className="inline-flex items-center gap-2 text-white/85">
                  <input
                    type="checkbox"
                    checked={requireApproval}
                    disabled={workspace.policy.requireHumanApproval}
                    onChange={(e) => setRequireApproval(e.target.checked)}
                    className="h-3.5 w-3.5 accent-[#AFDDFF] disabled:opacity-65"
                  />
                  <span>
                    Require human approval
                    {workspace.policy.requireHumanApproval && " (policy locked)"}
                  </span>
                </label>
              </div>
            </div>

            {/* Expandable Advanced Settings */}
            <div className="p-4 sm:p-5">
              <button
                type="button"
                aria-expanded={showAdvanced}
                onClick={() => setShowAdvanced((s) => !s)}
                className="flex w-full items-center justify-between font-mono-tabular text-[11px] font-medium text-white/80 hover:text-[#AFDDFF]"
              >
                <span>ADVANCED SETTINGS</span>
                {showAdvanced ? (
                  <ChevronUp className="h-4 w-4" />
                ) : (
                  <ChevronDown className="h-4 w-4" />
                )}
              </button>

              {showAdvanced && (
                <div className="mt-4 space-y-3 border-t border-white/10 pt-4 text-xs">
                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                    <div>
                      <label
                        htmlFor="max-slippage"
                        className="mb-1 block text-[11px] text-white/75"
                      >
                        Max Slippage (bps)
                      </label>
                      <input
                        id="max-slippage"
                        type="number"
                        min="1"
                        max="500"
                        value={maxSlippageBps}
                        onChange={(e) => setMaxSlippageBps(e.target.value)}
                        className="h-9 w-full rounded-[4px] border border-white/12 bg-black/55 px-2.5 font-mono-tabular text-xs text-white focus:border-[#AFDDFF] focus:outline-none"
                      />
                    </div>
                    <div>
                      <label
                        htmlFor="min-reserve"
                        className="mb-1 block text-[11px] text-white/75"
                      >
                        Min Treasury Reserve (USDC)
                      </label>
                      <input
                        id="min-reserve"
                        type="number"
                        min="0"
                        step="1"
                        value={minReserveUsdc}
                        onChange={(e) => setMinReserveUsdc(e.target.value)}
                        className="h-9 w-full rounded-[4px] border border-white/12 bg-black/55 px-2.5 font-mono-tabular text-xs text-white focus:border-[#AFDDFF] focus:outline-none"
                      />
                    </div>
                  </div>

                  <div>
                    <div className="mb-1.5 text-[11px] text-white/75">
                      Approved Funding Sources
                    </div>
                    <div className="flex flex-wrap gap-2">
                      {(
                        [
                          ["hedera_local", "Hedera-local"],
                          ["unichain", "Unichain sourcing"],
                          ["mixed", "Mixed funding"],
                        ] as const
                      ).map(([srcKey, srcLabel]) => {
                        const blocked =
                          srcKey !== "hedera_local" && !allowCrossChain;
                        const active = !blocked && fundingSources.includes(srcKey);
                        return (
                          <button
                            key={srcKey}
                            type="button"
                            disabled={blocked}
                            onClick={() => toggleSource(srcKey)}
                            className={`rounded-[3px] border px-2.5 py-1 font-manrope text-[11px] ${
                              active
                                ? "border-[#AFDDFF] bg-[#AFDDFF]/15 text-[#AFDDFF]"
                                : "border-white/12 bg-black/45 text-white/60"
                            } disabled:cursor-not-allowed disabled:opacity-40`}
                          >
                            {srcLabel}
                          </button>
                        );
                      })}
                    </div>
                  </div>

                  <div>
                    <div className="mb-1.5 text-[11px] text-white/75">
                      Allowed Funding Assets
                    </div>
                    <div className="flex flex-wrap gap-2">
                      {(["USDC", "HBAR", "ETH"] as const).map((a) => {
                        const disabled = a === "ETH" && !allowCrossChain;
                        const active = !disabled && fundingAssets.includes(a);
                        return (
                          <button
                            key={a}
                            type="button"
                            disabled={disabled}
                            onClick={() => toggleAsset(a)}
                            className={`rounded-[3px] border px-2.5 py-1 font-mono-tabular text-[11px] ${
                              active
                                ? "border-[#AFDDFF] bg-[#AFDDFF]/15 text-[#AFDDFF]"
                                : "border-white/12 bg-black/45 text-white/60"
                            } disabled:opacity-40`}
                          >
                            {a}
                          </button>
                        );
                      })}
                    </div>
                  </div>

                  <div>
                    <label
                      htmlFor="exec-restrictions"
                      className="mb-1 block text-[11px] text-white/75"
                    >
                      Additional Execution Restrictions (Optional)
                    </label>
                    <input
                      id="exec-restrictions"
                      type="text"
                      value={executionRestrictions}
                      onChange={(e) => setExecutionRestrictions(e.target.value)}
                      placeholder="e.g. Halt if relay estimate exceeds 5m"
                      className="h-9 w-full rounded-[4px] border border-white/12 bg-black/55 px-3 text-xs text-white focus:border-[#AFDDFF] focus:outline-none"
                    />
                  </div>
                </div>
              )}
            </div>
          </div>

          {/* Right Column: Compact Objective Summary & Submission */}
          <div className="lg:col-span-5">
            <div className="sticky top-20 space-y-4 rounded-[6px] border border-white/12 bg-[#0B0E11]/82 p-4 backdrop-blur-md sm:p-5">
              <div className="flex items-center justify-between border-b border-white/10 pb-3">
                <h2 className="font-display text-sm font-semibold text-white">
                  Objective Summary
                </h2>
                <span className="font-mono-tabular text-[10px] text-[#AFDDFF]">
                  NON-CUSTODIAL
                </span>
              </div>

              <dl className="space-y-2.5 text-xs">
                <div className="flex items-center justify-between gap-2">
                  <dt className="text-[var(--axiom-ink-secondary)]">
                    Target Settlement Balance
                  </dt>
                  <dd className="font-mono-tabular font-semibold text-white">
                    {formatAssetValue(effectiveTargetBaseUnits)}
                  </dd>
                </div>
                <div className="flex items-center justify-between gap-2">
                  <dt className="text-[var(--axiom-ink-secondary)]">
                    Eligible Hedera Liquidity
                  </dt>
                  <dd className="font-mono-tabular text-[#AFDDFF]">
                    {formatAssetValue(eligibleHederaBaseUnits)}
                  </dd>
                </div>
                <div className="flex items-center justify-between gap-2 border-t border-white/10 pt-2">
                  <dt className="text-[var(--axiom-ink-secondary)]">
                    Remaining Funding Gap
                  </dt>
                  <dd
                    className={`font-mono-tabular font-bold ${
                      fundingGapBaseUnits === null
                        ? "text-white/65"
                        : fundingGapBaseUnits > ZERO
                          ? "text-[var(--axiom-warn)]"
                          : "text-[var(--axiom-accent)]"
                    }`}
                  >
                    {formatAssetValue(fundingGapBaseUnits)}
                  </dd>
                </div>
                <div className="flex items-center justify-between gap-2 border-t border-white/10 pt-2">
                  <dt className="text-[var(--axiom-ink-secondary)]">
                    Settlement Network
                  </dt>
                  <dd className="font-mono-tabular text-white">
                    {hederaNet.shortName}
                  </dd>
                </div>
                <div className="flex items-center justify-between gap-2">
                  <dt className="text-[var(--axiom-ink-secondary)]">
                    Deadline
                  </dt>
                  <dd className="font-mono-tabular text-white">
                    {previewDeadlineIso
                      ? formatObjectiveDeadline(previewDeadlineIso)
                      : "Invalid"}
                  </dd>
                </div>
                <div className="flex items-center justify-between gap-2">
                  <dt className="text-[var(--axiom-ink-secondary)]">
                    Execution Cost Limit
                  </dt>
                  <dd className="font-mono-tabular text-white">
                    {maxExecutionCost || "0"} USDC
                  </dd>
                </div>
                <div className="flex items-center justify-between gap-2">
                  <dt className="text-[var(--axiom-ink-secondary)]">
                    Intelligence Budget
                  </dt>
                  <dd className="font-mono-tabular text-white">
                    {maxIntelBudget || "0"} USDC
                  </dd>
                </div>
              </dl>

              {errors.length > 0 && (
                <div className="rounded-[4px] border border-[var(--axiom-danger)]/45 bg-[var(--axiom-danger-dim)] p-3 text-xs text-white/90">
                  <div className="mb-1 flex items-center gap-1.5 font-medium text-[var(--axiom-danger)]">
                    <AlertTriangle className="h-3.5 w-3.5" />
                    Validation error
                  </div>
                  <ul className="space-y-0.5 text-[11px]">
                    {errors.map((err) => (
                      <li key={err}>{err}</li>
                    ))}
                  </ul>
                </div>
              )}

              {draftSavedNotice && (
                <div className="flex items-center justify-between rounded-[4px] border border-[var(--axiom-accent-border)] bg-[var(--axiom-accent-dim)] px-3 py-2 text-xs text-[var(--axiom-accent)]">
                  <span>{draftSavedNotice}</span>
                  <Link href="/app/intelligence/objectives" className="underline">
                    View all
                  </Link>
                </div>
              )}

              <div className="flex items-center gap-2 rounded-[4px] border border-white/10 bg-black/45 px-3 py-2 text-[11px] text-[var(--axiom-ink-secondary)]">
                <Lock className="h-3.5 w-3.5 shrink-0 text-[#AFDDFF]" />
                <span>Creating an objective does not authorize transactions.</span>
              </div>

              <div className="flex flex-wrap gap-2.5">
                <button
                  type="button"
                  disabled={isSubmitting}
                  onClick={() => void handleSave(true)}
                  className="inline-flex min-h-[40px] flex-1 items-center justify-center rounded-[4px] border border-white/15 bg-black/55 px-4 font-manrope text-xs font-medium text-white hover:border-[#AFDDFF]/60 hover:text-[#AFDDFF] disabled:opacity-50"
                >
                  Save Draft
                </button>
                <button
                  type="button"
                  disabled={isSubmitting}
                  onClick={() => void handleSave(false)}
                  className="inline-flex min-h-[40px] flex-1 items-center justify-center gap-1.5 rounded-[4px] bg-[#AFDDFF] px-4 font-manrope text-xs font-medium text-black hover:bg-[#c8e8ff] disabled:opacity-50"
                >
                  <ShieldCheck className="h-3.5 w-3.5" />
                  Create Objective
                </button>
              </div>
            </div>
          </div>
        </div>
      </div>
    </PageContainer>
  );
}

export function ObjectiveCreationForm() {
  const workspace = useSyncExternalStore<TreasuryWorkspace | null | undefined>(
    subscribeWorkspaceStore,
    getActiveWorkspaceSnapshot,
    () => undefined
  );
  const allObjectives = useSyncExternalStore<StoredFinancialObjective[]>(
    subscribeObjectivesStore,
    getAllObjectivesSnapshot,
    () => EMPTY_OBJECTIVES
  );
  const server = useServerTreasury(workspace);

  if (workspace === undefined || (server.isGenuine && server.status === "loading")) {
    return (
      <PageContainer layout="intelligence">
        <CompactLoadingSkeleton rows={4} label="Loading objective configuration..." />
      </PageContainer>
    );
  }

  if (!workspace) return null;

  if (server.isGenuine && (server.status === "unauthorized" || server.status === "error")) {
    return (
      <PageContainer layout="intelligence">
        <CompactErrorBanner
          title={
            server.status === "unauthorized"
              ? "Workspace authentication required"
              : "Unable to load workspace policy"
          }
          message={server.error ?? "Server authentication check failed."}
          onRetry={() => void server.reload()}
          actionLabel={server.status === "unauthorized" ? "Sign in / Import" : undefined}
          actionHref={server.status === "unauthorized" ? "/onboarding" : undefined}
        />
      </PageContainer>
    );
  }

  return (
    <ObjectiveFormBody
      workspace={workspace}
      allObjectives={allObjectives}
      server={server}
    />
  );
}
