"use client";

import { useEffect } from "react";
import {
  AlertTriangle,
  ArrowRight,
  CheckCircle2,
  Loader2,
  RefreshCw,
  ShieldCheck,
} from "lucide-react";
import { useWallets } from "@/components/providers/WalletProvider";
import { AccountSummary } from "@/components/onboarding/AccountSummary";
import { NetworkSelector } from "@/components/onboarding/NetworkSelector";
import { OnboardingErrorState } from "@/components/onboarding/OnboardingErrorState";
import { HEDERA_NETWORKS } from "@/lib/networks";
import type {
  HederaAccountInspection,
  HederaEnvironment,
  OnboardingMode,
} from "@/types/onboarding";

interface HederaSetupStepProps {
  mode: OnboardingMode;
  hederaEnvironment: HederaEnvironment;
  onEnvironmentChange: (next: HederaEnvironment) => void;
  inspection: HederaAccountInspection | null;
  onRefreshInspection: (accountId: string, env: HederaEnvironment) => void;
  onOpenWalletDialog: () => void;
  onBack: () => void;
  onContinue: () => void;
}

export function HederaSetupStep({
  mode,
  hederaEnvironment,
  onEnvironmentChange,
  inspection,
  onRefreshInspection,
  onOpenWalletDialog,
  onBack,
  onContinue,
}: HederaSetupStepProps) {
  const { wallets, verifyHederaOwnership, disconnectHedera } = useWallets();

  const netConfig = HEDERA_NETWORKS[hederaEnvironment];
  const activeAccountId =
    mode === "demo" ? "0.0.4829100" : wallets.hedera.accountId;

  useEffect(() => {
    if (!activeAccountId) return;
    if (
      inspection &&
      inspection.accountId === activeAccountId &&
      inspection.network === hederaEnvironment &&
      inspection.status !== "idle"
    ) {
      return;
    }
    onRefreshInspection(activeAccountId, hederaEnvironment);
  }, [activeAccountId, hederaEnvironment, inspection, onRefreshInspection]);

  const walletNetworkMismatch =
    mode === "wallet" &&
    wallets.hedera.connected &&
    wallets.hedera.network !== null &&
    wallets.hedera.network !== hederaEnvironment;

  const canContinue =
    mode === "demo" ||
    (wallets.hedera.connected &&
      Boolean(wallets.hedera.accountId) &&
      !walletNetworkMismatch);

  return (
    <div className="space-y-6">
      <div>
        <span className="font-manrope text-xs text-[#AFDDFF]">
          [ 03 // HEDERA_SETTLEMENT_CONFIGURATION ]
        </span>
        <h1 className="mt-2 font-graphik text-2xl leading-tight tracking-tight text-white sm:text-3xl">
          Configure your settlement account.
        </h1>
        <p className="mt-2 max-w-[64ch] text-sm leading-relaxed text-[var(--axiom-ink-secondary)]">
          Hedera is the primary settlement destination for AXIOM&apos;s
          financial objectives. Select your target Hedera environment and
          inspect live balances and Circle USDC token association status.
        </p>
      </div>

      {/* Network Selector */}
      <NetworkSelector
        label="Hedera Settlement Environment"
        value={hederaEnvironment}
        options={[
          {
            value: "testnet",
            config: HEDERA_NETWORKS.testnet,
            badge: "DEFAULT / TESTNET",
          },
          {
            value: "mainnet",
            config: HEDERA_NETWORKS.mainnet,
            badge: "PRODUCTION / MAINNET",
          },
        ]}
        onChange={onEnvironmentChange}
      />

      {hederaEnvironment === "testnet" ? (
        <div className="rounded-[4px] border border-white/10 bg-black/45 px-3.5 py-2.5 font-mono-tabular text-[11px] text-[var(--axiom-ink-secondary)]">
          Testnet Notice: Hedera Testnet USDC (
          <span className="text-white">{netConfig.usdcAsset.identifier}</span>)
          consists of test tokens only and does not represent real Mainnet USDC
          value.
        </div>
      ) : (
        <div className="rounded-[4px] border border-[#AFDDFF]/40 bg-[#AFDDFF]/10 px-3.5 py-2.5 font-mono-tabular text-[11px] text-[#AFDDFF]">
          Mainnet Selected: Verified Circle USDC Token ID is{" "}
          {netConfig.usdcAsset.identifier}. Onboarding performs read-only
          Mirror Node queries only and never initiates transactions.
        </div>
      )}

      {/* Wallet Network Mismatch Alert */}
      {walletNetworkMismatch && (
        <OnboardingErrorState
          title="Connected wallet network mismatch"
          message={`Your connected wallet session is on Hedera ${wallets.hedera.network}, while you selected ${netConfig.name}. Switch your wallet network or select the matching Hedera environment above.`}
          onRetry={onOpenWalletDialog}
          retryLabel="Switch / Reconnect Wallet"
        />
      )}

      {/* Account Summary + Balances */}
      {activeAccountId ? (
        <div className="space-y-4">
          <AccountSummary
            title="HEDERA SETTLEMENT ACCOUNT"
            accountIdentifier={activeAccountId}
            walletName={
              mode === "demo"
                ? "Simulated Hedera Wallet"
                : (wallets.hedera.walletName ?? "Hedera Wallet")
            }
            networkName={netConfig.name}
            environment={hederaEnvironment}
            status={mode === "demo" ? "connected" : wallets.hedera.status}
            demo={mode === "demo"}
            verified={wallets.hedera.verifiedOwnership}
            networkMismatch={walletNetworkMismatch}
            explorerUrl={`${netConfig.explorerUrl}/account/${activeAccountId}`}
            onDisconnect={mode === "demo" ? undefined : disconnectHedera}
            metrics={[
              {
                label: "AVAILABLE HBAR",
                value:
                  inspection?.status === "loading"
                    ? "Querying..."
                    : inspection?.hbarBalance !== null &&
                        inspection?.hbarBalance !== undefined
                      ? `${inspection.hbarBalance} HBAR`
                      : "Unavailable",
                muted:
                  inspection?.status !== "ready" ||
                  inspection?.hbarBalance === null,
              },
              {
                label: `USDC (${netConfig.usdcAsset.identifier})`,
                value:
                  inspection?.status === "loading"
                    ? "Querying..."
                    : inspection?.usdcAssociated === false
                      ? "Not Associated"
                      : inspection?.usdcBalance !== null &&
                          inspection?.usdcBalance !== undefined
                        ? `${inspection.usdcBalance} USDC`
                        : "Unavailable",
                accent:
                  inspection?.status === "ready" &&
                  inspection?.usdcAssociated === true,
                muted:
                  inspection?.status !== "ready" ||
                  inspection?.usdcAssociated === false,
              },
              {
                label: "USDC TOKEN ASSOCIATION",
                value:
                  inspection?.status === "loading"
                    ? "Checking..."
                    : inspection?.usdcAssociated === true
                      ? "Associated"
                      : inspection?.usdcAssociated === false
                        ? "Missing Association"
                        : "Unavailable",
                accent: inspection?.usdcAssociated === true,
                muted: inspection?.usdcAssociated !== true,
              },
            ]}
          />

          {/* Mirror Node Status & Actions */}
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-[4px] border border-white/10 bg-black/45 px-4 py-3 text-xs">
            <div className="flex items-center gap-2 text-[var(--axiom-ink-secondary)]">
              {inspection?.status === "loading" ? (
                <>
                  <Loader2 className="h-3.5 w-3.5 animate-spin text-[#AFDDFF]" />
                  <span>Querying Hedera Mirror Node ({netConfig.name})...</span>
                </>
              ) : inspection?.status === "ready" ? (
                <>
                  <CheckCircle2 className="h-3.5 w-3.5 text-[var(--axiom-accent)]" />
                  <span>
                    Mirror Node verified account existence
                    {inspection.associatedTokenCount !== null
                      ? ` · ${inspection.associatedTokenCount} associated HTS token(s)`
                      : ""}
                  </span>
                </>
              ) : (
                <>
                  <AlertTriangle className="h-3.5 w-3.5 text-[var(--axiom-warn)]" />
                  <span>
                    {inspection?.error ??
                      "Account balance could not be verified from Mirror Node."}
                  </span>
                </>
              )}
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() =>
                  onRefreshInspection(activeAccountId, hederaEnvironment)
                }
                disabled={inspection?.status === "loading"}
                className="inline-flex min-h-[34px] items-center gap-1.5 rounded-[3px] border border-white/15 bg-black/60 px-3 font-manrope text-[11px] text-white transition-colors hover:border-[#AFDDFF]/60 hover:text-[#AFDDFF] disabled:opacity-50"
              >
                <RefreshCw
                  className={`h-3 w-3 ${
                    inspection?.status === "loading" ? "animate-spin" : ""
                  }`}
                />
                REFRESH_MIRROR
              </button>

              {mode === "wallet" && !wallets.hedera.verifiedOwnership && (
                <button
                  type="button"
                  onClick={() => void verifyHederaOwnership()}
                  className="inline-flex min-h-[34px] items-center gap-1.5 rounded-[3px] border border-[#AFDDFF]/45 bg-[#AFDDFF]/12 px-3 font-manrope text-[11px] font-medium text-[#AFDDFF] transition-colors hover:bg-[#AFDDFF]/20"
                >
                  <ShieldCheck className="h-3.5 w-3.5" />
                  VERIFY_OWNERSHIP (READ-ONLY)
                </button>
              )}
            </div>
          </div>

          {/* Missing Token Association Explanation */}
          {inspection?.usdcAssociated === false && (
            <div className="rounded-[4px] border border-[var(--axiom-warn)]/45 bg-[var(--axiom-warn-dim)] p-4 text-xs">
              <div className="flex items-center gap-2 font-mono-tabular font-semibold text-[var(--axiom-warn)]">
                <AlertTriangle className="h-4 w-4" />
                MISSING HEDERA TOKEN ASSOCIATION ({netConfig.usdcAsset.identifier})
              </div>
              <p className="mt-1.5 leading-relaxed text-white/85">
                Hedera Token Service (HTS) accounts must explicitly associate a
                token ID before receiving USDC. AXIOM will{" "}
                <strong>never</strong> automatically submit a{" "}
                <code className="font-mono-tabular">
                  TokenAssociateTransaction
                </code>{" "}
                during onboarding. You can continue configuring your workspace
                now and authorize token association explicitly inside your
                Hedera wallet later before executing USDC settlement.
              </p>
            </div>
          )}
        </div>
      ) : (
        <OnboardingErrorState
          title="No Hedera settlement account connected"
          message="Connect a Hedera wallet to configure your settlement account."
          onRetry={onOpenWalletDialog}
          retryLabel="Connect Hedera Wallet"
        />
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
          disabled={!canContinue}
          onClick={onContinue}
          className="inline-flex min-h-[44px] items-center gap-2 rounded-[3px] bg-[#AFDDFF] px-6 font-manrope text-sm font-medium text-black transition-colors hover:bg-[#c8e8ff] disabled:cursor-not-allowed disabled:opacity-40"
        >
          Continue to Unichain (Optional)
          <ArrowRight className="h-4 w-4" />
        </button>
      </div>
    </div>
  );
}
