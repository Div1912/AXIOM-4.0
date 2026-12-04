"use client";

import { ArrowRight, CheckCircle2, Play, Wallet } from "lucide-react";
import { useWallets } from "@/components/providers/WalletProvider";
import { HederaLogo, UnichainLogo } from "@/components/icons/BrandMarks";
import {
  HashPackMark,
  KabilaMark,
  MetaMaskMark,
  WalletConnectMark,
} from "@/components/icons/WalletMarks";
import { AccountSummary } from "@/components/onboarding/AccountSummary";
import { OnboardingErrorState } from "@/components/onboarding/OnboardingErrorState";
import { getEvmChainLabel, HEDERA_NETWORKS } from "@/lib/networks";
import type {
  HederaEnvironment,
  OnboardingMode,
  UnichainEnvironment,
} from "@/types/onboarding";

interface WalletStepProps {
  mode: OnboardingMode;
  hederaEnvironment: HederaEnvironment;
  unichainEnvironment: UnichainEnvironment;
  onOpenWalletDialog: (tab?: "hedera" | "evm") => void;
  onSwitchToDemo: () => void;
  onBack: () => void;
  onContinue: () => void;
}

export function WalletStep({
  mode,
  hederaEnvironment,
  onOpenWalletDialog,
  onSwitchToDemo,
  onBack,
  onContinue,
}: WalletStepProps) {
  const {
    wallets,
    disconnectHedera,
    disconnectEvm,
    clearHederaError,
    clearEvmError,
    walletConnectConfigured,
  } = useWallets();

  const hasHederaError =
    mode === "wallet" &&
    (wallets.hedera.status === "error" ||
      wallets.hedera.status === "rejected" ||
      Boolean(wallets.hedera.error));
  const hasEvmError =
    mode === "wallet" &&
    (wallets.evm.status === "connecting" ||
      wallets.evm.status === "error" ||
      wallets.evm.status === "rejected" ||
      Boolean(wallets.evm.error));

  const canProceed =
    mode === "demo" ||
    (wallets.hedera.connected &&
      wallets.hedera.status === "connected" &&
      Boolean(wallets.hedera.accountId) &&
      !hasHederaError &&
      !hasEvmError);

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <span className="font-manrope text-xs text-[#AFDDFF]">
            [ 02 // WALLET_CONNECTION ]
          </span>
          <h1 className="mt-1.5 font-graphik text-2xl leading-tight tracking-tight text-white sm:text-3xl">
            Connect your treasury wallet.
          </h1>
        </div>

        {mode !== "demo" && (
          <button
            type="button"
            onClick={() => onOpenWalletDialog("hedera")}
            className="inline-flex min-h-[42px] items-center gap-2 rounded-[3px] bg-[#AFDDFF] px-4 font-manrope text-xs font-medium text-black transition-colors hover:bg-[#c8e8ff]"
          >
            <Wallet className="h-4 w-4" />
            {wallets.hedera.connected ? "Manage Wallets" : "Connect Wallet"}
          </button>
        )}
      </div>

      {/* Visual Network Compatibility Matrix */}
      <div className="grid grid-cols-1 gap-3.5 sm:grid-cols-2">
        <button
          type="button"
          disabled={mode === "demo"}
          onClick={() => onOpenWalletDialog("hedera")}
          className={`flex items-center justify-between gap-3 rounded-[4px] border p-4 text-left transition-colors ${
            wallets.hedera.connected || mode === "demo"
              ? "border-[var(--axiom-accent-border)] bg-[var(--axiom-accent-dim)]/30"
              : "border-[#AFDDFF]/45 bg-black/50 hover:bg-[#AFDDFF]/10"
          }`}
        >
          <div>
            <HederaLogo className="h-5 w-auto text-white" />
            <div className="mt-1.5 font-mono-tabular text-[11px] text-[#AFDDFF]">
              Primary Settlement · Required
            </div>
          </div>
          <div className="flex items-center gap-1.5">
            <HashPackMark className="h-7 w-7" />
            <KabilaMark className="h-7 w-7" />
            <WalletConnectMark className="h-7 w-7" />
          </div>
        </button>

        <button
          type="button"
          disabled={mode === "demo"}
          onClick={() => onOpenWalletDialog("evm")}
          className={`flex items-center justify-between gap-3 rounded-[4px] border p-4 text-left transition-colors ${
            wallets.evm.connected
              ? "border-[var(--axiom-accent-border)] bg-[var(--axiom-accent-dim)]/30"
              : "border-white/12 bg-black/40 hover:border-[#AFDDFF]/45"
          }`}
        >
          <div>
            <UnichainLogo className="h-5 w-auto text-white" />
            <div className="mt-1.5 font-mono-tabular text-[11px] text-[var(--axiom-ink-secondary)]">
              External Sourcing · Optional
            </div>
          </div>
          <div className="flex items-center gap-1.5">
            <MetaMaskMark className="h-7 w-7" />
            <WalletConnectMark className="h-7 w-7" />
          </div>
        </button>
      </div>

      {mode === "demo" ? (
        <AccountSummary
          title="SIMULATED HEDERA ACCOUNT"
          accountIdentifier="0.0.4829100"
          walletName="Demo Mode (Simulated)"
          networkName={HEDERA_NETWORKS[hederaEnvironment].name}
          environment={hederaEnvironment}
          status="connected"
          demo
          metrics={[
            { label: "MODE", value: "Simulated Demo", accent: true },
            { label: "CHAIN", value: HEDERA_NETWORKS[hederaEnvironment].chainId },
            { label: "SIGNING", value: "Disabled" },
          ]}
        />
      ) : (
        <div className="space-y-3">
          {wallets.hedera.error && (
            <OnboardingErrorState
              title={
                wallets.hedera.status === "rejected"
                  ? "Hedera connection declined"
                  : "Hedera connection failed"
              }
              message={wallets.hedera.error}
              onRetry={() => onOpenWalletDialog("hedera")}
              retryLabel="Retry"
              secondaryAction={{
                label: "Use Demo Mode",
                onClick: onSwitchToDemo,
              }}
              onDismiss={clearHederaError}
            />
          )}

          {wallets.evm.error && (
            <OnboardingErrorState
              title={
                wallets.evm.status === "rejected"
                  ? "EVM connection rejected"
                  : "EVM connection failed"
              }
              message={wallets.evm.error}
              onRetry={() => onOpenWalletDialog("evm")}
              retryLabel="Retry EVM"
              onDismiss={clearEvmError}
            />
          )}

          {wallets.hedera.connected && wallets.hedera.accountId ? (
            <AccountSummary
              title="HEDERA SETTLEMENT WALLET"
              accountIdentifier={wallets.hedera.accountId}
              walletName={wallets.hedera.walletName ?? "Hedera Wallet"}
              networkName={
                HEDERA_NETWORKS[wallets.hedera.network ?? hederaEnvironment]
                  .name
              }
              environment={wallets.hedera.network ?? hederaEnvironment}
              status={wallets.hedera.status}
              verified={wallets.hedera.verifiedOwnership}
              onDisconnect={disconnectHedera}
              metrics={[
                { label: "ROLE", value: "Primary Settlement", accent: true },
                { label: "PROTOCOL", value: "HIP-820" },
                { label: "ACCESS", value: "Read-Only" },
              ]}
            />
          ) : (
            <div className="flex flex-wrap items-center justify-between gap-3 rounded-[4px] border border-white/12 bg-black/45 px-4 py-3.5 text-xs">
              <div className="text-[var(--axiom-ink-secondary)]">
                {walletConnectConfigured
                  ? "Select a Hedera wallet above or continue in simulated Demo Mode."
                  : "NEXT_PUBLIC_WALLETCONNECT_PROJECT_ID not set — connect an EVM wallet in Step 04 or explore Demo Mode."}
              </div>
              <button
                type="button"
                onClick={onSwitchToDemo}
                className="inline-flex min-h-[34px] items-center gap-1.5 rounded-[3px] border border-white/15 bg-black/60 px-3 font-manrope text-xs text-white hover:border-[#AFDDFF]/60 hover:text-[#AFDDFF]"
              >
                <Play className="h-3 w-3" />
                Use Demo Mode
              </button>
            </div>
          )}

          {wallets.evm.connected && wallets.evm.address && (
            <AccountSummary
              title="OPTIONAL EVM / UNICHAIN WALLET"
              accountIdentifier={wallets.evm.address}
              walletName={wallets.evm.walletName ?? "EVM Wallet"}
              networkName={getEvmChainLabel(wallets.evm.chainId)}
              environment={wallets.evm.chainId === 130 ? "mainnet" : "testnet"}
              status={wallets.evm.status}
              onDisconnect={disconnectEvm}
            />
          )}
        </div>
      )}

      {canProceed && (
        <div className="flex items-center gap-2 text-xs text-[var(--axiom-accent)]">
          <CheckCircle2 className="h-4 w-4" />
          <span className="font-mono-tabular">Hedera identity ready</span>
        </div>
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
          disabled={!canProceed}
          onClick={onContinue}
          className="inline-flex min-h-[42px] items-center gap-2 rounded-[3px] bg-[#AFDDFF] px-6 font-manrope text-sm font-medium text-black transition-colors hover:bg-[#c8e8ff] disabled:cursor-not-allowed disabled:opacity-40"
        >
          Continue
          <ArrowRight className="h-4 w-4" />
        </button>
      </div>
    </div>
  );
}
