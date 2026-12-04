"use client";

import { useEffect } from "react";
import {
  AlertCircle,
  ArrowRight,
  ArrowRightLeft,
  Loader2,
  RefreshCw,
  Wallet,
} from "lucide-react";
import { useWallets } from "@/components/providers/WalletProvider";
import { AccountSummary } from "@/components/onboarding/AccountSummary";
import { NetworkSelector } from "@/components/onboarding/NetworkSelector";
import { OnboardingErrorState } from "@/components/onboarding/OnboardingErrorState";
import {
  getEvmChainLabel,
  getUnichainEnvFromChainId,
  UNICHAIN_NETWORKS,
} from "@/lib/networks";
import type {
  OnboardingMode,
  UnichainAccountInspection,
  UnichainEnvironment,
} from "@/types/onboarding";

interface UnichainSetupStepProps {
  mode: OnboardingMode;
  unichainEnvironment: UnichainEnvironment;
  onEnvironmentChange: (next: UnichainEnvironment) => void;
  unichainSkipped: boolean;
  inspection: UnichainAccountInspection | null;
  onRefreshInspection: (address: string, env: UnichainEnvironment) => void;
  onOpenWalletDialog: () => void;
  onSkip: () => void;
  onBack: () => void;
  onContinue: () => void;
}

