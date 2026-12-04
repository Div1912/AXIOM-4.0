"use client";

import { ArrowRight, CheckCircle2, Wallet } from "lucide-react";
import { useWallets } from "@/components/providers/WalletProvider";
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
    walletConnectConfigured,
  } = useWallets();

  const canProceed = mode === "demo" || wallets.hedera.connected;

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <span className="font-manrope text-xs text-[#AFDDFF]">
            [ 02 // WALLET_CONNECTION ]
          </span>
          <h1 className="mt-2 font-graphik text-2xl leading-tight tracking-tight text-white sm:text-3xl">
            Connect your treasury wallet.
          </h1>
          <p className="mt-2 max-w-[62ch] text-sm leading-relaxed text-[var(--axiom-ink-secondary)]">
            Select a Hedera-compatible wallet for your primary settlement
            treasury. You can optionally connect an EVM wallet for Unichain in
            Step 04 or directly inside the wallet dialog.
          </p>
        </div>

        {mode !== "demo" && (
          <button
            type="button"
            onClick={() => onOpenWalletDialog("hedera")}
            className="inline-flex min-h-[44px] items-center gap-2 rounded-[3px] bg-[#AFDDFF] px-5 font-manrope text-sm font-medium text-black transition-colors hover:bg-[#c8e8ff]"
          >
            <Wallet className="h-4 w-4" />
            {wallets.hedera.connected
              ? "Manage Wallets"
              : "Open Wallet Connection Dialog"}
          </button>
        )}
      </div>

      {mode === "demo" ? (
        <AccountSummary
          title="SIMULATED HEDERA TREASURY ACCOUNT"
          accountIdentifier="0.0.4829100"
          walletName="Demo Mode (Simulated)"
          networkName={HEDERA_NETWORKS[hederaEnvironment].name}
          environment={hederaEnvironment}
          status="connected"
          demo
          metrics={[
            { label: "MODE", value: "Simulated Demo", accent: true },
            { label: "NETWORK", value: HEDERA_NETWORKS[hederaEnvironment].chainId },
            { label: "SIGNING", value: "Disabled (Read-only)" },
          ]}
        />
      ) : (
        <div className="space-y-4">
          {wallets.hedera.error && (
            <OnboardingErrorState
              title="Hedera wallet connection incomplete"
              message={wallets.hedera.error}
              onRetry={() => onOpenWalletDialog("hedera")}
              retryLabel="Open Wallet Dialog"
              secondaryAction={{
                label: "Explore Demo Mode Instead",
                onClick: onSwitchToDemo,
              }}
              onDismiss={clearHederaError}
            />
          )}

          {wallets.hedera.connected && wallets.hedera.accountId ? (
            <AccountSummary
              title="PRIMARY HEDERA WALLET CONNECTED"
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
                {
                  label: "ROLE",
                  value: "Hedera Settlement",
                  accent: true,
                },
                {
                  label: "STANDARD",
                  value: "HIP-820 / WalletConnect v2",
                },
                {
                  label: "AUTHORITY",
                  value: "Read-Only Discovery",
                },
              ]}
            />
          ) : (
            <div className="rounded-[4px] border border-white/12 bg-black/45 p-5">
              <div className="flex flex-col justify-between gap-4 sm:flex-row sm:items-center">
                <div>
                  <div className="font-display text-base font-semibold text-white">
                    No Hedera wallet connected yet
                  </div>
                  <p className="mt-1 text-xs leading-relaxed text-[var(--axiom-ink-secondary)]">
                    Hedera settlement requires a Hedera-compatible wallet
                    (HashPack, Kabila, or WalletConnect v2). Standard EVM
                    wallets like MetaMask cannot authorize native Hedera HTS/HCS
                    operations.
                  </p>
                  {!walletConnectConfigured && (
                    <p className="mt-2 font-mono-tabular text-[11px] text-[var(--axiom-warn)]">
                      Note: NEXT_PUBLIC_WALLETCONNECT_PROJECT_ID is not set in
                      this environment; you can still inspect the dialog or
                      continue in Demo Mode.
                    </p>
                  )}
                </div>
                <div className="flex shrink-0 flex-wrap gap-2">
                  <button
                    type="button"
                    onClick={() => onOpenWalletDialog("hedera")}
                    className="inline-flex min-h-[40px] items-center gap-2 rounded-[3px] bg-[#AFDDFF] px-4 font-manrope text-xs font-medium text-black transition-colors hover:bg-[#c8e8ff]"
                  >
                    <Wallet className="h-3.5 w-3.5" />
                    Choose Wallet
                  </button>
                  <button
                    type="button"
                    onClick={onSwitchToDemo}
                    className="inline-flex min-h-[40px] items-center rounded-[3px] border border-white/15 bg-black/50 px-4 font-manrope text-xs font-medium text-white hover:border-[#AFDDFF]/60 hover:text-[#AFDDFF]"
                  >
                    Use Demo Mode
                  </button>
                </div>
              </div>
            </div>
          )}

          {wallets.evm.connected && wallets.evm.address && (
            <AccountSummary
              title="OPTIONAL EVM WALLET CONNECTED"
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
          <span className="font-mono-tabular">
            Hedera settlement identity ready for Step 03 configuration.
          </span>
        </div>
      )}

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
          disabled={!canProceed}
          onClick={onContinue}
          className="inline-flex min-h-[44px] items-center gap-2 rounded-[3px] bg-[#AFDDFF] px-6 font-manrope text-sm font-medium text-black transition-colors hover:bg-[#c8e8ff] disabled:cursor-not-allowed disabled:opacity-40"
        >
          Continue to Hedera Setup
          <ArrowRight className="h-4 w-4" />
        </button>
      </div>
    </div>
  );
}
