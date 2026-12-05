"use client";

import {
  ArrowRight,
  Building2,
  CheckCircle2,
  Edit3,
  ShieldCheck,
  Sliders,
} from "lucide-react";
import { HederaLogo, UnichainLogo } from "@/components/icons/BrandMarks";
import { ConnectionStatus } from "@/components/onboarding/ConnectionStatus";
import {
  formatShortAddress,
  HEDERA_NETWORKS,
  UNICHAIN_NETWORKS,
} from "@/lib/networks";
import type {
  ConnectedWallet,
  FinancialPolicy,
  HederaEnvironment,
  OnboardingMode,
  OnboardingStep,
  TreasuryConfigurationDraft,
  UnichainEnvironment,
} from "@/types/onboarding";

interface OnboardingReviewProps {
  workspaceId: string;
  mode: OnboardingMode;
  wallets: ConnectedWallet;
  hederaEnvironment: HederaEnvironment;
  settlementAccountId: string;
  unichainEnvironment: UnichainEnvironment;
  externalFundingAddress: string | null;
  unichainSkipped: boolean;
  workspaceDraft: TreasuryConfigurationDraft;
  policy: FinancialPolicy;
  onEditStep: (step: OnboardingStep) => void;
  onBack: () => void;
  error: string | null;
  onComplete: () => void;
}

