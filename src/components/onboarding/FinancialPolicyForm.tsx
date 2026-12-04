"use client";

import {
  AlertTriangle,
  ArrowRight,
  ArrowRightLeft,
  CheckCircle2,
  Eye,
  Lock,
  Search,
  Sliders,
  UserCheck,
  Wallet,
} from "lucide-react";
import { HederaMark, UnichainMark } from "@/components/icons/BrandMarks";
import type {
  AllowedExecutionNetwork,
  AllowedFinancialOperation,
  FinancialPolicy,
} from "@/types/onboarding";

interface FinancialPolicyFormProps {
  policy: FinancialPolicy;
  onChange: (next: FinancialPolicy) => void;
  unichainConnected: boolean;
  validationErrors: string[];
  onBack: () => void;
  onContinue: () => void;
}

const OPERATIONS: Array<{
  id: AllowedFinancialOperation;
  label: string;
  icon: typeof Eye;
}> = [
  { id: "balance-read", label: "Balance Read", icon: Eye },
  { id: "quote-discovery", label: "Quote Discovery", icon: Search },
  { id: "local-swap", label: "Local Swap (Sign-off)", icon: ArrowRightLeft },
  { id: "settlement-transfer", label: "Settlement (Sign-off)", icon: CheckCircle2 },
];

const AUTHORITY_SPECTRUM = [
  { num: "01", label: "Wallet Link", icon: Wallet, active: true },
  { num: "02", label: "Read-Only", icon: Eye, active: true },
  { num: "03", label: "Local Caps", icon: Sliders, active: true },
  { num: "04", label: "Delegated Sign", icon: Lock, active: false },
];

