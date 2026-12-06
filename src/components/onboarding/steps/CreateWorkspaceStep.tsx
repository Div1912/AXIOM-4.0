"use client";

import { ArrowLeft, ArrowRight, Building2, CheckCircle2, Loader2, ShieldCheck } from "lucide-react";
import { HederaLogo } from "@/components/icons/BrandMarks";
import { ConnectionStatus } from "@/components/onboarding/ConnectionStatus";
import { formatShortAddress, HEDERA_NETWORKS } from "@/lib/networks";
import type {
  ConnectedWallet,
  FinancialPolicy,
  HederaEnvironment,
  OnboardingMode,
} from "@/types/onboarding";

interface CreateWorkspaceStepProps {
  mode: OnboardingMode;
  workspaceName: string;
  onNameChange: (name: string) => void;
  hederaEnvironment: HederaEnvironment;
  settlementAccountId: string;
  externalFundingAddress: string | null;
  wallets: ConnectedWallet;
  policy: FinancialPolicy;
  validationErrors: string[];
  submitError: string | null;
  isSubmitting: boolean;
  onBack: () => void;
  onLaunch: () => void;
}

export function CreateWorkspaceStep({
  mode,
  workspaceName,
  onNameChange,
  hederaEnvironment,
  settlementAccountId,
  externalFundingAddress,
  wallets,
  policy,
  validationErrors,
  submitError,
  isSubmitting,
  onBack,
  onLaunch,
}: CreateWorkspaceStepProps) {
  const hederaNet = HEDERA_NETWORKS[hederaEnvironment];
  const canLaunch = validationErrors.length === 0 && !isSubmitting;

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <span className="font-manrope text-xs text-[#AFDDFF]">
            [ 02 // CREATE_WORKSPACE ]
          </span>
          <h1 className="mt-1.5 font-graphik text-2xl leading-tight tracking-tight text-white sm:text-3xl">
            Create your workspace.
          </h1>
        </div>

        <ConnectionStatus
          status={wallets.hedera.status}
          demo={mode === "demo"}
          label={wallets.hedera.connected ? "CONNECTED" : "READY"}
        />
      </div>

      <div className="rounded-[4px] border border-white/12 bg-black/50 p-4 sm:p-5">
        <label
          htmlFor="onboarding-workspace-name"
          className="flex items-center gap-2 font-mono-tabular text-[11px] uppercase tracking-wider text-[#AFDDFF]"
        >
          <Building2 className="h-3.5 w-3.5" />
          Workspace Name
        </label>
        <input
          id="onboarding-workspace-name"
          type="text"
          value={workspaceName}
          onChange={(e) => onNameChange(e.target.value)}
          placeholder="e.g. AXIOM Primary Treasury"
          className="mt-2.5 w-full rounded-[4px] border border-white/15 bg-black/65 px-3.5 py-2.5 font-manrope text-sm text-white placeholder:text-white/35 focus:border-[#AFDDFF] focus:outline-none"
        />
        {validationErrors.length > 0 && (
          <p role="alert" className="mt-2 text-xs text-[var(--axiom-warn)]">
            {validationErrors[0]}
          </p>
        )}
      </div>

      {/* Compact Configuration Summary */}
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <div className="rounded-[4px] border border-white/12 bg-black/45 p-4">
          <div className="flex items-center justify-between border-b border-white/10 pb-2">
            <HederaLogo className="h-4 w-auto text-white" />
            <span className="font-mono-tabular text-[11px] text-[#AFDDFF]">
              {hederaNet.name}
            </span>
          </div>
          <div className="mt-2.5 font-mono-tabular text-sm font-bold text-[var(--axiom-accent)]">
            {settlementAccountId}
          </div>
          <div className="mt-1 font-mono-tabular text-[11px] text-[var(--axiom-ink-secondary)]">
            {mode === "demo"
              ? "Simulated Account"
              : (wallets.hedera.walletName ?? "Hedera Wallet")}
            {externalFundingAddress
              ? ` · EVM ${formatShortAddress(externalFundingAddress, 6, 4)}`
              : ""}
          </div>
        </div>

        <div className="rounded-[4px] border border-white/12 bg-black/45 p-4">
          <div className="flex items-center justify-between border-b border-white/10 pb-2">
            <span className="font-manrope text-xs font-medium text-[#AFDDFF]">
              Default Safeguards
            </span>
            <span className="font-mono-tabular text-[11px] text-[var(--axiom-accent)]">
              HUMAN SIGN-OFF
            </span>
          </div>
          <div className="mt-2.5 font-mono-tabular text-xs text-white">
            {policy.maxPerOperationUsdc} / {policy.maxDailySpendUsdc} USDC limits · Zero auto-spend
          </div>
          <div className="mt-1 text-[11px] text-[var(--axiom-ink-secondary)]">
            Networks, providers, and policy bounds editable anytime in Settings.
          </div>
        </div>
      </div>

      <div className="flex items-center gap-2.5 rounded-[4px] border border-[var(--axiom-accent-border)] bg-[var(--axiom-accent-dim)] px-4 py-3 text-xs text-white">
        <ShieldCheck className="h-4 w-4 shrink-0 text-[var(--axiom-accent)]" />
        <span>
          {mode === "demo"
            ? "Creates a local demo workspace · Zero private keys or on-chain transactions."
            : "Saves to your verified account · Zero automatic spending authority."}
        </span>
      </div>

      {submitError && (
        <p role="alert" className="text-xs text-[var(--axiom-warn)]">
          {submitError}
        </p>
      )}

      <div className="flex flex-wrap items-center justify-between gap-3 border-t border-white/10 pt-5">
        <button
          type="button"
          disabled={isSubmitting}
          onClick={onBack}
          className="inline-flex min-h-[42px] items-center gap-1.5 rounded-[3px] border border-white/15 bg-black/50 px-5 font-manrope text-sm font-medium text-white hover:border-white/35 disabled:opacity-50"
        >
          <ArrowLeft className="h-4 w-4" />
          Back
        </button>

        <button
          type="button"
          disabled={!canLaunch}
          onClick={onLaunch}
          className="inline-flex min-h-[46px] items-center gap-2 rounded-[3px] bg-[#AFDDFF] px-6 font-manrope text-sm font-medium text-black transition-colors hover:bg-[#c8e8ff] disabled:cursor-not-allowed disabled:opacity-40"
        >
          {isSubmitting ? (
            <Loader2 className="h-4 w-4 animate-spin" />
          ) : (
            <CheckCircle2 className="h-4 w-4" />
          )}
          <span>{isSubmitting ? "Launching..." : "Launch AXIOM"}</span>
          {!isSubmitting && <ArrowRight className="h-4 w-4" />}
        </button>
      </div>
    </div>
  );
}
