"use client";

import { useState } from "react";
import { Lock, ShieldCheck, AlertOctagon, CheckCircle2 } from "lucide-react";
import { ScrollHorizonLine, ScrollReveal } from "@/components/motion/ScrollReveal";
import { SpecTooltip } from "@/components/ui/VisualPrimitives";
import { SECURITY_CONTROLS, type SecurityControl } from "@/lib/axiom-data";

const LAYERS: Array<"All" | SecurityControl["layer"]> = [
  "All",
  "Authorization",
  "Pre-Execution",
  "Settlement & Audit",
];

export function SecuritySection() {
  const [selectedLayer, setSelectedLayer] = useState<
    "All" | SecurityControl["layer"]
  >("All");
  const [activeControlId, setActiveControlId] = useState<string>(
    SECURITY_CONTROLS[0].id
  );
  const [maxSlippageBps, setMaxSlippageBps] = useState<number>(150);
  const [x402BudgetUsdc, setX402BudgetUsdc] = useState<number>(0.5);
  const [requireEnsActive, setRequireEnsActive] = useState<boolean>(true);
  const [requireHumanOverride, setRequireHumanOverride] =
    useState<boolean>(true);

  const visibleControls =
    selectedLayer === "All"
      ? SECURITY_CONTROLS
      : SECURITY_CONTROLS.filter((c) => c.layer === selectedLayer);

  const activeControl =
    SECURITY_CONTROLS.find((c) => c.id === activeControlId) ??
    visibleControls[0] ??
    SECURITY_CONTROLS[0];

  const policyStatus = !requireEnsActive
    ? "WEAKENED — ENSv2 revocation check disabled"
    : maxSlippageBps > 200
      ? "ELEVATED RISK — Slippage ceiling > 2.00%"
      : "ENFORCED — Deterministic bounds active";

  return (
    <section
      id="security"
      aria-labelledby="security-heading"
      className="axiom-glass-section relative border-b border-[var(--axiom-border)] py-20 lg:py-24"
    >
      <ScrollHorizonLine className="absolute top-0 left-0 right-0" />
      <div className="axiom-container grid grid-cols-1 gap-10 lg:grid-cols-12 lg:items-start">
        {/* Left 7 Cols: Filterable Guardrail Matrix + Selected Control Mechanism */}
        <div className="min-w-0 lg:col-span-7">
          <ScrollReveal variant="up" amount={0.18}>
            <div className="flex flex-col justify-between gap-4 sm:flex-row sm:items-end">
              <div>
                <h2
                  id="security-heading"
                  className="font-display text-[clamp(1.9rem,3.2vw,2.85rem)] font-bold leading-[1.08] tracking-[-0.025em] text-[var(--axiom-ink)]"
                >
                  Bounded Autonomy. Verifiable Execution.
                </h2>
                <p className="mt-2 max-w-[48ch] text-sm text-[var(--axiom-ink-secondary)]">
                  Policy guardrails execute independently of strategy synthesis.
                </p>
              </div>
              <SpecTooltip
                label="Security controls disclosure"
                content="Security controls describe implemented design invariants and pre-execution checks rather than a third-party audit certificate."
              />
            </div>

            {/* Layer Filter Strip */}
            <div
              className="mt-6 flex flex-wrap gap-2"
              role="group"
              aria-label="Filter security guardrails by execution layer"
            >
              {LAYERS.map((layer) => {
                const active = selectedLayer === layer;
                return (
                  <button
                    key={layer}
                    type="button"
                    onClick={() => {
                      setSelectedLayer(layer);
                      const first =
                        layer === "All"
                          ? SECURITY_CONTROLS[0]
                          : SECURITY_CONTROLS.find((c) => c.layer === layer);
                      if (first) setActiveControlId(first.id);
                    }}
                    aria-pressed={active}
                    className={`min-h-[34px] rounded border px-3 text-xs font-medium transition-colors ${
                      active
                        ? "border-[var(--axiom-accent)] bg-[var(--axiom-accent)] font-semibold text-[var(--axiom-accent-ink)]"
                        : "border-[var(--axiom-border)] bg-[var(--axiom-surface)] text-[var(--axiom-ink-secondary)] hover:text-[var(--axiom-ink)]"
                    }`}
                  >
                    {layer}
                  </button>
                );
              })}
            </div>
          </ScrollReveal>

          {/* Compact Scannable Guardrail Grid */}
          <ScrollReveal variant="up" delay={0.08} amount={0.1}>
            <div className="mt-5 grid grid-cols-1 gap-2.5 sm:grid-cols-2">
              {visibleControls.map((ctrl) => {
                const originalIdx = SECURITY_CONTROLS.findIndex(
                  (c) => c.id === ctrl.id
                );
                const selected = ctrl.id === activeControl.id;
                return (
                  <button
                    key={ctrl.id}
                    type="button"
                    onClick={() => setActiveControlId(ctrl.id)}
                    onMouseEnter={() => setActiveControlId(ctrl.id)}
                    aria-pressed={selected}
                    className={`flex items-center justify-between gap-3 rounded-md border p-3.5 text-left transition-colors ${
                      selected
                        ? "border-[var(--axiom-accent)] bg-[#171A1B]/95"
                        : "border-[var(--axiom-border)] bg-[#0D0F10]/75 hover:border-[var(--axiom-border-strong)]"
                    }`}
                  >
                    <div className="min-w-0">
                      <div className="flex items-center gap-2 font-mono-tabular text-[10px] text-[var(--axiom-ink-secondary)]">
                        <span className="text-[var(--axiom-accent)]">
                          {String(originalIdx + 1).padStart(2, "0")}
                        </span>
                        <span>{ctrl.layer.toUpperCase()}</span>
                      </div>
                      <div className="mt-1 font-display text-sm font-semibold leading-snug text-[var(--axiom-ink)]">
                        {ctrl.title}
                      </div>
                    </div>
                    <CheckCircle2
                      className={`h-4 w-4 shrink-0 ${
                        selected
                          ? "text-[var(--axiom-accent)]"
                          : "text-[var(--axiom-border-strong)]"
                      }`}
                    />
                  </button>
                );
              })}
            </div>

            {/* Focused Mechanism Readout Bar */}
            <div className="mt-4 rounded-lg border border-[var(--axiom-border-strong)] bg-[#0D0F10]/90 p-4">
              <div className="flex items-center justify-between gap-2">
                <span className="font-mono-tabular text-[11px] font-semibold text-[var(--axiom-accent)]">
                  ENFORCEMENT MECHANISM // {activeControl.layer.toUpperCase()}
                </span>
                <span className="rounded border border-[var(--axiom-border)] bg-[var(--axiom-surface)] px-2 py-0.5 font-mono-tabular text-[10px] text-[var(--axiom-ink)]">
                  ACTIVE INVARIANT
                </span>
              </div>
              <div className="mt-1.5 font-display text-base font-semibold text-[var(--axiom-ink)]">
                {activeControl.title}
              </div>
              <p className="mt-1 text-xs leading-relaxed text-[var(--axiom-ink-secondary)]">
                {activeControl.mechanism}
              </p>
            </div>
          </ScrollReveal>
        </div>

        {/* Right 5 Cols: Interactive Policy Boundary Terminal */}
        <div className="min-w-0 lg:sticky lg:top-24 lg:col-span-5">
          <ScrollReveal variant="scale" delay={0.12} amount={0.15}>
            <div className="rounded-lg border border-[var(--axiom-border-strong)] bg-[#121515]/85 p-5 sm:p-6">
              <div className="flex items-center justify-between border-b border-[var(--axiom-border)] pb-3.5">
                <div className="flex items-center gap-2 font-mono-tabular text-xs font-semibold text-[var(--axiom-ink)]">
                  <Lock className="h-4 w-4 text-[var(--axiom-accent)]" />
                  <span>LIVE POLICY CONFIGURATOR</span>
                </div>
                <span className="rounded border border-[var(--axiom-border)] bg-[var(--axiom-surface)] px-2 py-0.5 font-mono-tabular text-[10px] text-[var(--axiom-ice)]">
                  SANDBOX
                </span>
              </div>

              <div className="mt-4 space-y-4">
                <div>
                  <div className="flex items-center justify-between text-xs">
                    <span className="font-medium text-[var(--axiom-ink)]">
                      Max slippage ceiling
                    </span>
                    <span className="font-mono-tabular text-[var(--axiom-accent)]">
                      {(maxSlippageBps / 100).toFixed(2)}% ({maxSlippageBps} bps)
                    </span>
                  </div>
                  <div className="mt-2 grid grid-cols-3 gap-2">
                    {[100, 150, 250].map((bps) => (
                      <button
                        key={bps}
                        type="button"
                        onClick={() => setMaxSlippageBps(bps)}
                        aria-pressed={maxSlippageBps === bps}
                        className={`min-h-[36px] rounded border font-mono-tabular text-xs transition-colors ${
                          maxSlippageBps === bps
                            ? "border-[var(--axiom-accent)] bg-[var(--axiom-accent-dim)] text-[var(--axiom-accent)]"
                            : "border-[var(--axiom-border)] bg-[var(--axiom-surface)] text-[var(--axiom-ink-secondary)] hover:text-[var(--axiom-ink)]"
                        }`}
                      >
                        {(bps / 100).toFixed(2)}%
                      </button>
                    ))}
                  </div>
                </div>

                <div>
                  <div className="flex items-center justify-between text-xs">
                    <span className="font-medium text-[var(--axiom-ink)]">
                      x402 budget / cycle
                    </span>
                    <span className="font-mono-tabular text-[var(--axiom-accent)]">
                      {x402BudgetUsdc.toFixed(2)} USDC
                    </span>
                  </div>
                  <div className="mt-2 grid grid-cols-3 gap-2">
                    {[0.25, 0.5, 1.0].map((amt) => (
                      <button
                        key={amt}
                        type="button"
                        onClick={() => setX402BudgetUsdc(amt)}
                        aria-pressed={x402BudgetUsdc === amt}
                        className={`min-h-[36px] rounded border font-mono-tabular text-xs transition-colors ${
                          x402BudgetUsdc === amt
                            ? "border-[var(--axiom-accent)] bg-[var(--axiom-accent-dim)] text-[var(--axiom-accent)]"
                            : "border-[var(--axiom-border)] bg-[var(--axiom-surface)] text-[var(--axiom-ink-secondary)] hover:text-[var(--axiom-ink)]"
                        }`}
                      >
                        {amt.toFixed(2)} USDC
                      </button>
                    ))}
                  </div>
                </div>

                <div className="space-y-2 pt-1">
                  <button
                    type="button"
                    role="switch"
                    aria-checked={requireEnsActive}
                    onClick={() => setRequireEnsActive((v) => !v)}
                    className="flex min-h-[40px] w-full items-center justify-between rounded border border-[var(--axiom-border)] bg-[var(--axiom-surface)] px-3.5 text-xs transition-colors hover:border-[var(--axiom-border-strong)]"
                  >
                    <span className="text-[var(--axiom-ink)]">
                      Halt on ENSv2 key revocation
                    </span>
                    <span
                      className={`font-mono-tabular font-semibold ${
                        requireEnsActive
                          ? "text-[var(--axiom-accent)]"
                          : "text-[var(--axiom-danger)]"
                      }`}
                    >
                      {requireEnsActive ? "TRUE" : "FALSE"}
                    </span>
                  </button>

                  <button
                    type="button"
                    role="switch"
                    aria-checked={requireHumanOverride}
                    onClick={() => setRequireHumanOverride((v) => !v)}
                    className="flex min-h-[40px] w-full items-center justify-between rounded border border-[var(--axiom-border)] bg-[var(--axiom-surface)] px-3.5 text-xs transition-colors hover:border-[var(--axiom-border-strong)]"
                  >
                    <span className="text-[var(--axiom-ink)]">
                      Human sign-off above 100 USDC
                    </span>
                    <span
                      className={`font-mono-tabular font-semibold ${
                        requireHumanOverride
                          ? "text-[var(--axiom-accent)]"
                          : "text-[var(--axiom-warn)]"
                      }`}
                    >
                      {requireHumanOverride ? "TRUE" : "FALSE"}
                    </span>
                  </button>
                </div>
              </div>

              <pre className="mt-4 overflow-x-auto rounded border border-[var(--axiom-border)] bg-[#0D0F10] p-3 font-mono-tabular text-[11px] leading-relaxed text-[var(--axiom-ink)]">
                <code>{`{
  "maxSpendUsdc": 100.00,
  "maxSlippageBps": ${maxSlippageBps},
  "x402CycleCapUsdc": ${x402BudgetUsdc.toFixed(2)},
  "haltOnEnsRevocation": ${requireEnsActive},
  "humanApprovalOverLimit": ${requireHumanOverride},
  "hcsDecisionLogging": true
}`}</code>
              </pre>

              <div className="mt-3 flex items-center gap-2.5 rounded border border-[var(--axiom-border)] bg-[var(--axiom-bg)] px-3 py-2.5 text-xs">
                {requireEnsActive && maxSlippageBps <= 200 ? (
                  <ShieldCheck className="h-4 w-4 shrink-0 text-[var(--axiom-accent)]" />
                ) : (
                  <AlertOctagon className="h-4 w-4 shrink-0 text-[var(--axiom-warn)]" />
                )}
                <span className="font-mono-tabular font-semibold text-[var(--axiom-ink)]">
                  {policyStatus}
                </span>
              </div>
            </div>
          </ScrollReveal>
        </div>
      </div>
    </section>
  );
}
