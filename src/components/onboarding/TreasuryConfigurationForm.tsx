"use client";

import { AlertTriangle, Building2, CheckCircle2 } from "lucide-react";
import { HEDERA_NETWORKS, UNICHAIN_NETWORKS } from "@/lib/networks";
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
          [ 05 // WORKSPACE_INITIALIZATION ]
        </span>
        <h1 className="mt-2 font-graphik text-2xl leading-tight tracking-tight text-white sm:text-3xl">
          Create your financial workspace.
        </h1>
        <p className="mt-2 max-w-[62ch] text-sm leading-relaxed text-[var(--axiom-ink-secondary)]">
          Bind your treasury name, primary Hedera settlement account, optional
          Unichain capital source, and reporting preferences. Only non-sensitive
          workspace preferences are stored.
        </p>
      </div>

      {/* Selected Accounts & Networks Summary */}
      <div className="grid grid-cols-1 gap-3 rounded-[4px] border border-white/12 bg-black/45 p-4 sm:grid-cols-2">
        <div>
          <div className="font-mono-tabular text-[10px] text-[var(--axiom-ink-secondary)]">
            PRIMARY SETTLEMENT ({hederaNet.name.toUpperCase()})
          </div>
          <div className="mt-1 font-mono-tabular text-sm font-semibold text-white">
            {settlementAccountId ?? "No Hedera account connected"}
          </div>
        </div>
        <div>
          <div className="font-mono-tabular text-[10px] text-[var(--axiom-ink-secondary)]">
            EXTERNAL CAPITAL SOURCE ({unichainNet.name.toUpperCase()})
          </div>
          <div className="mt-1 font-mono-tabular text-sm font-semibold text-white break-all">
            {externalFundingAddress
              ? externalFundingAddress
              : unichainSkipped
                ? "Skipped — Hedera-only treasury"
                : "Not connected (optional)"}
          </div>
        </div>
      </div>

      {/* Configuration Fields */}
      <div className="grid grid-cols-1 gap-5 sm:grid-cols-2">
        <div className="sm:col-span-2">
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
            placeholder="e.g. Core Operations Treasury"
            maxLength={64}
            className="mt-1.5 min-h-[44px] w-full rounded-[4px] border border-white/15 bg-black/55 px-3.5 text-sm text-white placeholder:text-white/40 focus:border-[#AFDDFF]"
          />
          <p className="mt-1 text-xs text-[var(--axiom-ink-secondary)]">
            Identifies this treasury across future multi-workspace profiles.
          </p>
        </div>

        <div>
          <label
            htmlFor="settlement-asset"
            className="block font-manrope text-xs font-medium text-white"
          >
            Default Settlement Asset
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
            Preferred Display Currency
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
            <option value="USD">USD — US Dollar (Default)</option>
            <option value="EUR">EUR — Euro</option>
            <option value="GBP">GBP — British Pound</option>
          </select>
        </div>
      </div>

      {/* Generated Metadata Strip */}
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-[4px] border border-white/12 bg-black/50 px-4 py-3 text-xs">
        <div className="flex items-center gap-2">
          <Building2 className="h-4 w-4 text-[#AFDDFF]" />
          <span className="text-[var(--axiom-ink-secondary)]">
            Workspace ID:
          </span>
          <span className="font-mono-tabular font-semibold text-white">
            {workspaceId}
          </span>
        </div>
        <div className="font-mono-tabular text-[var(--axiom-ink-secondary)]">
          Environment:{" "}
          <span className="text-white">
            {mode === "demo" ? "DEMO SIMULATION" : hederaNet.name}
          </span>
        </div>
      </div>

      {validationErrors.length > 0 && (
        <div
          role="alert"
          className="rounded-[4px] border border-[var(--axiom-warn)]/45 bg-[var(--axiom-warn-dim)] p-3.5 text-xs"
        >
          <div className="flex items-center gap-2 font-mono-tabular font-semibold text-[var(--axiom-warn)]">
            <AlertTriangle className="h-4 w-4" />
            CONFIGURATION VALIDATION REQUIRED
          </div>
          <ul className="mt-2 list-disc space-y-1 pl-5 text-white">
            {validationErrors.map((err) => (
              <li key={err}>{err}</li>
            ))}
          </ul>
        </div>
      )}

      {validationErrors.length === 0 && (
        <div className="flex items-center gap-2 text-xs text-[var(--axiom-accent)]">
          <CheckCircle2 className="h-4 w-4" />
          <span className="font-mono-tabular">
            Workspace configuration valid and non-custodial (zero keys generated
            or stored).
          </span>
        </div>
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
          onClick={onContinue}
          className="inline-flex min-h-[44px] items-center rounded-[3px] bg-[#AFDDFF] px-6 font-manrope text-sm font-medium text-black transition-colors hover:bg-[#c8e8ff]"
        >
          Continue to Financial Authority
        </button>
      </div>
    </div>
  );
}
