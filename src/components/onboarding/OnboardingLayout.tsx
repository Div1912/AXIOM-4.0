"use client";

import type { ReactNode } from "react";
import Link from "next/link";
import { motion } from "motion/react";
import { ArrowLeft, ShieldCheck, Wallet } from "lucide-react";
import {
  MorphingNavbar,
  useNavbarScrollState,
} from "@/components/chrome/MorphingNavbar";
import { ConnectionStatus } from "@/components/onboarding/ConnectionStatus";
import { OnboardingSnowBackdrop } from "@/components/onboarding/OnboardingSnowBackdrop";
import { OnboardingStepper } from "@/components/onboarding/OnboardingStepper";
import type {
  ConnectedWallet,
  OnboardingMode,
  OnboardingStep,
} from "@/types/onboarding";

interface OnboardingLayoutProps {
  currentStep: OnboardingStep;
  maxVisitedStep: OnboardingStep;
  mode: OnboardingMode;
  wallets: ConnectedWallet;
  onStepSelect?: (step: OnboardingStep) => void;
  onOpenWalletDialog: () => void;
  onSwitchToWalletMode?: () => void;
  accountChangeNotice?: string | null;
  authNotice?: string | null;
  onDismissAccountChangeNotice?: () => void;
  children: ReactNode;
}

