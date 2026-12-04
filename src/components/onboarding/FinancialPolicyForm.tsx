"use client";

import { AlertTriangle, Lock, ShieldCheck } from "lucide-react";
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
  note: string;
}> = [
  {
    id: "balance-read",
    label: "Read-only balance & association discovery",
    note: "Inspect treasury state via Hedera Mirror Node and RPC",
  },
  {
    id: "quote-discovery",
    label: "Quote discovery & simulation",
    note: "Evaluate SaucerSwap / Uniswap quotes without signing",
  },
  {
    id: "local-swap",
    label: "Local Hedera swap execution (requires explicit sign-off)",
    note: "Subject to later delegated signing policy phases",
  },
  {
    id: "settlement-transfer",
    label: "Treasury settlement transfer (requires explicit sign-off)",
    note: "Destination USDC settlement within hard spend caps",
  },
];

const AUTHORITY_LAYERS = [
  {
    num: "01",
    title: "Wallet connection",
    detail:
      "Identifies your Hedera/EVM public account IDs; grants zero funds access.",
  },
  {
    num: "02",
    title: "Read-only financial access",
    detail:
      "Allows Mirror Node and RPC balance/token-association queries only.",
  },
  {
    num: "03",
    title: "Local policy preferences",
    detail:
      "Preferences defined here are stored locally as initial guardrails—not on-chain locks.",
  },
  {
    num: "04",
    title: "Delegated signing authority",
    detail:
      "Enforceable on-chain/HSM signing allowances belong to later phases and are NOT active now.",
  },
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
    <div className="space-y-6">
      <div>
        <span className="font-manrope text-xs text-[#AFDDFF]">
          [ 06 // FINANCIAL_BOUNDARIES_&_AUTHORITY ]
        </span>
        <h1 className="mt-2 font-graphik text-2xl leading-tight tracking-tight text-white sm:text-3xl">
          Define AXIOM&apos;s financial boundaries.
        </h1>
        <p className="mt-2 max-w-[65ch] text-sm leading-relaxed text-[var(--axiom-ink-secondary)]">
          Connecting a wallet does not grant AXIOM authority to move funds.
          Configure conservative initial boundaries below; explicit human
          authorization remains required before any real financial execution.
        </p>
      </div>

      {/* Explicit 4-layer distinction */}
      <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2 lg:grid-cols-4">
        {AUTHORITY_LAYERS.map((layer) => (
          <div
            key={layer.num}
            className="rounded-[4px] border border-white/12 bg-black/45 p-3"
          >
            <div className="font-manrope text-[10px] font-medium text-[#AFDDFF]">
              {layer.num}. {layer.title.toUpperCase()}
            </div>
            <p className="mt-1.5 text-xs leading-relaxed text-[var(--axiom-ink-secondary)]">
              {layer.detail}
            </p>
          </div>
        ))}
      </div>

      {/* Spending & Intelligence Caps */}
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
        <div>
          <label
            htmlFor="max-per-op"
            className="block font-manrope text-xs font-medium text-white"
          >
            Max Spend / Operation (USDC)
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
            Max Daily Spend (USDC)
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
            Max Intelligence Budget (USDC)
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

      {/* Explicit Authorization & Cross-Chain Switches */}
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
          className="flex min-h-[54px] items-center justify-between gap-3 rounded-[4px] border border-white/15 bg-black/45 px-4 py-3 text-left transition-colors hover:border-[#AFDDFF]/50"
        >
          <div>
            <div className="text-xs font-semibold text-white">
              Require explicit human approval
            </div>
            <div className="mt-0.5 text-[11px] text-[var(--axiom-ink-secondary)]">
              Conservative default: sign-off required prior to execution
            </div>
          </div>
          <span
            className={`font-mono-tabular text-xs font-semibold ${
              policy.requireHumanApproval
                ? "text-[var(--axiom-accent)]"
                : "text-[var(--axiom-warn)]"
            }`}
          >
            {policy.requireHumanApproval ? "REQUIRED" : "RELAXED"}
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
          className="flex min-h-[54px] items-center justify-between gap-3 rounded-[4px] border border-white/15 bg-black/45 px-4 py-3 text-left transition-colors hover:border-[#AFDDFF]/50 disabled:cursor-not-allowed disabled:opacity-55"
        >
          <div>
            <div className="text-xs font-semibold text-white">
              Cross-chain funding permission
            </div>
            <div className="mt-0.5 text-[11px] text-[var(--axiom-ink-secondary)]">
              {unichainConnected
                ? "Permit Unichain sourcing routes during strategy synthesis"
                : "Disabled — Hedera-only configuration"}
            </div>
          </div>
          <span
            className={`font-mono-tabular text-xs font-semibold ${
              policy.allowCrossChainFunding
                ? "text-[var(--axiom-accent)]"
                : "text-[var(--axiom-ink-secondary)]"
            }`}
          >
            {policy.allowCrossChainFunding ? "PERMITTED" : "DISABLED"}
          </span>
        </button>
      </div>

      {/* Allowed Networks & Operations */}
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-12">
        <div className="rounded-[4px] border border-white/12 bg-black/45 p-4 lg:col-span-4">
          <div className="font-manrope text-[11px] font-medium text-[#AFDDFF]">
            ALLOWED EXECUTION NETWORKS
          </div>
          <div className="mt-3 space-y-2">
            {(
              [
                {
                  id: "hedera",
                  label: "Hedera (Primary Settlement)",
                  disabled: false,
                },
                {
                  id: "unichain",
                  label: "Unichain (External Sourcing)",
                  disabled: !unichainConnected,
                },
              ] as const
            ).map((net) => {
              const checked = policy.allowedExecutionNetworks.includes(net.id);
              return (
                <label
                  key={net.id}
                  className={`flex items-center gap-2.5 text-xs ${
                    net.disabled
                      ? "cursor-not-allowed text-white/40"
                      : "cursor-pointer text-white"
                  }`}
                >
                  <input
                    type="checkbox"
                    checked={checked}
                    disabled={net.disabled || net.id === "hedera"}
                    onChange={() => toggleNetwork(net.id)}
                    className="h-4 w-4 accent-[#AFDDFF]"
                  />
                  <span>{net.label}</span>
                </label>
              );
            })}
          </div>
        </div>

        <div className="rounded-[4px] border border-white/12 bg-black/45 p-4 lg:col-span-8">
          <div className="font-manrope text-[11px] font-medium text-[#AFDDFF]">
            ALLOWED FINANCIAL OPERATIONS (POLICY PREFERENCE)
          </div>
          <div className="mt-3 grid grid-cols-1 gap-2 sm:grid-cols-2">
            {OPERATIONS.map((op) => {
              const checked = policy.allowedOperations.includes(op.id);
              return (
                <label
                  key={op.id}
                  className="flex cursor-pointer items-start gap-2.5 rounded-[3px] border border-white/10 bg-[#121515]/80 p-2.5 text-xs"
                >
                  <input
                    type="checkbox"
                    checked={checked}
                    onChange={() => toggleOperation(op.id)}
                    className="mt-0.5 h-4 w-4 accent-[#AFDDFF]"
                  />
                  <span>
                    <span className="block font-medium text-white">
                      {op.label}
                    </span>
                    <span className="mt-0.5 block text-[11px] text-[var(--axiom-ink-secondary)]">
                      {op.note}
                    </span>
                  </span>
                </label>
              );
            })}
          </div>
        </div>
      </div>

      {/* Policy Disclaimer */}
      <div className="flex items-start gap-2.5 rounded-[4px] border border-white/10 bg-black/50 p-3.5 text-xs text-[var(--axiom-ink-secondary)]">
        <Lock className="mt-0.5 h-4 w-4 shrink-0 text-[#AFDDFF]" />
        <p>
          These settings define local initial policy preferences only. They do
          not request token allowances, grant delegated signing keys, or
          enforce on-chain spending limits. Enforceable policy execution will
          be introduced in later phases.
        </p>
      </div>

      {validationErrors.length > 0 && (
        <div
          role="alert"
          className="rounded-[4px] border border-[var(--axiom-warn)]/45 bg-[var(--axiom-warn-dim)] p-3.5 text-xs"
        >
          <div className="flex items-center gap-2 font-mono-tabular font-semibold text-[var(--axiom-warn)]">
            <AlertTriangle className="h-4 w-4" />
            POLICY VALIDATION ERROR
          </div>
          <ul className="mt-1.5 list-disc space-y-1 pl-5 text-white">
            {validationErrors.map((err) => (
              <li key={err}>{err}</li>
            ))}
          </ul>
        </div>
      )}

      {!policy.requireHumanApproval && (
        <div className="flex items-start gap-2 rounded-[4px] border border-[var(--axiom-warn)]/40 bg-[var(--axiom-warn-dim)] p-3 text-xs text-[var(--axiom-warn)]">
          <ShieldCheck className="mt-0.5 h-4 w-4 shrink-0" />
          <span>
            Note: Human approval preference is relaxed in local config. No
            autonomous signing is active in Phase 03.01.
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
          Review Workspace
        </button>
      </div>
    </div>
  );
}
