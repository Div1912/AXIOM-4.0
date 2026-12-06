"use client";

import { useEffect, useState } from "react";
import {
  AlertTriangle,
  ArrowRight,
  CheckCircle2,
  Link2,
  Loader2,
  RefreshCw,
  ShieldCheck,
} from "lucide-react";
import { useWallets } from "@/components/providers/WalletProvider";
import { HederaLogo, HederaMark } from "@/components/icons/BrandMarks";
import { UsdcMark } from "@/components/icons/WalletMarks";
import { AccountSummary } from "@/components/onboarding/AccountSummary";
import { AuthPanel } from "@/components/onboarding/AuthPanel";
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
  onConnectEvm: () => void;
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
  onConnectEvm,
  onBack,
  onContinue,
}: HederaSetupStepProps) {
  const [verifying, setVerifying] = useState(false);
  const [verifyError, setVerifyError] = useState<string | null>(null);
  const {
    auth,
    wallets,
    verifyHederaOwnership,
    disconnectHedera,
    clearHederaError,
  } = useWallets();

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

  const hasHederaError =
    mode === "wallet" &&
    (wallets.hedera.status === "error" ||
      wallets.hedera.status === "rejected" ||
      Boolean(wallets.hedera.error));

  // Genuine workspaces need an authenticated user who has proven ownership of the settlement account.
  const canContinue =
    mode === "demo" ||
    (wallets.hedera.connected &&
      wallets.hedera.status === "connected" &&
      Boolean(wallets.hedera.accountId) &&
      !walletNetworkMismatch &&
      !hasHederaError &&
      Boolean(auth.session) &&
      wallets.hedera.verifiedOwnership);

  const continueBlockers: string[] = [];
  if (mode === "wallet") {
    if (!wallets.hedera.connected || wallets.hedera.status !== "connected" || !wallets.hedera.accountId) {
      continueBlockers.push("Connect a Hedera settlement wallet.");
    } else if (walletNetworkMismatch) {
      continueBlockers.push(`Switch your wallet session to ${netConfig.name}.`);
    }
    if (!auth.session) {
      continueBlockers.push(
        auth.status === "unavailable"
          ? (auth.message ?? "Sign-in is not configured.")
          : "Sign in above with an EVM wallet or email link."
      );
    } else if (!wallets.hedera.verifiedOwnership) {
      continueBlockers.push("Verify ownership of the connected Hedera account.");
    }
  }

  async function handleVerify() {
    setVerifying(true);
    setVerifyError(null);
    const res = await verifyHederaOwnership();
    setVerifyError(res.verified ? null : (res.error ?? "Verification failed."));
    setVerifying(false);
  }

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <span className="font-manrope text-xs text-[#AFDDFF]">
            [ 03 // HEDERA_SETTLEMENT ]
          </span>
          <h1 className="mt-1.5 font-graphik text-2xl leading-tight tracking-tight text-white sm:text-3xl">
            Configure your settlement account.
          </h1>
        </div>
        <HederaLogo className="h-5 w-auto text-white/80" />
      </div>

      {/* Environment Pills */}
      <NetworkSelector
        label="Hedera Environment"
        value={hederaEnvironment}
        options={[
          {
            value: "testnet",
            config: HEDERA_NETWORKS.testnet,
            badge: "TESTNET",
          },
          {
            value: "mainnet",
            config: HEDERA_NETWORKS.mainnet,
            badge: "MAINNET",
          },
        ]}
        onChange={onEnvironmentChange}
      />

      {wallets.hedera.error && (
        <OnboardingErrorState
          title={
            wallets.hedera.status === "rejected"
              ? "Hedera connection declined"
              : "Hedera connection failed"
          }
          message={wallets.hedera.error}
          onRetry={onOpenWalletDialog}
          retryLabel="Reconnect Hedera"
          onDismiss={clearHederaError}
        />
      )}

      {walletNetworkMismatch && (
        <OnboardingErrorState
          title="Wallet network mismatch"
          message={`Connected session is on ${wallets.hedera.network}; selected ${netConfig.name}.`}
          onRetry={onOpenWalletDialog}
          retryLabel="Switch Wallet"
        />
      )}

      {activeAccountId ? (
        <div className="space-y-3.5">
          <AccountSummary
            title="SETTLEMENT ACCOUNT"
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
          />

          {/* Visual 3-Tile Asset Telemetry */}
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
            <div className="flex items-center gap-3 rounded-[4px] border border-white/12 bg-black/50 p-3.5">
              <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-[3px] border border-white/15 bg-black/60 text-white">
                <HederaMark className="h-5 w-5" />
              </span>
              <div className="min-w-0">
                <div className="font-mono-tabular text-[10px] text-[var(--axiom-ink-secondary)]">
                  HBAR BALANCE
                </div>
                <div className="font-mono-tabular text-sm font-bold text-white">
                  {inspection?.status === "loading"
                    ? "Querying..."
                    : inspection?.hbarBalance !== null &&
                        inspection?.hbarBalance !== undefined
                      ? `${inspection.hbarBalance} HBAR`
                      : "Unavailable"}
                </div>
              </div>
            </div>

            <div className="flex items-center gap-3 rounded-[4px] border border-white/12 bg-black/50 p-3.5">
              <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-[3px] border border-white/15 bg-black/60">
                <UsdcMark className="h-6 w-6" />
              </span>
              <div className="min-w-0">
                <div className="font-mono-tabular text-[10px] text-[var(--axiom-ink-secondary)]">
                  USDC ({netConfig.usdcAsset.identifier})
                </div>
                <div className="font-mono-tabular text-sm font-bold text-white">
                  {inspection?.status === "loading"
                    ? "Querying..."
                    : inspection?.usdcAssociated === false
                      ? "Not Associated"
                      : inspection?.usdcBalance !== null &&
                          inspection?.usdcBalance !== undefined
                        ? `${inspection.usdcBalance} USDC`
                        : "Unavailable"}
                </div>
              </div>
            </div>

            <div className="flex items-center gap-3 rounded-[4px] border border-white/12 bg-black/50 p-3.5">
              <span
                className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-[3px] border ${
                  inspection?.usdcAssociated === true
                    ? "border-[var(--axiom-accent-border)] bg-[var(--axiom-accent-dim)] text-[var(--axiom-accent)]"
                    : inspection?.usdcAssociated === false
                      ? "border-[var(--axiom-warn)]/45 bg-[var(--axiom-warn-dim)] text-[var(--axiom-warn)]"
                      : "border-white/15 bg-black/60 text-white/60"
                }`}
              >
                {inspection?.usdcAssociated === true ? (
                  <CheckCircle2 className="h-4 w-4" />
                ) : inspection?.usdcAssociated === false ? (
                  <AlertTriangle className="h-4 w-4" />
                ) : (
                  <Link2 className="h-4 w-4" />
                )}
              </span>
              <div className="min-w-0">
                <div className="font-mono-tabular text-[10px] text-[var(--axiom-ink-secondary)]">
                  HTS ASSOCIATION
                </div>
                <div className="font-mono-tabular text-sm font-bold text-white">
                  {inspection?.status === "loading"
                    ? "Checking..."
                    : inspection?.usdcAssociated === true
                      ? "Associated"
                      : inspection?.usdcAssociated === false
                        ? "Missing (Manual Tx)"
                        : "Unavailable"}
                </div>
              </div>
            </div>
          </div>

          {mode === "wallet" && <AuthPanel onConnectEvm={onConnectEvm} />}

          {/* Compact Action + Status Strip */}
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-[4px] border border-white/10 bg-black/45 px-3.5 py-2.5 text-xs">
            <div className="flex items-center gap-2 text-[var(--axiom-ink-secondary)]">
              {inspection?.status === "loading" ? (
                <>
                  <Loader2 className="h-3.5 w-3.5 animate-spin text-[#AFDDFF]" />
                  <span>Querying Mirror Node...</span>
                </>
              ) : verifyError || inspection?.error ? (
                <span className="text-[var(--axiom-warn)]">
                  {verifyError ?? inspection?.error}
                </span>
              ) : mode === "wallet" && auth.session && !wallets.hedera.verifiedOwnership ? (
                <span>Verify wallet ownership.</span>
              ) : (
                <span>
                  {hederaEnvironment === "testnet"
                    ? "Testnet assets only (not Mainnet USDC) · Zero auto-transactions"
                    : "Verified Circle USDC Mainnet · Read-only check"}
                </span>
              )}
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() =>
                  onRefreshInspection(activeAccountId, hederaEnvironment)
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

              {mode === "wallet" && auth.session && !wallets.hedera.verifiedOwnership && (
                <button
                  type="button"
                  disabled={verifying}
                  onClick={() => void handleVerify()}
                  className="inline-flex min-h-[32px] items-center gap-1.5 rounded-[3px] border border-[#AFDDFF]/45 bg-[#AFDDFF]/12 px-2.5 font-manrope text-[11px] font-medium text-[#AFDDFF] hover:bg-[#AFDDFF]/20 disabled:opacity-50"
                >
                  {verifying ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <ShieldCheck className="h-3.5 w-3.5" />}
                  Verify Ownership
                </button>
              )}
            </div>
          </div>
        </div>
      ) : (
        <OnboardingErrorState
          title="No Hedera account connected"
          message="Connect a Hedera wallet to continue."
          onRetry={onOpenWalletDialog}
          retryLabel="Connect Hedera Wallet"
        />
      )}

      {mode === "wallet" && continueBlockers.length > 0 && (
        <div
          role="status"
          className="rounded-[4px] border border-[var(--axiom-warn)]/35 bg-[var(--axiom-warn-dim)] px-3.5 py-2.5 text-xs text-white/85"
        >
          <span className="font-mono-tabular text-[11px] uppercase tracking-wider text-[var(--axiom-warn)]">
            Required to continue:{" "}
          </span>
          <span>{continueBlockers.join(" · ")}</span>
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
          disabled={!canContinue}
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