export function FinancialPolicyForm({
  policy,
  onChange,
  unichainConnected,
  validationErrors,
  onBack,
  onContinue,
}: FinancialPolicyFormProps) {
  function toggleNetwork(net: AllowedExecutionNetwork) {
    const exists = policy.allowedExecutionNetworks.includes(net);
    const next = exists
      ? policy.allowedExecutionNetworks.filter((item) => item !== net)
      : [...policy.allowedExecutionNetworks, net];
    onChange({
      ...policy,
      allowedExecutionNetworks: next.length > 0 ? next : ["hedera"],
    });
  }

  function toggleOperation(op: AllowedFinancialOperation) {
    const exists = policy.allowedOperations.includes(op);
    const next = exists
      ? policy.allowedOperations.filter((item) => item !== op)
      : [...policy.allowedOperations, op];
    onChange({ ...policy, allowedOperations: next });
  }

  return (
    <div className="space-y-5">
      <div>
        <span className="font-manrope text-xs text-[#AFDDFF]">
          [ 06 // FINANCIAL_BOUNDARIES ]
        </span>
        <h1 className="mt-1.5 font-graphik text-2xl leading-tight tracking-tight text-white sm:text-3xl">
          Define AXIOM&apos;s financial boundaries.
        </h1>
      </div>

      {/* Visual 4-Stage Authority Spectrum */}
      <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
        {AUTHORITY_SPECTRUM.map((stage) => {
          const Icon = stage.icon;
          return (
            <div
              key={stage.num}
              className={`flex items-center gap-2.5 rounded-[4px] border px-3 py-2.5 ${
                stage.active
                  ? "border-[#AFDDFF]/35 bg-[#AFDDFF]/8"
                  : "border-white/10 bg-black/45 opacity-60"
              }`}
            >
              <Icon
                className={`h-4 w-4 shrink-0 ${
                  stage.active ? "text-[#AFDDFF]" : "text-white/50"
                }`}
              />
              <div className="min-w-0">
                <div className="font-mono-tabular text-[10px] text-white/60">
                  {stage.num}
                </div>
                <div className="truncate font-display text-xs font-semibold text-white">
                  {stage.label}
                </div>
              </div>
            </div>
          );
        })}
      </div>

      {/* Numeric Limits */}
      <div className="grid grid-cols-1 gap-3.5 sm:grid-cols-3">
        <div>
          <label
            htmlFor="max-per-op"
            className="block font-manrope text-xs font-medium text-white"
          >
            Max / Operation (USDC)
          </label>
          <input
            id="max-per-op"
            type="number"
            min={1}
            step={10}
            value={policy.maxPerOperationUsdc}
            onChange={(e) =>
              onChange({
                ...policy,
                maxPerOperationUsdc: Math.max(0, Number(e.target.value)),
              })
            }
            className="mt-1.5 min-h-[42px] w-full rounded-[4px] border border-white/15 bg-black/55 px-3 font-mono-tabular text-sm text-white focus:border-[#AFDDFF]"
          />
        </div>

        <div>
          <label
            htmlFor="max-daily"
            className="block font-manrope text-xs font-medium text-white"
          >
            Max Daily (USDC)
          </label>
          <input
            id="max-daily"
            type="number"
            min={1}
            step={25}
            value={policy.maxDailySpendUsdc}
            onChange={(e) =>
              onChange({
                ...policy,
                maxDailySpendUsdc: Math.max(0, Number(e.target.value)),
              })
            }
            className="mt-1.5 min-h-[42px] w-full rounded-[4px] border border-white/15 bg-black/55 px-3 font-mono-tabular text-sm text-white focus:border-[#AFDDFF]"
          />
        </div>

        <div>
          <label
            htmlFor="max-intel"
            className="block font-manrope text-xs font-medium text-white"
          >
            Intelligence Budget (USDC)
          </label>
          <input
            id="max-intel"
            type="number"
            min={0}
            step={0.1}
            value={policy.maxIntelligenceBudgetUsdc}
            onChange={(e) =>
              onChange({
                ...policy,
                maxIntelligenceBudgetUsdc: Math.max(0, Number(e.target.value)),
              })
            }
            className="mt-1.5 min-h-[42px] w-full rounded-[4px] border border-white/15 bg-black/55 px-3 font-mono-tabular text-sm text-white focus:border-[#AFDDFF]"
          />
        </div>
      </div>

      {/* Interactive Toggle Cards */}
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <button
          type="button"
          role="switch"
          aria-checked={policy.requireHumanApproval}
          onClick={() =>
            onChange({
              ...policy,
              requireHumanApproval: !policy.requireHumanApproval,
            })
          }
          className="flex min-h-[52px] items-center justify-between gap-3 rounded-[4px] border border-white/15 bg-black/45 px-4 py-3 text-left transition-colors hover:border-[#AFDDFF]/50"
        >
          <div className="flex items-center gap-2.5">
            <UserCheck className="h-4 w-4 shrink-0 text-[#AFDDFF]" />
            <span className="text-xs font-semibold text-white">
              Human Approval Required
            </span>
          </div>
          <span
            className={`font-mono-tabular text-xs font-semibold ${
              policy.requireHumanApproval
                ? "text-[var(--axiom-accent)]"
                : "text-[var(--axiom-warn)]"
            }`}
          >
            {policy.requireHumanApproval ? "ON" : "OFF"}
          </span>
        </button>

        <button
          type="button"
          role="switch"
          aria-checked={policy.allowCrossChainFunding}
          disabled={!unichainConnected}
          onClick={() =>
            onChange({
              ...policy,
              allowCrossChainFunding: !policy.allowCrossChainFunding,
            })
          }
          className="flex min-h-[52px] items-center justify-between gap-3 rounded-[4px] border border-white/15 bg-black/45 px-4 py-3 text-left transition-colors hover:border-[#AFDDFF]/50 disabled:cursor-not-allowed disabled:opacity-50"
        >
          <div className="flex items-center gap-2.5">
            <ArrowRightLeft className="h-4 w-4 shrink-0 text-[#AFDDFF]" />
            <span className="text-xs font-semibold text-white">
              Cross-Chain Funding
            </span>
          </div>
          <span
            className={`font-mono-tabular text-xs font-semibold ${
              policy.allowCrossChainFunding
                ? "text-[var(--axiom-accent)]"
                : "text-white/50"
            }`}
          >
            {policy.allowCrossChainFunding ? "ON" : "OFF"}
          </span>
        </button>
      </div>

      {/* Networks + Operations Icon Chips */}
      <div className="grid grid-cols-1 gap-3.5 lg:grid-cols-12">
        <div className="rounded-[4px] border border-white/12 bg-black/45 p-3.5 lg:col-span-4">
          <div className="font-manrope text-[10px] tracking-wide text-[#AFDDFF]">
            NETWORKS
          </div>
          <div className="mt-2.5 flex flex-wrap gap-2">
            {(
              [
                { id: "hedera", label: "Hedera", disabled: false },
                {
                  id: "unichain",
                  label: "Unichain",
                  disabled: !unichainConnected,
                },
              ] as const
            ).map((net) => {
              const checked = policy.allowedExecutionNetworks.includes(net.id);
              return (
                <button
                  key={net.id}
                  type="button"
                  disabled={net.disabled || net.id === "hedera"}
                  onClick={() => toggleNetwork(net.id)}
                  className={`inline-flex items-center gap-2 rounded-[3px] border px-3 py-1.5 font-mono-tabular text-xs transition-colors disabled:opacity-50 ${
                    checked
                      ? "border-[#AFDDFF] bg-[#AFDDFF]/15 text-white"
                      : "border-white/15 bg-black/50 text-white/60"
                  }`}
                >
                  {net.id === "hedera" ? (
                    <HederaMark className="h-3.5 w-3.5" />
                  ) : (
                    <UnichainMark className="h-3.5 w-3.5" />
                  )}
                  <span>{net.label}</span>
                </button>
              );
            })}
          </div>
        </div>

        <div className="rounded-[4px] border border-white/12 bg-black/45 p-3.5 lg:col-span-8">
          <div className="font-manrope text-[10px] tracking-wide text-[#AFDDFF]">
            ALLOWED OPERATIONS
          </div>
          <div className="mt-2.5 grid grid-cols-2 gap-2">
            {OPERATIONS.map((op) => {
              const checked = policy.allowedOperations.includes(op.id);
              const Icon = op.icon;
              return (
                <button
                  key={op.id}
                  type="button"
                  onClick={() => toggleOperation(op.id)}
                  aria-pressed={checked}
                  className={`flex items-center gap-2 rounded-[3px] border px-2.5 py-2 text-left text-xs transition-colors ${
                    checked
                      ? "border-[#AFDDFF] bg-[#AFDDFF]/12 text-white"
                      : "border-white/10 bg-[#121515]/75 text-white/55 hover:text-white"
                  }`}
                >
                  <Icon
                    className={`h-3.5 w-3.5 shrink-0 ${
                      checked ? "text-[#AFDDFF]" : "text-white/45"
                    }`}
                  />
                  <span className="truncate">{op.label}</span>
                </button>
              );
            })}
          </div>
        </div>
      </div>

      {/* 1-Line Non-Enforceable Notice */}
      <div className="flex items-center gap-2 font-mono-tabular text-[11px] text-[var(--axiom-ink-secondary)]">
        <Lock className="h-3.5 w-3.5 shrink-0 text-[#AFDDFF]" />
        <span>
          Local preferences only · Delegated signing and on-chain allowances are
          inactive.
        </span>
      </div>

      {validationErrors.length > 0 && (
        <div
          role="alert"
          className="rounded-[4px] border border-[var(--axiom-warn)]/45 bg-[var(--axiom-warn-dim)] p-3 text-xs"
        >
          <div className="flex items-center gap-2 font-mono-tabular font-semibold text-[var(--axiom-warn)]">
            <AlertTriangle className="h-4 w-4" />
            {validationErrors[0]}
          </div>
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
          onClick={onContinue}
          className="inline-flex min-h-[42px] items-center gap-2 rounded-[3px] bg-[#AFDDFF] px-6 font-manrope text-sm font-medium text-black transition-colors hover:bg-[#c8e8ff]"
        >
          Review
          <ArrowRight className="h-4 w-4" />
        </button>
      </div>
    </div>
  );
}