export function UnichainSetupStep({
  mode,
  unichainEnvironment,
  onEnvironmentChange,
  unichainSkipped,
  inspection,
  onRefreshInspection,
  onOpenWalletDialog,
  onSkip,
  onBack,
  onContinue,
}: UnichainSetupStepProps) {
  const { wallets, switchEvmToUnichain, disconnectEvm, clearEvmError } =
    useWallets();

  const net = UNICHAIN_NETWORKS[unichainEnvironment];
  const activeAddress =
    mode === "demo"
      ? unichainSkipped
        ? null
        : "0x71C9A4E2F3B1084D00E93B52A7D491B8C9029A4E"
      : wallets.evm.address;

  const detectedEnv = getUnichainEnvFromChainId(wallets.evm.chainId);
  const wrongEvmChain =
    mode === "wallet" &&
    wallets.evm.connected &&
    detectedEnv !== unichainEnvironment;

  useEffect(() => {
    if (!activeAddress) return;
    if (
      inspection &&
      inspection.address === activeAddress &&
      inspection.network === unichainEnvironment &&
      inspection.status !== "idle"
    ) {
      return;
    }
    onRefreshInspection(activeAddress, unichainEnvironment);
  }, [activeAddress, inspection, onRefreshInspection, unichainEnvironment]);

  return (
    <div className="space-y-6">
      <div>
        <span className="font-manrope text-xs text-[#AFDDFF]">
          [ 04 // OPTIONAL_CROSS_CHAIN_CAPITAL ]
        </span>
        <h1 className="mt-2 font-graphik text-2xl leading-tight tracking-tight text-white sm:text-3xl">
          Extend your treasury across networks.
        </h1>
        <p className="mt-2 max-w-[64ch] text-sm leading-relaxed text-[var(--axiom-ink-secondary)]">
          Optionally connect an EVM wallet on Unichain as an external
          capital-sourcing account. Hedera-only treasuries can skip this step
          without restriction.
        </p>
      </div>

      {/* Honest Cross-Chain Scope Disclosure */}
      <div className="flex items-start gap-2.5 rounded-[4px] border border-white/15 bg-black/45 p-3.5 text-xs text-[var(--axiom-ink-secondary)]">
        <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-[var(--axiom-warn)]" />
        <p>
          <strong className="text-white">Architectural scope note:</strong>{" "}
          Uniswap sources external liquidity on Unichain; it does not directly
          bridge assets to Hedera. Cross-chain funding requires additional route
          validation and may involve swap, transfer, and destination settlement
          operations. No live Unichain-to-Hedera transfer route is activated in
          Phase 03.01.
        </p>
      </div>

      {/* Unichain Environment Selector */}
      <NetworkSelector
        label="Unichain Environment"
        value={unichainEnvironment}
        options={[
          {
            value: "unichain-sepolia",
            config: UNICHAIN_NETWORKS["unichain-sepolia"],
            badge: "TESTNET (1301)",
          },
          {
            value: "unichain-mainnet",
            config: UNICHAIN_NETWORKS["unichain-mainnet"],
            badge: "MAINNET (130)",
          },
        ]}
        onChange={onEnvironmentChange}
      />

      {wallets.evm.error && (
        <OnboardingErrorState
          title="EVM / Unichain wallet notice"
          message={wallets.evm.error}
          onRetry={onOpenWalletDialog}
          retryLabel="Reconnect Wallet"
          onDismiss={clearEvmError}
        />
      )}

      {activeAddress ? (
        <div className="space-y-3">
          <AccountSummary
            title="OPTIONAL UNICHAIN SOURCING ACCOUNT"
            accountIdentifier={activeAddress}
            walletName={
              mode === "demo"
                ? "Simulated EVM Wallet"
                : (wallets.evm.walletName ?? "EVM Wallet")
            }
            networkName={
              mode === "demo"
                ? net.name
                : getEvmChainLabel(wallets.evm.chainId)
            }
            environment={net.environment}
            status={mode === "demo" ? "connected" : wallets.evm.status}
            demo={mode === "demo"}
            networkMismatch={wrongEvmChain}
            explorerUrl={`${net.explorerUrl}/address/${activeAddress}`}
            onDisconnect={mode === "demo" ? undefined : disconnectEvm}
            metrics={[
              {
                label: `NATIVE ${net.nativeCurrency.symbol}`,
                value:
                  inspection?.status === "loading"
                    ? "Querying..."
                    : inspection?.nativeEthBalance !== null &&
                        inspection?.nativeEthBalance !== undefined
                      ? `${inspection.nativeEthBalance} ${net.nativeCurrency.symbol}`
                      : "Unavailable",
                muted:
                  inspection?.status !== "ready" ||
                  inspection?.nativeEthBalance === null,
              },
              {
                label: "VERIFIED UNICHAIN USDC",
                value:
                  inspection?.status === "loading"
                    ? "Querying..."
                    : inspection?.usdcBalance !== null &&
                        inspection?.usdcBalance !== undefined
                      ? `${inspection.usdcBalance} USDC`
                      : "Unavailable",
                accent:
                  inspection?.status === "ready" &&
                  inspection?.usdcBalance !== null,
                muted: inspection?.status !== "ready",
              },
              {
                label: "USDC CONTRACT",
                value: `${net.usdcAsset.identifier.slice(0, 10)}...${net.usdcAsset.identifier.slice(-6)}`,
              },
            ]}
          />

          <div className="flex flex-wrap items-center justify-between gap-3 rounded-[4px] border border-white/10 bg-black/45 px-4 py-3 text-xs">
            <div className="text-[var(--axiom-ink-secondary)]">
              {inspection?.status === "loading" ? (
                <span className="inline-flex items-center gap-2">
                  <Loader2 className="h-3.5 w-3.5 animate-spin text-[#AFDDFF]" />
                  Querying {net.name} RPC...
                </span>
              ) : inspection?.error ? (
                <span className="text-[var(--axiom-warn)]">
                  {inspection.error}
                </span>
              ) : (
                <span>Read-only balance check via {net.rpcOrMirrorUrl}</span>
              )}
            </div>

            <div className="flex flex-wrap items-center gap-2">
              {wrongEvmChain && (
                <button
                  type="button"
                  onClick={() => void switchEvmToUnichain(unichainEnvironment)}
                  className="inline-flex min-h-[34px] items-center gap-1.5 rounded-[3px] border border-[#AFDDFF]/45 bg-[#AFDDFF]/12 px-3 font-manrope text-[11px] font-medium text-[#AFDDFF]"
                >
                  <ArrowRightLeft className="h-3.5 w-3.5" />
                  SWITCH_TO_{net.shortName.toUpperCase().replace(/\s+/g, "_")}
                </button>
              )}
              <button
                type="button"
                onClick={() =>
                  onRefreshInspection(activeAddress, unichainEnvironment)
                }
                disabled={inspection?.status === "loading"}
                className="inline-flex min-h-[34px] items-center gap-1.5 rounded-[3px] border border-white/15 bg-black/60 px-3 font-manrope text-[11px] text-white hover:border-[#AFDDFF]/60 hover:text-[#AFDDFF] disabled:opacity-50"
              >
                <RefreshCw
                  className={`h-3 w-3 ${
                    inspection?.status === "loading" ? "animate-spin" : ""
                  }`}
                />
                REFRESH_BALANCES
              </button>
            </div>
          </div>
        </div>
      ) : (
        <div className="flex flex-col justify-between gap-4 rounded-[4px] border border-white/12 bg-black/45 p-5 sm:flex-row sm:items-center">
          <div>
            <div className="font-display text-base font-semibold text-white">
              {unichainSkipped
                ? "Unichain sourcing skipped (Hedera-only mode)"
                : "No Unichain wallet connected"}
            </div>
            <p className="mt-1 text-xs leading-relaxed text-[var(--axiom-ink-secondary)]">
              Connect MetaMask or a WalletConnect EVM wallet if you plan to
              source external liquidity from Unichain, or skip to continue with
              a Hedera-only treasury.
            </p>
          </div>
          {mode === "wallet" && (
            <button
              type="button"
              onClick={onOpenWalletDialog}
              className="inline-flex min-h-[42px] shrink-0 items-center gap-2 rounded-[3px] bg-[#AFDDFF] px-4 font-manrope text-xs font-medium text-black transition-colors hover:bg-[#c8e8ff]"
            >
              <Wallet className="h-3.5 w-3.5" />
              Connect Unichain Wallet
            </button>
          )}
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
        <div className="flex flex-wrap items-center gap-2.5">
          <button
            type="button"
            onClick={onSkip}
            className="inline-flex min-h-[44px] items-center rounded-[3px] border border-white/15 bg-black/50 px-5 font-manrope text-sm font-medium text-white hover:border-[#AFDDFF]/60 hover:text-[#AFDDFF]"
          >
            Skip for now
          </button>
          <button
            type="button"
            onClick={onContinue}
            className="inline-flex min-h-[44px] items-center gap-2 rounded-[3px] bg-[#AFDDFF] px-6 font-manrope text-sm font-medium text-black transition-colors hover:bg-[#c8e8ff]"
          >
            Continue to Workspace
            <ArrowRight className="h-4 w-4" />
          </button>
        </div>
      </div>
    </div>
  );
}
