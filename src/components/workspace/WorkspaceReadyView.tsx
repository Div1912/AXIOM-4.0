"use client";

import Link from "next/link";
import {
  CheckCircle2,
  Cpu,
  Edit3,
  RotateCcw,
  ShieldCheck,
  Wallet,
} from "lucide-react";
import { useWallets } from "@/components/providers/WalletProvider";
import { ConnectionStatus } from "@/components/onboarding/ConnectionStatus";
import { HEDERA_NETWORKS, UNICHAIN_NETWORKS } from "@/lib/networks";
import type { TreasuryWorkspace } from "@/types/onboarding";

interface WorkspaceReadyViewProps {
  workspace: TreasuryWorkspace;
  onResetWorkspace: () => void;
  onOpenDemoSimulator: () => void;
}

export function WorkspaceReadyView({
  workspace,
  onResetWorkspace,
  onOpenDemoSimulator,
}: WorkspaceReadyViewProps) {
  const { wallets, disconnectHedera, disconnectEvm } = useWallets();
  const hederaNet = HEDERA_NETWORKS[workspace.environment];
  const unichainNet = workspace.externalFundingEnvironment
    ? UNICHAIN_NETWORKS[workspace.externalFundingEnvironment]
    : null;

  return (
    <section className="py-12 lg:py-16">
      <div className="axiom-container max-w-5xl space-y-6">
        <div className="relative rounded-[6px] border border-white/15 bg-[#0D0F10]/78 p-6 backdrop-blur-xl shadow-2xl sm:p-8">
          <div className="flex flex-wrap items-start justify-between gap-4 border-b border-white/10 pb-5">
            <div>
              <div className="inline-flex items-center gap-2 font-manrope text-xs font-medium text-[#AFDDFF]">
                <CheckCircle2 className="h-4 w-4 text-[var(--axiom-accent)]" />
                <span>[ PHASE_03.01 // WORKSPACE_READY ]</span>
              </div>
              <h2 className="mt-2 font-graphik text-2xl leading-tight tracking-tight text-white sm:text-3xl">
                {workspace.name}
              </h2>
              <p className="mt-1.5 max-w-[64ch] text-sm text-[var(--axiom-ink-secondary)]">
                Your treasury workspace configuration is initialized and
                persisted locally. The full treasury dashboard, strategy engine,
                and autonomous execution layers will be introduced in
                subsequent development phases.
              </p>
            </div>

            <ConnectionStatus
              status={wallets.hedera.status}
              demo={workspace.mode === "demo"}
              label={
                wallets.hedera.connected ? "WALLET ACTIVE" : "CONFIG SAVED"
              }
            />
          </div>

          {/* Configured Treasury Summary */}
          <div className="mt-6 grid grid-cols-1 gap-4 md:grid-cols-3">
            <div className="rounded-[4px] border border-white/12 bg-black/50 p-4">
              <div className="font-mono-tabular text-[10px] text-[var(--axiom-ink-secondary)]">
                PRIMARY HEDERA SETTLEMENT
              </div>
              <div className="mt-1.5 font-mono-tabular text-sm font-bold text-[var(--axiom-accent)]">
                {workspace.settlementAccountId}
              </div>
              <div className="mt-1 text-xs text-[var(--axiom-ink-secondary)]">
                {hederaNet.name} · Default asset:{" "}
                {workspace.defaultSettlementAsset}
              </div>
            </div>

            <div className="rounded-[4px] border border-white/12 bg-black/50 p-4">
              <div className="font-mono-tabular text-[10px] text-[var(--axiom-ink-secondary)]">
                OPTIONAL UNICHAIN CAPITAL
              </div>
              <div className="mt-1.5 font-mono-tabular text-sm font-semibold text-white break-all">
                {workspace.externalFundingAccountAddress ??
                  "Not configured (Hedera-only)"}
              </div>
              <div className="mt-1 text-xs text-[var(--axiom-ink-secondary)]">
                {unichainNet ? unichainNet.name : "Skipped during onboarding"}
              </div>
            </div>

            <div className="rounded-[4px] border border-white/12 bg-black/50 p-4">
              <div className="font-mono-tabular text-[10px] text-[var(--axiom-ink-secondary)]">
                INITIAL POLICY PREFERENCES
              </div>
              <div className="mt-1.5 font-mono-tabular text-sm font-semibold text-white">
                {workspace.policy.maxPerOperationUsdc} USDC / op ·{" "}
                {workspace.policy.maxDailySpendUsdc} / day
              </div>
              <div className="mt-1 text-xs text-[var(--axiom-ink-secondary)]">
                Human approval:{" "}
                {workspace.policy.requireHumanApproval
                  ? "Required"
                  : "Relaxed"}{" "}
                · {workspace.displayCurrency}
              </div>
            </div>
          </div>

          {/* Non-custodial status */}
          <div className="mt-5 flex items-start gap-2.5 rounded-[4px] border border-white/10 bg-black/45 p-3.5 text-xs text-[var(--axiom-ink-secondary)]">
            <ShieldCheck className="mt-0.5 h-4 w-4 shrink-0 text-[#AFDDFF]" />
            <p>
              Workspace ID{" "}
              <code className="font-mono-tabular text-white">
                {workspace.id}
              </code>{" "}
              stores non-sensitive preferences only. Zero private keys, token
              approvals, or autonomous signing permissions are active.
            </p>
          </div>

          {/* Actions */}
          <div className="mt-6 flex flex-wrap items-center justify-between gap-3 border-t border-white/10 pt-5">
            <div className="flex flex-wrap items-center gap-2.5">
              <Link
                href="/app/onboarding?edit=1"
                className="inline-flex min-h-[42px] items-center gap-2 rounded-[3px] bg-[#AFDDFF] px-4 font-manrope text-xs font-medium text-black transition-colors hover:bg-[#c8e8ff]"
              >
                <Edit3 className="h-3.5 w-3.5" />
                Edit Onboarding Configuration
              </Link>
              <button
                type="button"
                onClick={onOpenDemoSimulator}
                className="inline-flex min-h-[42px] items-center gap-2 rounded-[3px] border border-white/15 bg-black/55 px-4 font-manrope text-xs font-medium text-white hover:border-[#AFDDFF]/60 hover:text-[#AFDDFF]"
              >
                <Cpu className="h-3.5 w-3.5 text-[#AFDDFF]" />
                Open Deterministic Simulation Preview
              </button>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              {(wallets.hedera.connected || wallets.evm.connected) && (
                <button
                  type="button"
                  onClick={() => {
                    void disconnectHedera();
                    void disconnectEvm();
                  }}
                  className="inline-flex min-h-[38px] items-center gap-1.5 rounded-[3px] border border-white/15 bg-black/50 px-3 font-manrope text-xs text-white/75 hover:border-[#AFDDFF]/60 hover:text-white"
                >
                  <Wallet className="h-3.5 w-3.5" />
                  Disconnect Wallets
                </button>
              )}
              <button
                type="button"
                onClick={onResetWorkspace}
                className="inline-flex min-h-[38px] items-center gap-1.5 rounded-[3px] border border-[var(--axiom-danger)]/45 bg-[var(--axiom-danger-dim)] px-3 font-manrope text-xs text-[var(--axiom-danger)] hover:border-[var(--axiom-danger)]"
              >
                <RotateCcw className="h-3.5 w-3.5" />
                Reset Workspace
              </button>
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}
