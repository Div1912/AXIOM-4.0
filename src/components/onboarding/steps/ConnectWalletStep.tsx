"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import {
  ArrowRight,
  CheckCircle2,
  Loader2,
  ShieldAlert,
  ShieldCheck,
  Wallet,
} from "lucide-react";
import { HederaLogo } from "@/components/icons/BrandMarks";
import { useWallets } from "@/components/providers/WalletProvider";
import { HEDERA_NETWORKS } from "@/lib/networks";
import type {
  HederaAccountInspection,
  HederaEnvironment,
  OnboardingMode,
} from "@/types/onboarding";

interface ConnectWalletStepProps {
  mode: OnboardingMode;
  hederaEnvironment: HederaEnvironment;
  inspection: HederaAccountInspection | null;
  manualHold?: boolean;
  onRefreshInspection: (accountId: string, env: HederaEnvironment) => void;
  onOpenWalletDialog: (tab?: "hedera" | "evm") => void;
  onSwitchToDemo: () => void;
  onClearHold?: () => void;
  onContinue: () => void;
}

export function ConnectWalletStep({
  mode,
  hederaEnvironment,
  inspection,
  manualHold = false,
  onRefreshInspection,
  onOpenWalletDialog,
  onSwitchToDemo,
  onClearHold,
  onContinue,
}: ConnectWalletStepProps) {
  const [verifying, setVerifying] = useState(false);
  const [verifyErrorState, setVerifyErrorState] = useState<{
    key: string | null;
    message: string;
  } | null>(null);
  const autoAttemptedKeyRef = useRef<string | null>(null);
  const verifyAbortRef = useRef<AbortController | null>(null);
  const inFlightRef = useRef(false);

  const {
    auth,
    wallets,
    hederaExtensions,
    isDiscoveringWallets,
    connectHederaWithExtension,
    verifyHederaOwnership,
    disconnectHedera,
    clearHederaError,
  } = useWallets();

  const netConfig = HEDERA_NETWORKS[hederaEnvironment];
  const connected = mode === "wallet" && wallets.hedera.connected && Boolean(wallets.hedera.accountId);
  const verified =
    mode === "wallet" &&
    connected &&
    auth.status === "authenticated" &&
    wallets.hedera.verifiedOwnership;
  const walletKey =
    connected && wallets.hedera.accountId
      ? `${wallets.hedera.network ?? hederaEnvironment}:${wallets.hedera.accountId}`
      : null;
  const verifyError =
    !verified && verifyErrorState && verifyErrorState.key === walletKey
      ? verifyErrorState.message
      : null;

  const runVerification = useCallback(async () => {
    if (inFlightRef.current) return;
    verifyAbortRef.current?.abort();
    const controller = new AbortController();
    verifyAbortRef.current = controller;
    inFlightRef.current = true;
    setVerifying(true);
    setVerifyErrorState(null);
    clearHederaError();

    try {
      const res = await verifyHederaOwnership(controller.signal);
      if (!controller.signal.aborted && !res.verified) {
        setVerifyErrorState({
          key: walletKey,
          message: res.error ?? "Ownership signature could not be verified.",
        });
      }
    } catch (err) {
      if (!controller.signal.aborted) {
        setVerifyErrorState({
          key: walletKey,
          message:
            err instanceof Error ? err.message : "Unable to verify Hedera ownership.",
        });
      }
    } finally {
      inFlightRef.current = false;
      if (verifyAbortRef.current === controller) {
        verifyAbortRef.current = null;
      }
      setVerifying(false);
    }
  }, [clearHederaError, verifyHederaOwnership, walletKey]);

  useEffect(() => {
    return () => {
      verifyAbortRef.current?.abort();
    };
  }, []);

  // Silently inspect connected Hedera account in background once authenticated + verified.
  useEffect(() => {
    if (!verified || !wallets.hedera.accountId) return;
    const effectiveNet = wallets.hedera.network ?? hederaEnvironment;
    if (
      inspection &&
      inspection.accountId === wallets.hedera.accountId &&
      inspection.network === effectiveNet
    ) {
      return;
    }
    onRefreshInspection(wallets.hedera.accountId, effectiveNet);
  }, [
    hederaEnvironment,
    inspection,
    onRefreshInspection,
    verified,
    wallets.hedera.accountId,
    wallets.hedera.network,
  ]);

  // Automatic verification -> automatic authenticated session -> automatic advancement to workspace setup.
  useEffect(() => {
    if (mode !== "wallet") return;

    if (!walletKey) {
      autoAttemptedKeyRef.current = null;
      return;
    }

    if (auth.status === "loading" || auth.status === "authenticating") {
      return;
    }

    if (verified) {
      if (!manualHold) {
        onContinue();
      }
      return;
    }

    if (!inFlightRef.current && autoAttemptedKeyRef.current !== walletKey) {
      autoAttemptedKeyRef.current = walletKey;
      queueMicrotask(() => {
        void runVerification();
      });
    }
  }, [auth.status, manualHold, mode, onContinue, runVerification, verified, walletKey]);

  async function handlePrimaryConnect() {
    onClearHold?.();
    setVerifyErrorState(null);
    clearHederaError();

    if (verified) {
      onContinue();
      return;
    }

    if (connected) {
      await runVerification();
      return;
    }

    if (hederaExtensions.length === 1) {
      const ext = hederaExtensions[0];
      await connectHederaWithExtension(ext.id, ext.name, hederaEnvironment);
      return;
    }

    onOpenWalletDialog("hedera");
  }

  function handleCancelVerification() {
    verifyAbortRef.current?.abort();
    setVerifyErrorState({ key: walletKey, message: "Signature request cancelled." });
  }

  async function handleDisconnect() {
    verifyAbortRef.current?.abort();
    autoAttemptedKeyRef.current = null;
    setVerifyErrorState(null);
    clearHederaError();
    onClearHold?.();
    await disconnectHedera();
  }

  const actionableError = verifyError ?? wallets.hedera.error;
  const isConnecting = wallets.hedera.status === "connecting";
  const isCheckingSession = connected && !verified && auth.status === "loading" && !verifying;
  const isBusy = isConnecting || isCheckingSession || verifying;

  let statusHeadline = "Connect your Hedera wallet.";
  let statusCopy =
    "Connect once and confirm ownership in your wallet to create an authenticated session.";

  if (isConnecting) {
    statusHeadline = "Waiting for wallet connection.";
    statusCopy = "Approve the connection request in your Hedera wallet.";
  } else if (isCheckingSession) {
    statusHeadline = "Restoring authenticated session.";
    statusCopy = `Verifying active session for ${wallets.hedera.accountId}.`;
  } else if (verifying) {
    statusHeadline = "Confirm ownership signature.";
    statusCopy = `Sign the non-transactional challenge in ${
      wallets.hedera.walletName ?? "your Hedera wallet"
    } to unlock workspace setup.`;
  } else if (verified) {
    statusHeadline = manualHold
      ? "Hedera wallet verified."
      : "Authenticated. Opening workspace setup.";
    statusCopy = `${wallets.hedera.accountId} verified on ${netConfig.name}.`;
  }

  return (
    <div className="space-y-7 py-2 sm:py-4">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="max-w-xl">
          <h1 className="font-graphik text-balance text-2xl leading-tight tracking-tight text-white sm:text-3xl">
            {statusHeadline}
          </h1>
          <p className="mt-2 font-manrope text-sm leading-relaxed text-[var(--axiom-ink-secondary)]">
            {statusCopy}
          </p>
        </div>

        <div className="inline-flex items-center gap-2 rounded-[4px] border border-white/12 bg-black/50 px-3 py-1.5">
          <HederaLogo className="h-3.5 w-auto text-white" />
          <span className="font-mono-tabular text-[11px] text-[#AFDDFF]">
            {netConfig.name}
          </span>
        </div>
      </div>

      {/* Focused Single-Action Surface */}
      <div className="rounded-[6px] border border-white/12 bg-black/45 p-5 sm:p-6">
        {isBusy ? (
          <div className="flex flex-col items-start justify-between gap-4 sm:flex-row sm:items-center">
            <div className="flex items-center gap-3">
              <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-[4px] border border-[#AFDDFF]/35 bg-[#AFDDFF]/10 text-[#AFDDFF]">
                <Loader2 className="h-5 w-5 animate-spin" />
              </span>
              <div>
                <div className="font-manrope text-sm font-medium text-white">
                  {isConnecting
                    ? "Connecting wallet..."
                    : isCheckingSession
                      ? "Checking existing session..."
                      : "Waiting for wallet signature..."}
                </div>
                <div className="mt-0.5 font-mono-tabular text-xs text-[var(--axiom-ink-secondary)]">
                  {wallets.hedera.accountId
                    ? `${wallets.hedera.accountId} · ${netConfig.name}`
                    : `${netConfig.name} · Non-custodial`}
                </div>
              </div>
            </div>

            {verifying ? (
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={handleCancelVerification}
                  className="inline-flex min-h-[38px] items-center rounded-[3px] border border-white/15 bg-black/60 px-3.5 font-manrope text-xs text-white/85 transition-colors hover:border-white/35 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#AFDDFF]"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  onClick={() => void handleDisconnect()}
                  className="inline-flex min-h-[38px] items-center rounded-[3px] border border-white/15 bg-black/60 px-3.5 font-manrope text-xs text-white/70 transition-colors hover:border-[var(--axiom-danger)]/60 hover:text-[var(--axiom-danger)] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#AFDDFF]"
                >
                  Disconnect
                </button>
              </div>
            ) : null}
          </div>
        ) : verified ? (
          <div className="flex flex-col items-start justify-between gap-4 sm:flex-row sm:items-center">
            <div className="flex items-center gap-3">
              <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-[4px] border border-[var(--axiom-accent-border)] bg-[var(--axiom-accent-dim)] text-[var(--axiom-accent)]">
                <CheckCircle2 className="h-5 w-5" />
              </span>
              <div>
                <div className="font-mono-tabular text-sm font-semibold text-white">
                  {wallets.hedera.accountId}
                </div>
                <div className="mt-0.5 font-manrope text-xs text-[var(--axiom-ink-secondary)]">
                  {wallets.hedera.walletName ?? "Hedera Wallet"} · Ownership verified
                </div>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2.5">
              <button
                type="button"
                onClick={() => void handleDisconnect()}
                className="inline-flex min-h-[40px] items-center rounded-[3px] border border-white/15 bg-black/55 px-4 font-manrope text-xs font-medium text-white/80 transition-colors hover:border-white/35 hover:text-white focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#AFDDFF]"
              >
                Disconnect
              </button>
              <button
                type="button"
                onClick={() => {
                  onClearHold?.();
                  onContinue();
                }}
                className="inline-flex min-h-[40px] items-center gap-2 rounded-[3px] bg-[#AFDDFF] px-5 font-manrope text-sm font-medium text-black transition-colors hover:bg-[#c8e8ff] active:scale-[0.99] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#AFDDFF]"
              >
                <span>Continue</span>
                <ArrowRight className="h-4 w-4" />
              </button>
            </div>
          </div>
        ) : (
          <div className="flex flex-col items-start justify-between gap-5 sm:flex-row sm:items-center">
            <div className="flex items-center gap-3.5">
              <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-[4px] border border-white/15 bg-black/60 text-[#AFDDFF]">
                <Wallet className="h-5 w-5" strokeWidth={1.75} />
              </span>
              <div>
                <div className="font-manrope text-sm font-medium text-white">
                  {connected
                    ? `${wallets.hedera.accountId} connected`
                    : isDiscoveringWallets
                      ? "Scanning Hedera wallets..."
                      : hederaExtensions.length === 1
                        ? `${hederaExtensions[0].name ?? "Hedera Wallet"} ready`
                        : "Non-custodial Hedera wallet"}
                </div>
                <div className="mt-0.5 font-manrope text-xs text-[var(--axiom-ink-secondary)]">
                  Zero automatic transactions · Signature authorizes session only
                </div>
              </div>
            </div>

            <div className="flex w-full flex-wrap items-center gap-2.5 sm:w-auto">
              {connected && (
                <button
                  type="button"
                  onClick={() => void handleDisconnect()}
                  className="inline-flex min-h-[44px] items-center rounded-[3px] border border-white/15 bg-black/55 px-4 font-manrope text-xs font-medium text-white/80 transition-colors hover:border-white/35 hover:text-white focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#AFDDFF]"
                >
                  Switch Wallet
                </button>
              )}
              <button
                type="button"
                onClick={() => void handlePrimaryConnect()}
                className="inline-flex min-h-[44px] flex-1 items-center justify-center gap-2 rounded-[3px] bg-[#AFDDFF] px-6 font-manrope text-sm font-medium text-black transition-colors hover:bg-[#c8e8ff] active:scale-[0.99] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#AFDDFF] sm:flex-initial"
              >
                <Wallet className="h-4 w-4" strokeWidth={1.8} />
                <span>{connected ? "Retry Verification" : "Connect Wallet"}</span>
              </button>
            </div>
          </div>
        )}
      </div>

      {/* Actionable Error Only When Intervention Is Needed */}
      {actionableError && !isBusy && (
        <div
          role="alert"
          className="flex flex-wrap items-center justify-between gap-3 rounded-[4px] border border-[var(--axiom-warn)]/45 bg-[var(--axiom-warn-dim)] px-4 py-3 text-xs"
        >
          <div className="flex items-center gap-2.5 text-white">
            <ShieldAlert className="h-4 w-4 shrink-0 text-[var(--axiom-warn)]" />
            <span>{actionableError}</span>
          </div>
          {!connected && (
            <button
              type="button"
              onClick={() => onOpenWalletDialog("hedera")}
              className="rounded-[3px] border border-white/20 bg-black/60 px-3 py-1.5 font-manrope text-[11px] font-medium text-white hover:border-[#AFDDFF]/60"
            >
              Choose Provider
            </button>
          )}
        </div>
      )}

      {/* Minimal Secondary Options */}
      <div className="flex flex-wrap items-center justify-between gap-3 border-t border-white/10 pt-4 text-xs text-[var(--axiom-ink-secondary)]">
        <div className="flex items-center gap-2">
          <ShieldCheck className="h-3.5 w-3.5 text-[#AFDDFF]" />
          <span>EVM / Unichain wallets and token setup are requested later only if needed.</span>
        </div>

        <div className="flex flex-wrap items-center gap-4">
          {!connected && (
            <button
              type="button"
              onClick={() => onOpenWalletDialog("hedera")}
              className="font-manrope text-xs text-white/80 underline-offset-4 transition-colors hover:text-[#AFDDFF] hover:underline focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#AFDDFF]"
            >
              Choose wallet provider
            </button>
          )}
          <button
            type="button"
            onClick={onSwitchToDemo}
            className="font-manrope text-xs text-[#AFDDFF] underline-offset-4 transition-colors hover:underline focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#AFDDFF]"
          >
            Try demo workspace
          </button>
        </div>
      </div>
    </div>
  );
}
