"use client";

import type { ReactNode } from "react";
import Link from "next/link";
import { motion } from "motion/react";
import { ArrowLeft, ShieldCheck, Wallet } from "lucide-react";
import { ConnectionStatus } from "@/components/onboarding/ConnectionStatus";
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
  accountChangeNotice?: string | null;
  onDismissAccountChangeNotice?: () => void;
  children: ReactNode;
}

const HAIRLINE_COLS = ["12.6%", "37.5%", "61.9%", "86.2%"];

export function OnboardingLayout({
  currentStep,
  maxVisitedStep,
  mode,
  wallets,
  onStepSelect,
  onOpenWalletDialog,
  accountChangeNotice,
  onDismissAccountChangeNotice,
  children,
}: OnboardingLayoutProps) {
  return (
    <div className="relative flex min-h-screen flex-col bg-transparent text-white">
      {/* Subtle architectural vertical hairlines matching HeroSection */}
      <div
        aria-hidden="true"
        className="pointer-events-none fixed inset-0 z-0 hidden lg:block"
      >
        {HAIRLINE_COLS.map((left) => (
          <div
            key={left}
            className="absolute top-0 h-full w-px bg-white/[0.04]"
            style={{ left }}
          />
        ))}
      </div>

      {/* Landing-Matched Header */}
      <header className="sticky top-0 z-30 w-full border-b border-white/10 bg-black/75 backdrop-blur-md">
        <div className="flex w-full items-center justify-between gap-4 px-5 py-4 md:px-[35px] md:py-[18px]">
          <div className="flex items-center gap-5 xl:gap-8">
            <Link
              href="/"
              className="font-graphik whitespace-nowrap text-[18px] leading-[21px] text-white transition-opacity hover:opacity-85 md:text-[21px]"
              aria-label="AXIOM overview"
            >
              AXIOM
            </Link>
            <span className="hidden items-center gap-1.5 border-l border-white/15 pl-5 font-manrope text-[12px] tracking-wide text-[#AFDDFF]/85 sm:inline-flex">
              <span>01.</span>
              <span className="text-white/90">TREASURY_ONBOARDING</span>
            </span>
          </div>

          <div className="flex items-center gap-3">
            <span className="hidden font-manrope text-[12px] text-white/75 md:inline">
              HEDERA // UNICHAIN
            </span>

            {mode === "demo" ? (
              <ConnectionStatus status="connected" demo />
            ) : (
              <button
                type="button"
                onClick={onOpenWalletDialog}
                className="inline-flex min-h-[34px] items-center gap-2 rounded-[3px] bg-[#AFDDFF] px-3 py-1.5 font-manrope text-[12px] font-medium text-black transition-colors hover:bg-[#c8e8ff]"
              >
                <Wallet className="h-3.5 w-3.5 shrink-0" strokeWidth={1.75} />
                {wallets.hedera.connected && wallets.hedera.accountId ? (
                  <span className="font-mono-tabular">
                    {wallets.hedera.accountId}
                  </span>
                ) : (
                  <span>CONNECT_WALLET</span>
                )}
              </button>
            )}

            <Link
              href="/"
              className="inline-flex min-h-[34px] items-center gap-1.5 rounded-[3px] border border-white/15 bg-black/50 px-3 font-manrope text-[12px] text-white/80 transition-colors hover:border-[#AFDDFF]/60 hover:text-[#AFDDFF]"
            >
              <ArrowLeft className="h-3.5 w-3.5" />
              <span className="hidden sm:inline">EXIT</span>
            </Link>
          </div>
        </div>
      </header>

      {/* Persistent Demo Disclosure Strip */}
      {mode === "demo" && (
        <div className="relative z-10 border-b border-[var(--axiom-warn)]/35 bg-black/75 backdrop-blur-md">
          <div className="axiom-container flex flex-wrap items-center justify-between gap-2 py-2.5 text-xs">
            <span className="font-mono-tabular font-semibold text-[var(--axiom-warn)]">
              [ SIMULATED_DEMO_MODE ] // Zero real wallets, private keys, or
              live blockchain transactions are active.
            </span>
            <Link
              href="/app/onboarding?edit=1"
              onClick={(e) => {
                if (onStepSelect) {
                  e.preventDefault();
                  onStepSelect(1);
                }
              }}
              className="font-manrope text-[12px] text-[#AFDDFF] hover:underline"
            >
              SWITCH_TO_LIVE_WALLET
            </Link>
          </div>
        </div>
      )}

      {/* Account Switch Protection Banner */}
      {accountChangeNotice && (
        <div className="relative z-10 border-b border-[var(--axiom-warn)]/45 bg-[#1B1810]/90 backdrop-blur-md">
          <div className="axiom-container flex items-center justify-between gap-3 py-2.5 text-xs">
            <span className="text-[var(--axiom-warn)]">
              {accountChangeNotice}
            </span>
            {onDismissAccountChangeNotice && (
              <button
                type="button"
                onClick={onDismissAccountChangeNotice}
                className="shrink-0 font-manrope text-[11px] text-[#AFDDFF] underline"
              >
                ACKNOWLEDGE
              </button>
            )}
          </div>
        </div>
      )}

      {/* Main Focused Glass Workspace */}
      <main id="top" className="relative z-10 flex-1 py-8 sm:py-10 lg:py-12">
        <div className="axiom-container max-w-5xl">
          <OnboardingStepper
            currentStep={currentStep}
            maxVisitedStep={maxVisitedStep}
            onStepSelect={onStepSelect}
          />

          <div className="relative mt-6 rounded-[6px] border border-white/15 bg-[#0D0F10]/78 p-5 backdrop-blur-xl shadow-2xl sm:p-8">
            {/* Subtle corner crosshairs echoing Hero Grid */}
            <span
              aria-hidden="true"
              className="pointer-events-none absolute -left-[5px] -top-[5px] hidden h-2.5 w-2.5 sm:block"
            >
              <span className="absolute left-0 top-1/2 h-px w-full -translate-y-1/2 bg-[#AFDDFF]/70" />
              <span className="absolute left-1/2 top-0 h-full w-px -translate-x-1/2 bg-[#AFDDFF]/70" />
            </span>
            <span
              aria-hidden="true"
              className="pointer-events-none absolute -bottom-[5px] -right-[5px] hidden h-2.5 w-2.5 sm:block"
            >
              <span className="absolute left-0 top-1/2 h-px w-full -translate-y-1/2 bg-[#AFDDFF]/70" />
              <span className="absolute left-1/2 top-0 h-full w-px -translate-x-1/2 bg-[#AFDDFF]/70" />
            </span>

            <motion.div
              key={currentStep}
              initial={{ opacity: 0, y: 8 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{ duration: 0.28, ease: [0.16, 1, 0.3, 1] }}
            >
              {children}
            </motion.div>
          </div>

          {/* Non-custodial security footer strip */}
          <div className="mt-5 flex flex-wrap items-center justify-between gap-3 rounded-[4px] border border-white/10 bg-black/55 px-4 py-2.5 font-mono-tabular text-[11px] text-[var(--axiom-ink-secondary)] backdrop-blur-md">
            <span className="inline-flex items-center gap-1.5">
              <ShieldCheck className="h-3.5 w-3.5 text-[#AFDDFF]" />
              Non-custodial onboarding: AXIOM never requests private keys or
              recovery phrases.
            </span>
            <span>
              Wallet connection grants read-only discovery only; transactions
              require explicit user signature.
            </span>
          </div>
        </div>
      </main>
    </div>
  );
}
