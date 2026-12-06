"use client";

import { useEffect, useState } from "react";
import {
  ArrowRight,
  CheckCircle2,
  Link2,
  Loader2,
  Play,
  RefreshCw,
  ShieldCheck,
  Wallet,
} from "lucide-react";
import { useWallets } from "@/components/providers/WalletProvider";
import { HederaLogo, HederaMark } from "@/components/icons/BrandMarks";
import { UsdcMark } from "@/components/icons/WalletMarks";
import { AccountSummary } from "@/components/onboarding/AccountSummary";
import { AuthPanel } from "@/components/onboarding/AuthPanel";
import { OnboardingErrorState } from "@/components/onboarding/OnboardingErrorState";
import { formatShortAddress, HEDERA_NETWORKS } from "@/lib/networks";
import type {
  HederaAccountInspection,
  HederaEnvironment,
  OnboardingMode,
} from "@/types/onboarding";

interface ConnectWalletStepProps {
  mode: OnboardingMode;
  hederaEnvironment: HederaEnvironment;
  inspection: HederaAccountInspection | null;
  onRefreshInspection: (accountId: string, env: HederaEnvironment) => void;
  onOpenWalletDialog: (tab?: "hedera" | "evm") => void;
  onSwitchToDemo: () => void;
  onContinue: () => void;
}

