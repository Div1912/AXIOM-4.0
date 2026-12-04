"use client";

import { useEffect } from "react";
import {
  ArrowRight,
  ArrowRightLeft,
  Loader2,
  RefreshCw,
  Route,
  Wallet,
} from "lucide-react";
import { useWallets } from "@/components/providers/WalletProvider";
import {
  HederaLogo,
  UnichainLogo,
  UnichainMark,
} from "@/components/icons/BrandMarks";
import { EthMark, UsdcMark } from "@/components/icons/WalletMarks";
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

  const hasEvmError =
    mode === "wallet" &&
    (wallets.evm.status === "error" ||
      wallets.evm.status === "rejected" ||
      Boolean(wallets.evm.error));
  const isEvmConnecting =
    mode === "wallet" && wallets.evm.status === "connecting";

  const canContinue =
    mode === "demo" ||
    ((Boolean(activeAddress) || unichainSkipped) &&
      !hasEvmError &&
      !isEvmConnecting);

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
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <span className="font-manrope text-xs text-[#AFDDFF]">
            [ 04 // OPTIONAL_UNICHAIN_CAPITAL ]
          </span>
          <h1 className="mt-1.5 font-graphik text-2xl leading-tight tracking-tight text-white sm:text-3xl">
            Extend your treasury across networks.
          </h1>
        </div>
        <UnichainLogo className="h-5 w-auto text-white/80" />
      </div>

      {/* Visual Cross-Chain Boundary Schematic (replaces text disclaimer) */}
      <div className="grid grid-cols-1 items-center gap-2 rounded-[4px] border border-white/10 bg-black/45 p-3.5 sm:grid-cols-3">
        <div className="flex items-center gap-2.5">
          <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-[3px] border border-white/15 bg-black/60">
            <UnichainMark className="h-5 w-5" />
          </span>
          <div>
            <div className="font-display text-xs font-semibold text-white">
              Unichain Reserve
            </div>
            <div className="mt-0.5 flex items-center gap-1.5 font-mono-tabular text-[10px] text-[var(--axiom-ink-secondary)]">
              <EthMark className="h-3.5 w-3.5" />
              <span>ETH</span>
              <span>/</span>
              <UsdcMark className="h-3.5 w-3.5" />
              <span>USDC</span>
            </div>
          </div>
        </div>

        <div className="flex items-center gap-2 sm:justify-center">
          <Route className="h-3.5 w-3.5 text-[var(--axiom-warn)]" />
          <span className="font-mono-tabular text-[10px] text-[var(--axiom-warn)]">
            Swap + Route Validation (Not Live Bridge)
          </span>
        </div>

        <div className="flex items-center gap-2.5 sm:justify-end">
          <HederaLogo className="h-4 w-auto text-white/85" />
          <span className="font-mono-tabular text-[10px] text-[var(--axiom-accent)]">
            Destination
          </span>
        </div>
      </div>

      {/* Unichain Environment Selector */}
      <NetworkSelector
        label="Unichain Environment"
        value={unichainEnvironment}
        options={[
          {
            value: "unichain-sepolia",
            config: UNICHAIN_NETWORKS["unichain-sepolia"],
            badge: "TESTNET 1301",
          },
          {
            value: "unichain-mainnet",
            config: UNICHAIN_NETWORKS["unichain-mainnet"],
            badge: "MAINNET 130",
          },
        ]}
        onChange={onEnvironmentChange}
      />

      {wallets.evm.error && (
        <OnboardingErrorState
          title="EVM / Unichain wallet notice"
          message={wallets.evm.error}
          onRetry={onOpenWalletDialog}
          retryLabel="Reconnect"
          onDismiss={clearEvmError}
        />
      )}

      {activeAddress ? (
        <div className="space-y-3">
          <AccountSummary
            title="UNICHAIN SOURCING ACCOUNT"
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
                label: "UNICHAIN USDC",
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

          <div className="flex flex-wrap items-center justify-between gap-3 rounded-[4px] border border-white/10 bg-black/45 px-3.5 py-2.5 text-xs">
            <div className="text-[var(--axiom-ink-secondary)]">
              {inspection?.status === "loading" ? (
                <span className="inline-flex items-center gap-2">
                  <Loader2 className="h-3.5 w-3.5 animate-spin text-[#AFDDFF]" />
                  Querying {net.name}...
                </span>
              ) : inspection?.error ? (
                <span className="text-[var(--axiom-warn)]">
                  {inspection.error}
                </span>
              ) : (
                <span>Read-only RPC check active</span>
              )}
            </div>

            <div className="flex flex-wrap items-center gap-2">
              {wrongEvmChain && (
                <button
                  type="button"
                  onClick={() => void switchEvmToUnichain(unichainEnvironment)}
                  className="inline-flex min-h-[32px] items-center gap-1.5 rounded-[3px] border border-[#AFDDFF]/45 bg-[#AFDDFF]/12 px-2.5 font-manrope text-[11px] font-medium text-[#AFDDFF]"
                >
                  <ArrowRightLeft className="h-3.5 w-3.5" />
                  Switch to {net.shortName}
                </button>
              )}
              <button
                type="button"
                onClick={() =>
                  onRefreshInspection(activeAddress, unichainEnvironment)
                }
                disabled={inspection?.status === "loading"}
                className="inline-flex min-h-[32px] items-center gap-1.5 rounded-[3px] border border-white/15 bg-black/60 px-2.5 font-manrope text-[11px] text-white hover:border-[#AFDDFF]/60 hover:text-[#AFDDFF] disabled:opacity-50"
              >
                <RefreshCw
                  className={`h-3 w-3 ${
                    inspection?.status === "loading" ? "animate-spin" : ""
                  }`}
                />
                Refresh
              </button>
            </div>
          </div>
        </div>
      ) : (
        <div className="flex flex-wrap items-center justify-between gap-4 rounded-[4px] border border-white/12 bg-black/45 p-4">
          <div className="flex items-center gap-3">
            <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-[3px] border border-white/15 bg-black/60 text-[#AFDDFF]">
              <Wallet className="h-4 w-4" />
            </span>
            <div>
              <div className="font-display text-sm font-semibold text-white">
                {unichainSkipped
                  ? "Hedera-only mode selected"
                  : "Optional Unichain wallet"}
              </div>
              <div className="font-mono-tabular text-[11px] text-[var(--axiom-ink-secondary)]">
                Connect MetaMask / WalletConnect or skip for Hedera-only setup
              </div>
            </div>
          </div>
          {mode === "wallet" && (
            <button
              type="button"
              onClick={onOpenWalletDialog}
              className="inline-flex min-h-[40px] shrink-0 items-center gap-2 rounded-[3px] bg-[#AFDDFF] px-4 font-manrope text-xs font-medium text-black transition-colors hover:bg-[#c8e8ff]"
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
          className="inline-flex min-h-[42px] items-center rounded-[3px] border border-white/15 bg-black/50 px-5 font-manrope text-sm font-medium text-white hover:border-white/35"
        >
          Back
        </button>
        <div className="flex flex-wrap items-center gap-2.5">
          <button
            type="button"
            onClick={onSkip}
            className="inline-flex min-h-[42px] items-center rounded-[3px] border border-white/15 bg-black/50 px-5 font-manrope text-sm font-medium text-white hover:border-[#AFDDFF]/60 hover:text-[#AFDDFF]"
          >
            Skip for now
          </button>
          <button
            type="button"
            disabled={!canContinue}
            onClick={onContinue}
            className="inline-flex min-h-[42px] items-center gap-2 rounded-[3px] bg-[#AFDDFF] px-6 font-manrope text-sm font-medium text-black transition-colors hover:bg-[#c8e8ff] disabled:cursor-not-allowed disabled:opacity-40"
          >
            Continue
            <ArrowRight className="h-4 w-4" />
          </button>
        </div>
      </div>
    </div>
  );
}
