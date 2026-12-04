"use client";

import {
  ArrowRight,
  CheckCircle2,
  Eye,
  KeyRound,
  Layers,
  Play,
  ShieldCheck,
  Wallet,
} from "lucide-react";
import { useWallets } from "@/components/providers/WalletProvider";
import { AxiomMark, HederaLogo, UnichainLogo } from "@/components/icons/BrandMarks";
import { OnboardingErrorState } from "@/components/onboarding/OnboardingErrorState";
import {
  HashPackMark,
  KabilaMark,
  MetaMaskMark,
  WalletConnectMark,
} from "@/components/icons/WalletMarks";

interface WelcomeStepProps {
  onConnectWallet: () => void;
  onExploreDemo: () => void;
}

export function WelcomeStep({
  onConnectWallet,
  onExploreDemo,
}: WelcomeStepProps) {
  const { wallets, clearHederaError } = useWallets();

  return (
    <div className="grid grid-cols-1 items-center gap-8 lg:grid-cols-12">
      {/* Left: Concise Action-Led Welcome */}
      <div className="space-y-6 lg:col-span-7">
        <div>
          <span className="inline-flex items-center gap-2 bg-[#AFDDFF] px-2 py-0.5 font-manrope text-[11px] font-medium tracking-wide text-black">
            01 // TREASURY INITIALIZATION
          </span>
          <h1 className="mt-4 font-graphik text-3xl leading-[1.08] tracking-tight text-white sm:text-4xl">
            Your capital. Your intelligence. Your control.
          </h1>
          <p className="mt-2.5 font-manrope text-sm leading-relaxed text-white/75 sm:text-base">
            Connect your treasury to AXIOM and prepare your financial
            intelligence workspace.
          </p>
        </div>

        {wallets.hedera.error && (
          <OnboardingErrorState
            title={
              wallets.hedera.status === "rejected"
                ? "Wallet connection cancelled"
                : "Wallet connection failed"
            }
            message={wallets.hedera.error}
            onRetry={onConnectWallet}
            retryLabel="Retry Connect"
            onDismiss={clearHederaError}
          />
        )}

        {/* Two Visual Entry Triggers */}
        <div className="grid grid-cols-1 gap-3.5 sm:grid-cols-2">
          <button
            type="button"
            onClick={onConnectWallet}
            className="group relative flex flex-col justify-between bg-black/55 p-4 text-left transition-colors hover:bg-[#AFDDFF]/10"
          >
            <svg
              className="pointer-events-none absolute inset-0 h-full w-full"
              viewBox="0 0 320 140"
              preserveAspectRatio="none"
              aria-hidden="true"
            >
              <polygon
                points="0.5,0.5 319.5,0.5 319.5,139.5 18,139.5 0.5,122"
                fill="none"
                stroke="#AFDDFF"
                strokeWidth="1"
                vectorEffect="non-scaling-stroke"
              />
            </svg>

            <div className="relative z-10 flex items-center justify-between">
              <span className="inline-flex h-9 w-9 items-center justify-center rounded-[3px] bg-[#AFDDFF] text-black">
                <Wallet className="h-4 w-4" />
              </span>
              <div className="flex items-center -space-x-1.5">
                <HashPackMark className="h-5 w-5 rounded ring-1 ring-black" />
                <KabilaMark className="h-5 w-5 rounded ring-1 ring-black" />
                <MetaMaskMark className="h-5 w-5 rounded ring-1 ring-black" />
                <WalletConnectMark className="h-5 w-5 rounded ring-1 ring-black" />
              </div>
            </div>

            <div className="relative z-10 mt-4 flex items-center justify-between">
              <div>
                <div className="font-display text-base font-semibold text-white">
                  Connect Wallet
                </div>
                <div className="font-mono-tabular text-[11px] text-[#AFDDFF]">
                  Hedera + optional Unichain
                </div>
              </div>
              <ArrowRight className="h-4 w-4 text-[#AFDDFF] transition-transform group-hover:translate-x-0.5" />
            </div>
          </button>

          <button
            type="button"
            onClick={onExploreDemo}
            className="group flex flex-col justify-between rounded-[4px] border border-white/15 bg-black/45 p-4 text-left transition-colors hover:border-[#AFDDFF]/60 hover:bg-black/65"
          >
            <div className="flex items-center justify-between">
              <span className="inline-flex h-9 w-9 items-center justify-center rounded-[3px] border border-white/15 bg-white/[0.05] text-white">
                <Play className="h-4 w-4" />
              </span>
              <span className="rounded-[3px] border border-[var(--axiom-warn)]/40 bg-[var(--axiom-warn-dim)] px-2 py-0.5 font-manrope text-[10px] font-medium text-[var(--axiom-warn)]">
                SIMULATED
              </span>
            </div>

            <div className="mt-4 flex items-center justify-between">
              <div>
                <div className="font-display text-base font-semibold text-white">
                  Explore Demo Workspace
                </div>
                <div className="font-mono-tabular text-[11px] text-[var(--axiom-ink-secondary)]">
                  Testnet sample · zero keys
                </div>
              </div>
              <ArrowRight className="h-4 w-4 text-white/70 transition-transform group-hover:translate-x-0.5 group-hover:text-[#AFDDFF]" />
            </div>
          </button>
        </div>

        {/* Compact Icon Boundary Pills */}
        <div className="flex flex-wrap items-center gap-2 pt-1">
          <span className="inline-flex items-center gap-1.5 rounded-[3px] border border-white/10 bg-black/45 px-2.5 py-1 font-mono-tabular text-[11px] text-white/80">
            <Eye className="h-3.5 w-3.5 text-[#AFDDFF]" />
            Read-Only Inspection
          </span>
          <span className="inline-flex items-center gap-1.5 rounded-[3px] border border-white/10 bg-black/45 px-2.5 py-1 font-mono-tabular text-[11px] text-white/80">
            <KeyRound className="h-3.5 w-3.5 text-[#AFDDFF]" />
            Zero Key Custody
          </span>
          <span className="inline-flex items-center gap-1.5 rounded-[3px] border border-white/10 bg-black/45 px-2.5 py-1 font-mono-tabular text-[11px] text-white/80">
            <Layers className="h-3.5 w-3.5 text-[#AFDDFF]" />
            Hedera-First Settlement
          </span>
        </div>
      </div>

      {/* Right: Visual Setup Flow Schematic (Icon-led, no prose wall) */}
      <div className="rounded-[5px] border border-white/12 bg-black/50 p-4 lg:col-span-5">
        <div className="flex items-center justify-between border-b border-white/10 pb-3">
          <div className="flex items-center gap-2">
            <AxiomMark className="h-5 w-5 text-white" accent="#AFDDFF" />
            <span className="font-manrope text-[11px] tracking-wide text-[#AFDDFF]">
              SETUP_PIPELINE
            </span>
          </div>
          <span className="font-mono-tabular text-[10px] text-white/55">
            7 STEPS
          </span>
        </div>

        <div className="mt-4 space-y-2.5">
          {[
            {
              icon: Wallet,
              title: "Wallet Link",
              meta: "HashPack / Kabila / MetaMask",
              active: true,
            },
            {
              icon: ShieldCheck,
              title: "Hedera Settlement",
              meta: "HBAR + USDC association check",
              active: false,
            },
            {
              icon: Layers,
              title: "Unichain Capital",
              meta: "Optional · skippable",
              active: false,
            },
            {
              icon: CheckCircle2,
              title: "Workspace & Caps",
              meta: "Local boundaries · explicit sign-off",
              active: false,
            },
          ].map((node, i) => {
            const Icon = node.icon;
            return (
              <div
                key={node.title}
                className={`flex items-center justify-between gap-3 rounded-[4px] border px-3 py-2.5 ${
                  node.active
                    ? "border-[#AFDDFF]/55 bg-[#AFDDFF]/10"
                    : "border-white/10 bg-[#121515]/70"
                }`}
              >
                <div className="flex items-center gap-3">
                  <span
                    className={`flex h-7 w-7 shrink-0 items-center justify-center rounded-[3px] ${
                      node.active
                        ? "bg-[#AFDDFF] text-black"
                        : "border border-white/15 bg-black/50 text-white/75"
                    }`}
                  >
                    <Icon className="h-3.5 w-3.5" />
                  </span>
                  <div>
                    <div className="font-display text-xs font-semibold text-white">
                      {node.title}
                    </div>
                    <div className="font-mono-tabular text-[10px] text-[var(--axiom-ink-secondary)]">
                      {node.meta}
                    </div>
                  </div>
                </div>
                <span className="font-mono-tabular text-[10px] text-white/45">
                  0{i + 1}
                </span>
              </div>
            );
          })}
        </div>

        <div className="mt-4 flex items-center justify-between border-t border-white/10 pt-3">
          <div className="flex items-center gap-3">
            <HederaLogo className="h-4 w-auto text-white/80" />
            <UnichainLogo className="h-4 w-auto text-white/65" />
          </div>
          <span className="font-mono-tabular text-[10px] text-[var(--axiom-accent)]">
            NON-CUSTODIAL
          </span>
        </div>
      </div>
    </div>
  );
}