export function OnboardingLayout({
  currentStep,
  maxVisitedStep,
  mode,
  wallets,
  onStepSelect,
  onOpenWalletDialog,
  onSwitchToWalletMode,
  accountChangeNotice,
  authNotice,
  onDismissAccountChangeNotice,
  children,
}: OnboardingLayoutProps) {
  const isScrolled = useNavbarScrollState();

  return (
    <div className="relative flex min-h-screen flex-col bg-transparent text-white">
      <OnboardingSnowBackdrop />

      {/* Morphing Header */}
      <MorphingNavbar
        isScrolled={isScrolled}
        variant="onboarding"
        positioning="sticky"
        zIndexClass="z-30"
      >
        <div className="flex w-full items-center justify-between gap-3">
          <div className="flex items-center gap-3 sm:gap-4">
            <Link
              href="/"
              className={`font-graphik whitespace-nowrap leading-none text-white transition-all hover:opacity-85 ${
                isScrolled ? "text-[16px] sm:text-[17px]" : "text-[19px]"
              }`}
              aria-label="AXIOM overview"
            >
              AXIOM
            </Link>
            <span className="hidden items-center gap-1.5 border-l border-white/15 pl-3.5 font-manrope text-[11px] tracking-wider text-[#AFDDFF]/85 sm:inline-flex">
              ONBOARDING
            </span>
          </div>

          <div className="flex items-center gap-2 sm:gap-2.5">
            {mode === "demo" ? (
              <ConnectionStatus status="connected" demo />
            ) : (
              <button
                type="button"
                onClick={onOpenWalletDialog}
                className={`inline-flex items-center gap-2 bg-[#AFDDFF] px-3 font-manrope text-[12px] font-medium text-black transition-all hover:bg-[#c8e8ff] ${
                  isScrolled
                    ? "min-h-[30px] rounded-full py-1"
                    : "min-h-[34px] rounded-[3px] py-1.5"
                }`}
              >
                <Wallet className="h-3.5 w-3.5 shrink-0" strokeWidth={1.75} />
                {wallets.hedera.connected && wallets.hedera.accountId ? (
                  <span className="font-mono-tabular max-w-[110px] truncate sm:max-w-none">
                    {wallets.hedera.accountId}
                  </span>
                ) : (
                  <span>Wallets</span>
                )}
              </button>
            )}

            <Link
              href="/"
              className={`inline-flex items-center gap-1.5 border border-white/15 bg-black/50 px-3 font-manrope text-[12px] text-white/80 transition-all hover:border-[#AFDDFF]/60 hover:text-[#AFDDFF] ${
                isScrolled
                  ? "min-h-[30px] rounded-full"
                  : "min-h-[34px] rounded-[3px]"
              }`}
            >
              <ArrowLeft className="h-3.5 w-3.5" />
              <span className="hidden sm:inline">Exit</span>
            </Link>
          </div>
        </div>
      </MorphingNavbar>

      {/* Compact Demo Mode Strip */}
      {mode === "demo" && (
        <div className="relative z-10 border-b border-[var(--axiom-warn)]/30 bg-[#0D0F10]/85 backdrop-blur-md">
          <div className="axiom-container flex flex-wrap items-center justify-between gap-2 py-2 text-xs">
            <span className="font-mono-tabular text-[11px] font-medium text-[var(--axiom-warn)]">
              SIMULATED DEMO MODE · No real wallets or transactions
            </span>
            <Link
              href="/app/onboarding?edit=1"
              onClick={(e) => {
                if (onSwitchToWalletMode) {
                  e.preventDefault();
                  onSwitchToWalletMode();
                } else if (onStepSelect) {
                  e.preventDefault();
                  onStepSelect(1);
                }
              }}
              className="font-manrope text-[11px] text-[#AFDDFF] hover:underline"
            >
              Switch to live wallet
            </Link>
          </div>
        </div>
      )}

      {/* Account Switch & Callback Auth Notice */}
      {accountChangeNotice && (
        <div className="relative z-10 border-b border-[var(--axiom-warn)]/45 bg-[#1B1810]/90 backdrop-blur-md">
          <div className="axiom-container flex items-center justify-between gap-3 py-2 text-xs">
            <span className="text-[var(--axiom-warn)]">
              {accountChangeNotice}
            </span>
            {onDismissAccountChangeNotice && (
              <button
                type="button"
                onClick={onDismissAccountChangeNotice}
                className="shrink-0 font-manrope text-[11px] text-[#AFDDFF] underline"
              >
                Dismiss
              </button>
            )}
          </div>
        </div>
      )}
      {authNotice && (
        <div role="alert" className="relative z-10 border-b border-[var(--axiom-warn)]/45 bg-[#1B1810]/90 backdrop-blur-md">
          <div className="axiom-container py-2 text-xs text-[var(--axiom-warn)]">
            {authNotice}
          </div>
        </div>
      )}

      {/* Focused Visual Container */}
      <main id="top" className="relative z-10 flex-1 py-7 sm:py-9 lg:py-10">
        <div className="axiom-container max-w-5xl">
          <OnboardingStepper
            currentStep={currentStep}
            maxVisitedStep={maxVisitedStep}
            onStepSelect={onStepSelect}
          />

          <div className="relative mt-5 rounded-[6px] border border-white/12 bg-[#0B0E11]/72 p-5 backdrop-blur-md shadow-2xl sm:p-7">
            <span
              aria-hidden="true"
              className="pointer-events-none absolute -left-[4px] -top-[4px] hidden h-2 w-2 sm:block"
            >
              <span className="absolute left-0 top-1/2 h-px w-full -translate-y-1/2 bg-[#AFDDFF]/75" />
              <span className="absolute left-1/2 top-0 h-full w-px -translate-x-1/2 bg-[#AFDDFF]/75" />
            </span>
            <span
              aria-hidden="true"
              className="pointer-events-none absolute -bottom-[4px] -right-[4px] hidden h-2 w-2 sm:block"
            >
              <span className="absolute left-0 top-1/2 h-px w-full -translate-y-1/2 bg-[#AFDDFF]/75" />
              <span className="absolute left-1/2 top-0 h-full w-px -translate-x-1/2 bg-[#AFDDFF]/75" />
            </span>

            <motion.div
              key={currentStep}
              initial={{ opacity: 0, y: 6 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{ duration: 0.24, ease: [0.16, 1, 0.3, 1] }}
            >
              {children}
            </motion.div>
          </div>

          <div className="mt-4 flex items-center justify-center gap-2 font-mono-tabular text-[11px] text-[var(--axiom-ink-secondary)]">
            <ShieldCheck className="h-3.5 w-3.5 text-[#AFDDFF]" />
            <span>Non-custodial · Read-only discovery · Zero private keys</span>
          </div>
        </div>
      </main>
    </div>
  );
}
