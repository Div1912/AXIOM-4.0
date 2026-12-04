"use client";

import { ArrowRight, KeyRound, Play, ShieldCheck, Wallet } from "lucide-react";

interface WelcomeStepProps {
  onConnectWallet: () => void;
  onExploreDemo: () => void;
}

export function WelcomeStep({
  onConnectWallet,
  onExploreDemo,
}: WelcomeStepProps) {
  return (
    <div className="space-y-8">
      <div className="max-w-[64ch]">
        <span className="inline-block bg-[#AFDDFF] px-2 py-0.5 font-manrope text-[11px] font-medium tracking-wide text-black">
          01 // TREASURY INITIALIZATION
        </span>
        <h1 className="mt-4 font-graphik text-3xl leading-[1.08] tracking-tight text-white sm:text-4xl lg:text-[42px]">
          Your capital. Your intelligence. Your control.
        </h1>
        <p className="mt-3 font-manrope text-base leading-relaxed text-white/75">
          Connect your treasury to AXIOM and prepare your financial intelligence
          workspace.
        </p>
      </div>

      {/* Two Entry Options matching Hero Chamfered / Ice-Blue Language */}
      <div className="grid grid-cols-1 gap-5 md:grid-cols-2">
        <div className="relative flex flex-col justify-between bg-black/55 p-5 sm:p-6">
          <svg
            className="pointer-events-none absolute inset-0 h-full w-full"
            viewBox="0 0 400 240"
            preserveAspectRatio="none"
            aria-hidden="true"
          >
            <polygon
              points="0.5,0.5 399.5,0.5 399.5,239.5 22,239.5 0.5,218"
              fill="none"
              stroke="#AFDDFF"
              strokeWidth="1"
              vectorEffect="non-scaling-stroke"
            />
          </svg>

          <div className="relative z-10">
            <div className="flex items-center justify-between gap-2">
              <span className="inline-flex h-10 w-10 items-center justify-center rounded-[3px] border border-[#AFDDFF]/40 bg-[#AFDDFF]/10 text-[#AFDDFF]">
                <Wallet className="h-5 w-5" />
              </span>
              <span className="font-manrope text-[11px] font-medium tracking-wide text-[#AFDDFF]">
                [ LIVE_WALLET_SETUP ]
              </span>
            </div>
            <h2 className="mt-4 font-display text-lg font-semibold text-white">
              Connect Wallet
            </h2>
            <p className="mt-1.5 text-sm leading-relaxed text-[var(--axiom-ink-secondary)]">
              Connect a Hedera-compatible wallet (such as HashPack or Kabila) to
              configure your primary settlement account, with optional Unichain
              sourcing via an EVM wallet.
            </p>
          </div>

          <button
            type="button"
            onClick={onConnectWallet}
            className="relative z-10 mt-6 inline-flex min-h-[46px] w-full items-center justify-center gap-2.5 rounded-[3px] bg-[#AFDDFF] px-5 font-manrope text-sm font-medium text-black transition-colors hover:bg-[#c8e8ff]"
          >
            <span aria-hidden="true">&#10022;</span>
            <span>Connect Wallet</span>
            <ArrowRight className="h-4 w-4" />
          </button>
        </div>

        <div className="flex flex-col justify-between rounded-[4px] border border-white/15 bg-black/45 p-5 sm:p-6">
          <div>
            <div className="flex items-center justify-between gap-2">
              <span className="inline-flex h-10 w-10 items-center justify-center rounded-[3px] border border-white/15 bg-white/[0.04] text-white">
                <Play className="h-5 w-5" />
              </span>
              <span className="rounded-[3px] border border-[var(--axiom-warn)]/40 bg-[var(--axiom-warn-dim)] px-2 py-0.5 font-manrope text-[10px] font-medium text-[var(--axiom-warn)]">
                [ SIMULATED_ONLY ]
              </span>
            </div>
            <h2 className="mt-4 font-display text-lg font-semibold text-white">
              Explore Demo Workspace
            </h2>
            <p className="mt-1.5 text-sm leading-relaxed text-[var(--axiom-ink-secondary)]">
              Walk through the entire Hedera and optional Unichain onboarding
              workflow using clearly labeled simulated testnet data. No wallet
              connection or real transactions occur.
            </p>
          </div>

          <button
            type="button"
            onClick={onExploreDemo}
            className="mt-6 inline-flex min-h-[46px] w-full items-center justify-center gap-2 rounded-[3px] border border-white/20 bg-black/50 px-5 font-manrope text-sm font-medium text-white transition-colors hover:border-[#AFDDFF]/60 hover:text-[#AFDDFF]"
          >
            <span>Explore Demo Workspace</span>
            <ArrowRight className="h-4 w-4" />
          </button>
        </div>
      </div>

      {/* Onboarding Scope & Security Boundaries */}
      <div className="grid grid-cols-1 gap-3 border-t border-white/10 pt-6 sm:grid-cols-3">
        <div className="rounded-[4px] border border-white/10 bg-black/40 p-3.5">
          <div className="flex items-center gap-2 font-manrope text-xs font-medium text-white">
            <ShieldCheck className="h-4 w-4 text-[#AFDDFF]" />
            Read-Only Inspection
          </div>
          <p className="mt-1.5 text-xs leading-relaxed text-[var(--axiom-ink-secondary)]">
            Onboarding checks account existence, HBAR/USDC balances, and token
            associations without submitting transactions.
          </p>
        </div>

        <div className="rounded-[4px] border border-white/10 bg-black/40 p-3.5">
          <div className="flex items-center gap-2 font-manrope text-xs font-medium text-white">
            <KeyRound className="h-4 w-4 text-[#AFDDFF]" />
            Zero Key Custody
          </div>
          <p className="mt-1.5 text-xs leading-relaxed text-[var(--axiom-ink-secondary)]">
            AXIOM never asks for private keys or seed phrases and stores only
            non-sensitive workspace preferences locally.
          </p>
        </div>

        <div className="rounded-[4px] border border-white/10 bg-black/40 p-3.5">
          <div className="flex items-center gap-2 font-manrope text-xs font-medium text-white">
            <Wallet className="h-4 w-4 text-[#AFDDFF]" />
            Hedera-First Design
          </div>
          <p className="mt-1.5 text-xs leading-relaxed text-[var(--axiom-ink-secondary)]">
            Hedera is your primary settlement treasury. Unichain capital
            sourcing is optional and can be skipped anytime.
          </p>
        </div>
      </div>
    </div>
  );
}