export function ConnectWalletStep({
  mode,
  hederaEnvironment,
  inspection,
  onRefreshInspection,
  onOpenWalletDialog,
  onSwitchToDemo,
  onContinue,
}: ConnectWalletStepProps) {
  const [verifying, setVerifying] = useState(false);
  const [verifyError, setVerifyError] = useState<string | null>(null);
  const {
    auth,
    wallets,
    verifyHederaOwnership,
    disconnectHedera,
    clearHederaError,
    walletConnectConfigured,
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

  // Security invariants remain mandatory for non-demo workspaces: active Hedera session,
  // verified Supabase session, and cryptographic proof of account ownership.
  const canContinue =
    mode === "demo" ||
    (wallets.hedera.connected &&
      wallets.hedera.status === "connected" &&
      Boolean(wallets.hedera.accountId) &&
      !walletNetworkMismatch &&
      !hasHederaError &&
      Boolean(auth.session) &&
      wallets.hedera.verifiedOwnership);

  const blockers: string[] = [];
  if (mode === "wallet") {
    if (!wallets.hedera.connected || wallets.hedera.status !== "connected" || !wallets.hedera.accountId) {
      blockers.push("Connect your Hedera wallet.");
    } else if (walletNetworkMismatch) {
      blockers.push(`Switch your wallet session to ${netConfig.name}.`);
    }
    if (!auth.session) {
      blockers.push(
        auth.status === "unavailable"
          ? (auth.message ?? "Sign-in is not configured.")
          : "Sign in with an EVM wallet or email link."
      );
    } else if (wallets.hedera.connected && !wallets.hedera.verifiedOwnership) {
      blockers.push("Verify ownership of the connected Hedera account.");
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
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <span className="font-manrope text-xs text-[#AFDDFF]">
            [ 01 // CONNECT_WALLET ]
          </span>
          <h1 className="mt-1.5 font-graphik text-2xl leading-tight tracking-tight text-white sm:text-3xl">
            Connect your Hedera wallet.
          </h1>
        </div>

        <div className="inline-flex items-center gap-2 rounded-[4px] border border-[#AFDDFF]/35 bg-black/55 px-3 py-1.5 text-xs">
          <HederaLogo className="h-3.5 w-auto text-white" />
          <span className="font-mono-tabular text-[11px] text-[#AFDDFF]">
            {netConfig.name} · {netConfig.usdcAsset.identifier}
          </span>
        </div>
      </div>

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

      {walletNetworkMismatch && (
        <OnboardingErrorState
          title="Wallet network mismatch"
          message={`Connected session is on ${wallets.hedera.network}; AXIOM onboarding defaults to ${netConfig.name}. Switch in HashPack or configure Mainnet later in Settings.`}
          onRetry={() => onOpenWalletDialog("hedera")}
          retryLabel="Switch Wallet"
        />
      )}

      {activeAccountId ? (
        <div className="space-y-3.5">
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
          />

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
                    : "border-white/15 bg-black/60 text-white/60"
                }`}
              >
                {inspection?.usdcAssociated === true ? (
                  <CheckCircle2 className="h-4 w-4" />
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
                        ? "Not Required Yet"
                        : "Unavailable"}
                </div>
              </div>
            </div>
          </div>

          {mode === "wallet" && (
            <AuthPanel onConnectEvm={() => onOpenWalletDialog("evm")} />
          )}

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
              ) : (
                <span>
                  {wallets.evm.connected && wallets.evm.address
                    ? `Optional EVM connected: ${formatShortAddress(wallets.evm.address, 6, 4)} · Advanced settings available after launch`
                    : "Read-only inspection · EVM / Unichain & token setup optional until needed"}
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
                  {verifying ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <ShieldCheck className="h-3.5 w-3.5" />
                  )}
                  Verify Ownership
                </button>
              )}
            </div>
          </div>
        </div>
      ) : (
        <div className="space-y-4 rounded-[4px] border border-white/12 bg-black/50 p-5">
          <div className="flex flex-wrap items-center justify-between gap-4">
            <div className="space-y-1">
              <div className="font-manrope text-sm font-medium text-white">
                Pair HashPack, Kabila, or Hedera WalletConnect
              </div>
              <div className="text-xs text-[var(--axiom-ink-secondary)]">
                {walletConnectConfigured
                  ? "Balances and USDC association load automatically on Hedera Testnet."
                  : "Browser extensions or simulated Demo Mode available. Set NEXT_PUBLIC_WALLETCONNECT_PROJECT_ID for WalletConnect QR pairing."}
              </div>
            </div>

            <button
              type="button"
              onClick={() => onOpenWalletDialog("hedera")}
              className="inline-flex min-h-[42px] items-center gap-2 rounded-[3px] bg-[#AFDDFF] px-5 font-manrope text-xs font-medium text-black transition-colors hover:bg-[#c8e8ff]"
            >
              <Wallet className="h-4 w-4" />
              Connect Hedera Wallet
            </button>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-3 border-t border-white/10 pt-3.5 text-xs">
            <button
              type="button"
              onClick={() => onOpenWalletDialog("evm")}
              className="font-manrope text-xs text-[#AFDDFF] hover:underline"
            >
              {wallets.evm.connected && wallets.evm.address
                ? `EVM wallet connected (${formatShortAddress(wallets.evm.address, 6, 4)})`
                : "Optional: Connect EVM / Unichain wallet"}
            </button>

            <button
              type="button"
              onClick={onSwitchToDemo}
              className="inline-flex min-h-[32px] items-center gap-1.5 rounded-[3px] border border-white/15 bg-black/60 px-3 font-manrope text-xs text-white/85 hover:border-[#AFDDFF]/60 hover:text-[#AFDDFF]"
            >
              <Play className="h-3 w-3" />
              Explore Demo
            </button>
          </div>
        </div>
      )}

      {mode === "wallet" && blockers.length > 0 && (
        <div
          role="status"
          className="rounded-[4px] border border-[var(--axiom-warn)]/35 bg-[var(--axiom-warn-dim)] px-3.5 py-2.5 text-xs text-white/85"
        >
          <span className="font-mono-tabular text-[11px] uppercase tracking-wider text-[var(--axiom-warn)]">
            Required to continue:{" "}
          </span>
          <span>{blockers.join(" · ")}</span>
        </div>
      )}

      <div className="flex flex-wrap items-center justify-end gap-3 border-t border-white/10 pt-5">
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
