"use client";

import { ArrowRight, CheckCircle2, Edit3, ShieldCheck } from "lucide-react";
import { ConnectionStatus } from "@/components/onboarding/ConnectionStatus";
import { HEDERA_NETWORKS, UNICHAIN_NETWORKS } from "@/lib/networks";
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
  onComplete,
}: OnboardingReviewProps) {
  const hederaNet = HEDERA_NETWORKS[hederaEnvironment];
  const unichainNet = UNICHAIN_NETWORKS[unichainEnvironment];

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <span className="font-manrope text-xs text-[#AFDDFF]">
            [ 07 // REVIEW_&_COMPLETION ]
          </span>
          <h1 className="mt-2 font-graphik text-2xl leading-tight tracking-tight text-white sm:text-3xl">
            Your intelligence workspace is ready.
          </h1>
          <p className="mt-2 max-w-[62ch] text-sm leading-relaxed text-[var(--axiom-ink-secondary)]">
            Review your treasury workspace configuration and initial policy
            boundaries. You can edit any section before entering AXIOM.
          </p>
        </div>

        <ConnectionStatus
          status={wallets.hedera.status}
          demo={mode === "demo"}
          label={wallets.hedera.connected ? "WALLET CONNECTED" : "CONFIGURED"}
        />
      </div>

      {/* Review Sections Grid */}
      <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
        {/* Treasury Identity */}
        <div className="rounded-[4px] border border-white/12 bg-black/50 p-4">
          <div className="flex items-center justify-between border-b border-white/10 pb-2.5">
            <span className="font-manrope text-xs font-medium text-[#AFDDFF]">
              TREASURY WORKSPACE
            </span>
            <button
              type="button"
              onClick={() => onEditStep(5)}
              className="inline-flex items-center gap-1 font-manrope text-[11px] text-[#AFDDFF] hover:underline"
            >
              <Edit3 className="h-3 w-3" />
              EDIT
            </button>
          </div>
          <dl className="mt-3 space-y-2 text-xs">
            <div className="flex justify-between gap-2">
              <dt className="text-[var(--axiom-ink-secondary)]">Name</dt>
              <dd className="font-semibold text-white">
                {workspaceDraft.name}
              </dd>
            </div>
            <div className="flex justify-between gap-2">
              <dt className="text-[var(--axiom-ink-secondary)]">Workspace ID</dt>
              <dd className="font-mono-tabular text-white">{workspaceId}</dd>
            </div>
            <div className="flex justify-between gap-2">
              <dt className="text-[var(--axiom-ink-secondary)]">Environment</dt>
              <dd className="font-mono-tabular text-white">
                {mode === "demo" ? "Demo Simulation (Testnet)" : hederaNet.name}
              </dd>
            </div>
            <div className="flex justify-between gap-2">
              <dt className="text-[var(--axiom-ink-secondary)]">
                Default Asset / Currency
              </dt>
              <dd className="font-mono-tabular text-white">
                {workspaceDraft.defaultSettlementAsset} /{" "}
                {workspaceDraft.displayCurrency}
              </dd>
            </div>
          </dl>
        </div>

        {/* Hedera Settlement */}
        <div className="rounded-[4px] border border-white/12 bg-black/50 p-4">
          <div className="flex items-center justify-between border-b border-white/10 pb-2.5">
            <span className="font-manrope text-xs font-medium text-[#AFDDFF]">
              HEDERA SETTLEMENT ACCOUNT
            </span>
            <button
              type="button"
              onClick={() => onEditStep(3)}
              className="inline-flex items-center gap-1 font-manrope text-[11px] text-[#AFDDFF] hover:underline"
            >
              <Edit3 className="h-3 w-3" />
              EDIT
            </button>
          </div>
          <dl className="mt-3 space-y-2 text-xs">
            <div className="flex justify-between gap-2">
              <dt className="text-[var(--axiom-ink-secondary)]">Account ID</dt>
              <dd className="font-mono-tabular font-semibold text-[var(--axiom-accent)]">
                {settlementAccountId}
              </dd>
            </div>
            <div className="flex justify-between gap-2">
              <dt className="text-[var(--axiom-ink-secondary)]">Network</dt>
              <dd className="font-mono-tabular text-white">
                {hederaNet.name} ({hederaNet.chainId})
              </dd>
            </div>
            <div className="flex justify-between gap-2">
              <dt className="text-[var(--axiom-ink-secondary)]">
                Wallet Status
              </dt>
              <dd className="font-mono-tabular text-white">
                {mode === "demo"
                  ? "Simulated Wallet"
                  : wallets.hedera.connected
                    ? `${wallets.hedera.walletName} (Connected)`
                    : "Disconnected"}
              </dd>
            </div>
          </dl>
        </div>

        {/* Optional Unichain */}
        <div className="rounded-[4px] border border-white/12 bg-black/50 p-4">
          <div className="flex items-center justify-between border-b border-white/10 pb-2.5">
            <span className="font-manrope text-xs font-medium text-[#AFDDFF]">
              OPTIONAL UNICHAIN CAPITAL
            </span>
            <button
              type="button"
              onClick={() => onEditStep(4)}
              className="inline-flex items-center gap-1 font-manrope text-[11px] text-[#AFDDFF] hover:underline"
            >
              <Edit3 className="h-3 w-3" />
              EDIT
            </button>
          </div>
          <dl className="mt-3 space-y-2 text-xs">
            <div className="flex justify-between gap-2">
              <dt className="text-[var(--axiom-ink-secondary)]">Status</dt>
              <dd className="font-mono-tabular text-white">
                {externalFundingAddress
                  ? "Configured"
                  : unichainSkipped
                    ? "Skipped (Hedera-only)"
                    : "Not connected"}
              </dd>
            </div>
            {externalFundingAddress && (
              <>
                <div className="flex justify-between gap-2">
                  <dt className="text-[var(--axiom-ink-secondary)]">Network</dt>
                  <dd className="font-mono-tabular text-white">
                    {unichainNet.name}
                  </dd>
                </div>
                <div className="flex justify-between gap-2">
                  <dt className="text-[var(--axiom-ink-secondary)]">Address</dt>
                  <dd className="font-mono-tabular text-white break-all">
                    {externalFundingAddress}
                  </dd>
                </div>
              </>
            )}
          </dl>
        </div>

        {/* Initial Financial Policies */}
        <div className="rounded-[4px] border border-white/12 bg-black/50 p-4">
          <div className="flex items-center justify-between border-b border-white/10 pb-2.5">
            <span className="font-manrope text-xs font-medium text-[#AFDDFF]">
              INITIAL FINANCIAL POLICIES
            </span>
            <button
              type="button"
              onClick={() => onEditStep(6)}
              className="inline-flex items-center gap-1 font-manrope text-[11px] text-[#AFDDFF] hover:underline"
            >
              <Edit3 className="h-3 w-3" />
              EDIT
            </button>
          </div>
          <dl className="mt-3 space-y-2 text-xs">
            <div className="flex justify-between gap-2">
              <dt className="text-[var(--axiom-ink-secondary)]">
                Per-Operation / Daily Cap
              </dt>
              <dd className="font-mono-tabular text-white">
                {policy.maxPerOperationUsdc} / {policy.maxDailySpendUsdc} USDC
              </dd>
            </div>
            <div className="flex justify-between gap-2">
              <dt className="text-[var(--axiom-ink-secondary)]">
                Intelligence Budget
              </dt>
              <dd className="font-mono-tabular text-white">
                {policy.maxIntelligenceBudgetUsdc.toFixed(2)} USDC
              </dd>
            </div>
            <div className="flex justify-between gap-2">
              <dt className="text-[var(--axiom-ink-secondary)]">
                Human Approval
              </dt>
              <dd className="font-mono-tabular text-[var(--axiom-accent)]">
                {policy.requireHumanApproval ? "REQUIRED" : "RELAXED"}
              </dd>
            </div>
            <div className="flex justify-between gap-2">
              <dt className="text-[var(--axiom-ink-secondary)]">
                Cross-Chain Funding
              </dt>
              <dd className="font-mono-tabular text-white">
                {policy.allowCrossChainFunding ? "PERMITTED" : "DISABLED"}
              </dd>
            </div>
          </dl>
        </div>
      </div>

      {/* Final Confirmation Note */}
      <div className="flex items-start gap-3 rounded-[4px] border border-[var(--axiom-accent-border)] bg-[var(--axiom-accent-dim)] p-4 text-xs">
        <ShieldCheck className="mt-0.5 h-4 w-4 shrink-0 text-[var(--axiom-accent)]" />
        <div className="text-white">
          <span className="font-semibold">
            Non-custodial readiness confirmed:
          </span>{" "}
          Entering AXIOM persists only your non-sensitive workspace preferences
          locally. Zero private keys, token approvals, or on-chain transactions
          have been triggered.
        </div>
      </div>

      <div className="flex flex-wrap items-center justify-between gap-3 border-t border-white/10 pt-5">
        <button
          type="button"
          onClick={onBack}
          className="inline-flex min-h-[44px] items-center rounded-[3px] border border-white/15 bg-black/50 px-5 font-manrope text-sm font-medium text-white hover:border-white/35"
        >
          Back
        </button>
        <button
          type="button"
          onClick={onComplete}
          className="inline-flex min-h-[48px] items-center gap-2 rounded-[3px] bg-[#AFDDFF] px-6 font-manrope text-sm font-medium text-black transition-colors hover:bg-[#c8e8ff]"
        >
          <CheckCircle2 className="h-4 w-4" />
          <span>Enter AXIOM</span>
          <ArrowRight className="h-4 w-4" />
        </button>
      </div>
    </div>
  );
}
