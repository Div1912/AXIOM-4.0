"use client";

import {
  AlertTriangle,
  ArrowRight,
  Building2,
  CheckCircle2,
  ShieldCheck,
} from "lucide-react";
import {
  HederaLogo,
  HederaMark,
  UnichainLogo,
} from "@/components/icons/BrandMarks";
import { UsdcMark } from "@/components/icons/WalletMarks";
import {
  formatShortAddress,
  HEDERA_NETWORKS,
  UNICHAIN_NETWORKS,
} from "@/lib/networks";
import type {
  DisplayCurrency,
  HederaEnvironment,
  OnboardingMode,
  SettlementAsset,
  TreasuryConfigurationDraft,
  UnichainEnvironment,
} from "@/types/onboarding";

interface TreasuryConfigurationFormProps {
  workspaceId: string;
  draft: TreasuryConfigurationDraft;
  onChange: (next: TreasuryConfigurationDraft) => void;
  hederaEnvironment: HederaEnvironment;
  settlementAccountId: string | null;
  unichainEnvironment: UnichainEnvironment;
  externalFundingAddress: string | null;
  unichainSkipped: boolean;
  mode: OnboardingMode;
  validationErrors: string[];
  onBack: () => void;
  onContinue: () => void;
}

export function TreasuryConfigurationForm({
  workspaceId,
  draft,
  onChange,
  hederaEnvironment,
  settlementAccountId,
  unichainEnvironment,
  externalFundingAddress,
  unichainSkipped,
  mode,
  validationErrors,
  onBack,
  onContinue,
}: TreasuryConfigurationFormProps) {
  const hederaNet = HEDERA_NETWORKS[hederaEnvironment];
  const unichainNet = UNICHAIN_NETWORKS[unichainEnvironment];

  return (
    <div className="space-y-6">
      <div>
        <span className="font-manrope text-xs text-[#AFDDFF]">
          [ 05 // WORKSPACE_SETUP ]
        </span>
        <h1 className="mt-1.5 font-graphik text-2xl leading-tight tracking-tight text-white sm:text-3xl">
          Create your financial workspace.
        </h1>
      </div>

      {/* 2-Column Split: Compact Form + Live Treasury Passport Card */}
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-12 lg:items-start">
        {/* Form Inputs */}
        <div className="space-y-4 lg:col-span-7">
          <div>
            <label
              htmlFor="workspace-name"
              className="block font-manrope text-xs font-medium text-white"
            >
              Treasury Name *
            </label>
            <input
              id="workspace-name"
              type="text"
              value={draft.name}
              onChange={(e) => onChange({ ...draft, name: e.target.value })}
              placeholder="Core Operations Treasury"
              maxLength={64}
              className="mt-1.5 min-h-[44px] w-full rounded-[4px] border border-white/15 bg-black/55 px-3.5 text-sm text-white placeholder:text-white/40 focus:border-[#AFDDFF]"
            />
          </div>

          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <div>
              <label
                htmlFor="settlement-asset"
                className="block font-manrope text-xs font-medium text-white"
              >
                Settlement Asset
              </label>
              <select
                id="settlement-asset"
                value={draft.defaultSettlementAsset}
                onChange={(e) =>
                  onChange({
                    ...draft,
                    defaultSettlementAsset: e.target.value as SettlementAsset,
                  })
                }
                className="mt-1.5 min-h-[44px] w-full rounded-[4px] border border-white/15 bg-[#0D0F10] px-3.5 font-mono-tabular text-sm text-white focus:border-[#AFDDFF]"
              >
                <option value="USDC">
                  USDC ({hederaNet.usdcAsset.identifier})
                </option>
                <option value="HBAR">HBAR (Hedera Native)</option>
              </select>
            </div>

            <div>
              <label
                htmlFor="display-currency"
                className="block font-manrope text-xs font-medium text-white"
              >
                Display Currency
              </label>
              <select
                id="display-currency"
                value={draft.displayCurrency}
                onChange={(e) =>
                  onChange({
                    ...draft,
                    displayCurrency: e.target.value as DisplayCurrency,
                  })
                }
                className="mt-1.5 min-h-[44px] w-full rounded-[4px] border border-white/15 bg-[#0D0F10] px-3.5 font-mono-tabular text-sm text-white focus:border-[#AFDDFF]"
              >
                <option value="USD">USD ($)</option>
                <option value="EUR">EUR (€)</option>
                <option value="GBP">GBP (£)</option>
              </select>
            </div>
          </div>

          {validationErrors.length > 0 ? (
            <div
              role="alert"
              className="rounded-[4px] border border-[var(--axiom-warn)]/45 bg-[var(--axiom-warn-dim)] p-3 text-xs"
            >
              <div className="flex items-center gap-2 font-mono-tabular font-semibold text-[var(--axiom-warn)]">
                <AlertTriangle className="h-4 w-4" />
                {validationErrors[0]}
              </div>
              {validationErrors.length > 1 && (
                <ul className="mt-1.5 list-disc space-y-0.5 pl-5 text-white">
                  {validationErrors.slice(1).map((err) => (
                    <li key={err}>{err}</li>
                  ))}
                </ul>
              )}
            </div>
          ) : (
            <div className="flex items-center gap-2 text-xs text-[var(--axiom-accent)]">
              <CheckCircle2 className="h-4 w-4" />
              <span className="font-mono-tabular">
                Valid non-custodial configuration
              </span>
            </div>
          )}
        </div>

        {/* Live Visual Treasury Passport Preview */}
        <div className="relative rounded-[5px] border border-[#AFDDFF]/35 bg-black/55 p-4 lg:col-span-5">
          <div className="flex items-center justify-between border-b border-white/10 pb-3">
            <div className="flex items-center gap-2">
              <Building2 className="h-4 w-4 text-[#AFDDFF]" />
              <span className="font-mono-tabular text-[11px] text-[#AFDDFF]">
                {workspaceId}
              </span>
            </div>
            <span className="rounded-[3px] border border-white/15 bg-white/[0.04] px-2 py-0.5 font-mono-tabular text-[10px] text-white/80">
              {mode === "demo" ? "DEMO" : hederaEnvironment.toUpperCase()}
            </span>
          </div>

          <div className="mt-3.5 font-display text-lg font-bold text-white">
            {draft.name.trim() || "Untitled Treasury"}
          </div>

          <div className="mt-3.5 space-y-2 text-xs">
            <div className="flex items-center justify-between rounded-[3px] border border-white/10 bg-[#121515]/80 px-3 py-2">
              <HederaLogo className="h-4 w-auto text-white/85" />
              <span className="font-mono-tabular font-semibold text-[var(--axiom-accent)]">
                {settlementAccountId ?? "Disconnected"}
              </span>
            </div>

            <div className="flex items-center justify-between rounded-[3px] border border-white/10 bg-[#121515]/80 px-3 py-2">
              <UnichainLogo className="h-4 w-auto text-white/75" />
              <span className="font-mono-tabular text-white/80">
                {externalFundingAddress
                  ? `${formatShortAddress(externalFundingAddress)} (${unichainNet.shortName})`
                  : unichainSkipped
                    ? "Skipped"
                    : "Not set"}
              </span>
            </div>

            <div className="flex items-center justify-between rounded-[3px] border border-white/10 bg-[#121515]/80 px-3 py-2">
              <span className="inline-flex items-center gap-2 text-[var(--axiom-ink-secondary)]">
                {draft.defaultSettlementAsset === "USDC" ? (
                  <UsdcMark className="h-4 w-4" />
                ) : (
                  <HederaMark className="h-4 w-4 text-white" />
                )}
                Defaults
              </span>
              <span className="font-mono-tabular text-white">
                {draft.defaultSettlementAsset} · {draft.displayCurrency}
              </span>
            </div>
          </div>

          <div className="mt-3 flex items-center gap-1.5 font-mono-tabular text-[10px] text-[var(--axiom-ink-secondary)]">
            <ShieldCheck className="h-3.5 w-3.5 text-[#AFDDFF]" />
            Zero keys generated or stored
          </div>
        </div>
      </div>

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
          onClick={onContinue}
          className="inline-flex min-h-[42px] items-center gap-2 rounded-[3px] bg-[#AFDDFF] px-6 font-manrope text-sm font-medium text-black transition-colors hover:bg-[#c8e8ff]"
        >
          Continue
          <ArrowRight className="h-4 w-4" />
        </button>
      </div>
    </div>
  );
}