export function OnboardingReview({
  workspaceId,
  mode,
  wallets,
  hederaEnvironment,
  settlementAccountId,
  unichainEnvironment,
  externalFundingAddress,
  unichainSkipped,
  workspaceDraft,
  policy,
  onEditStep,
  onBack,
  error,
  onComplete,
}: OnboardingReviewProps) {
  const hederaNet = HEDERA_NETWORKS[hederaEnvironment];
  const unichainNet = UNICHAIN_NETWORKS[unichainEnvironment];

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <span className="font-manrope text-xs text-[#AFDDFF]">
            [ 07 // READY ]
          </span>
          <h1 className="mt-1.5 font-graphik text-2xl leading-tight tracking-tight text-white sm:text-3xl">
            Your intelligence workspace is ready.
          </h1>
        </div>

        <ConnectionStatus
          status={wallets.hedera.status}
          demo={mode === "demo"}
          label={wallets.hedera.connected ? "CONNECTED" : "READY"}
        />
      </div>

      {/* Compact Visual Review Grid */}
      <div className="grid grid-cols-1 gap-3.5 md:grid-cols-2">
        <div className="rounded-[4px] border border-white/12 bg-black/50 p-4">
          <div className="flex items-center justify-between border-b border-white/10 pb-2.5">
            <span className="inline-flex items-center gap-2 font-manrope text-xs font-medium text-[#AFDDFF]">
              <Building2 className="h-3.5 w-3.5" />
              Workspace
            </span>
            <button
              type="button"
              onClick={() => onEditStep(5)}
              className="inline-flex items-center gap-1 font-manrope text-[11px] text-[#AFDDFF] hover:underline"
            >
              <Edit3 className="h-3 w-3" />
              Edit
            </button>
          </div>
          <div className="mt-3 flex items-baseline justify-between gap-2">
            <span className="font-display text-base font-semibold text-white">
              {workspaceDraft.name}
            </span>
            <span className="font-mono-tabular text-xs text-[var(--axiom-ink-secondary)]">
              {workspaceDraft.defaultSettlementAsset} ·{" "}
              {workspaceDraft.displayCurrency}
            </span>
          </div>
          <div className="mt-1 font-mono-tabular text-[11px] text-white/55">
            {workspaceId}
          </div>
        </div>

        <div className="rounded-[4px] border border-white/12 bg-black/50 p-4">
          <div className="flex items-center justify-between border-b border-white/10 pb-2.5">
            <HederaLogo className="h-4 w-auto text-white" />
            <button
              type="button"
              onClick={() => onEditStep(3)}
              className="inline-flex items-center gap-1 font-manrope text-[11px] text-[#AFDDFF] hover:underline"
            >
              <Edit3 className="h-3 w-3" />
              Edit
            </button>
          </div>
          <div className="mt-3 flex items-baseline justify-between gap-2">
            <span className="font-mono-tabular text-base font-bold text-[var(--axiom-accent)]">
              {settlementAccountId}
            </span>
            <span className="font-mono-tabular text-xs text-white/75">
              {hederaNet.name}
            </span>
          </div>
          <div className="mt-1 font-mono-tabular text-[11px] text-white/55">
            {mode === "demo"
              ? "Simulated Wallet"
              : wallets.hedera.walletName ?? "Hedera Wallet"}
          </div>
        </div>

        <div className="rounded-[4px] border border-white/12 bg-black/50 p-4">
          <div className="flex items-center justify-between border-b border-white/10 pb-2.5">
            <UnichainLogo className="h-4 w-auto text-white" />
            <button
              type="button"
              onClick={() => onEditStep(4)}
              className="inline-flex items-center gap-1 font-manrope text-[11px] text-[#AFDDFF] hover:underline"
            >
              <Edit3 className="h-3 w-3" />
              Edit
            </button>
          </div>
          <div className="mt-3 flex items-baseline justify-between gap-2">
            <span className="font-mono-tabular text-sm font-semibold text-white">
              {externalFundingAddress
                ? formatShortAddress(externalFundingAddress, 8, 6)
                : unichainSkipped
                  ? "Skipped (Hedera-only)"
                  : "Not connected"}
            </span>
            <span className="font-mono-tabular text-xs text-white/65">
              {externalFundingAddress ? unichainNet.shortName : "Optional"}
            </span>
          </div>
        </div>

        <div className="rounded-[4px] border border-white/12 bg-black/50 p-4">
          <div className="flex items-center justify-between border-b border-white/10 pb-2.5">
            <span className="inline-flex items-center gap-2 font-manrope text-xs font-medium text-[#AFDDFF]">
              <Sliders className="h-3.5 w-3.5" />
              Boundaries
            </span>
            <button
              type="button"
              onClick={() => onEditStep(6)}
              className="inline-flex items-center gap-1 font-manrope text-[11px] text-[#AFDDFF] hover:underline"
            >
              <Edit3 className="h-3 w-3" />
              Edit
            </button>
          </div>
          <div className="mt-3 flex flex-wrap items-center gap-2 font-mono-tabular text-xs">
            <span className="rounded-[3px] border border-white/12 bg-[#121515]/80 px-2 py-1 text-white">
              {policy.maxPerOperationUsdc} / {policy.maxDailySpendUsdc} USDC
            </span>
            <span className="rounded-[3px] border border-white/12 bg-[#121515]/80 px-2 py-1 text-white">
              EVSI {policy.maxIntelligenceBudgetUsdc.toFixed(2)}
            </span>
            <span className="rounded-[3px] border border-[var(--axiom-accent-border)] bg-[var(--axiom-accent-dim)] px-2 py-1 text-[var(--axiom-accent)]">
              {policy.requireHumanApproval ? "Human Sign-off" : "Relaxed"}
            </span>
          </div>
        </div>
      </div>

      <div className="flex items-center gap-2.5 rounded-[4px] border border-[var(--axiom-accent-border)] bg-[var(--axiom-accent-dim)] px-4 py-3 text-xs text-white">
        <ShieldCheck className="h-4 w-4 shrink-0 text-[var(--axiom-accent)]" />
        <span>
          {mode === "demo"
            ? "Saves local non-sensitive config only · Zero keys or on-chain transactions."
            : "Saves to your verified account · Zero keys or on-chain transactions."}
        </span>
      </div>

      {error && (
        <p role="alert" className="text-xs text-[var(--axiom-warn)]">
          {error}
        </p>
      )}

      <div className="flex flex-wrap items-center justify-between gap-3 border-t border-white/10 pt-5">
        <button
          type="button"
          onClick={onBack}
          className="inline-flex min-h-[42px] items-center rounded-[3px] border border-white/15 bg-black/50 px-5 font-manrope text-sm font-medium text-white hover:border-white/35"
        >
          Back
        </button>
        <button
          type="button"
          onClick={onComplete}
          className="inline-flex min-h-[46px] items-center gap-2 rounded-[3px] bg-[#AFDDFF] px-6 font-manrope text-sm font-medium text-black transition-colors hover:bg-[#c8e8ff]"
        >
          <CheckCircle2 className="h-4 w-4" />
          <span>Enter AXIOM</span>
          <ArrowRight className="h-4 w-4" />
        </button>
      </div>
    </div>
  );
}
