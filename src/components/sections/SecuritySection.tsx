"use client";

import { useState } from "react";
import { Lock, ShieldCheck, AlertOctagon } from "lucide-react";
import { SECURITY_CONTROLS } from "@/lib/axiom-data";

export function SecuritySection() {
  const [maxSlippageBps, setMaxSlippageBps] = useState<number>(150);
  const [x402BudgetUsdc, setX402BudgetUsdc] = useState<number>(0.5);
  const [requireEnsActive, setRequireEnsActive] = useState<boolean>(true);
  const [requireHumanOverride, setRequireHumanOverride] = useState<boolean>(true);

  const policyStatus = !requireEnsActive
    ? "WEAKENED — ENSv2 revocation check disabled in sample"
    : maxSlippageBps > 200
      ? "ELEVATED RISK — Slippage ceiling above 2.00% threshold"
      : "ENFORCED — Deterministic treasury bounds active";

  return (
    <section
      id="security"
      aria-labelledby="security-heading"
      className="border-b border-[var(--axiom-border)] bg-[var(--axiom-bg)] py-20 lg:py-28"
    >
      <div className="axiom-container grid grid-cols-1 gap-12 lg:grid-cols-12 lg:items-start">
        {/* Left 7 Cols: 10 Deterministic Security Controls */}
        <div className="min-w-0 lg:col-span-7">
          <h2
            id="security-heading"
            className="font-display text-[clamp(2rem,3.4vw,3rem)] font-bold leading-[1.1] tracking-[-0.025em] text-[var(--axiom-ink)]"
          >
            Autonomous decisions. Accountable execution.
          </h2>
          <p className="mt-3 max-w-[60ch] text-base text-[var(--axiom-ink-secondary)]">
            Autonomous intelligence operates strictly inside deterministic
            financial boundaries. Policies are enforced independently of
            strategy generation, and every decision emits verifiable HCS proof.
          </p>

          <div className="mt-8 grid grid-cols-1 gap-px overflow-hidden rounded-lg border border-[var(--axiom-border)] bg-[var(--axiom-border)] sm:grid-cols-2">
            {SECURITY_CONTROLS.map((ctrl, idx) => (
              <div
                key={ctrl.id}
                className="flex flex-col justify-between bg-[var(--axiom-bg-alt)] p-4 sm:p-5"
              >
                <div>
                  <div className="flex items-center justify-between gap-2 font-mono-tabular text-[11px] text-[var(--axiom-ink-secondary)]">
                    <span>{String(idx + 1).padStart(2, "0")}</span>
                    <span>{ctrl.layer.toUpperCase()}</span>
                  </div>
                  <h3 className="mt-2 font-display text-[15px] font-semibold text-[var(--axiom-ink)]">
                    {ctrl.title}
                  </h3>
                  <p className="mt-1.5 text-sm leading-relaxed text-[var(--axiom-ink-secondary)]">
                    {ctrl.mechanism}
                  </p>
                </div>
              </div>
            ))}
          </div>
        </div>

        {/* Right 5 Cols: Compact Interactive Example Policy Interface */}
        <div className="min-w-0 lg:sticky lg:top-24 lg:col-span-5">
          <div className="rounded-lg border border-[var(--axiom-border-strong)] bg-[var(--axiom-bg-alt)] p-5 sm:p-6">
            <div className="flex items-center justify-between border-b border-[var(--axiom-border)] pb-3.5">
              <div className="flex items-center gap-2 font-mono-tabular text-xs font-semibold text-[var(--axiom-ink)]">
                <Lock className="h-4 w-4 text-[var(--axiom-accent)]" />
                <span>EXAMPLE POLICY BOUNDARY</span>
              </div>
              <span className="rounded border border-[var(--axiom-border)] bg-[var(--axiom-surface)] px-2 py-0.5 font-mono-tabular text-[10px] text-[var(--axiom-ink-secondary)]">
                SIMULATED CONFIG
              </span>
            </div>

            {/* Interactive Controls */}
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
                    x402 intelligence budget / cycle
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
                  className="flex min-h-[42px] w-full items-center justify-between rounded border border-[var(--axiom-border)] bg-[var(--axiom-surface)] px-3.5 text-xs transition-colors hover:border-[var(--axiom-border-strong)]"
                >
                  <span className="text-[var(--axiom-ink)]">
                    Halt if ENSv2 provider key revoked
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
                  className="flex min-h-[42px] w-full items-center justify-between rounded border border-[var(--axiom-border)] bg-[var(--axiom-surface)] px-3.5 text-xs transition-colors hover:border-[var(--axiom-border-strong)]"
                >
                  <span className="text-[var(--axiom-ink)]">
                    Require human sign-off above 100 USDC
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

            {/* Deterministic Policy JSON Preview */}
            <pre className="mt-4 overflow-x-auto rounded border border-[var(--axiom-border)] bg-[#0D0F10] p-3.5 font-mono-tabular text-[11.5px] leading-relaxed text-[var(--axiom-ink)]">
              <code>{`{
  "treasurySpendLimitUsdc": 100.00,
  "maxSlippageBps": ${maxSlippageBps},
  "x402CycleBudgetUsdc": ${x402BudgetUsdc.toFixed(2)},
  "allowedProtocols": ["hedera", "saucerswap", "uniswap"],
  "haltOnEnsRevocation": ${requireEnsActive},
  "humanApprovalOverLimit": ${requireHumanOverride},
  "hcsDecisionLogging": true
}`}</code>
            </pre>

            <div className="mt-4 flex items-start gap-2.5 rounded border border-[var(--axiom-border)] bg-[var(--axiom-bg)] p-3 text-xs">
              {requireEnsActive && maxSlippageBps <= 200 ? (
                <ShieldCheck className="mt-0.5 h-4 w-4 shrink-0 text-[var(--axiom-accent)]" />
              ) : (
                <AlertOctagon className="mt-0.5 h-4 w-4 shrink-0 text-[var(--axiom-warn)]" />
              )}
              <div>
                <div className="font-mono-tabular font-semibold text-[var(--axiom-ink)]">
                  {policyStatus}
                </div>
                <p className="mt-1 text-[var(--axiom-ink-secondary)]">
                  Example policy interface illustrates boundary enforcement.
                  Security claims describe design controls rather than third-party
                  audit certification.
                </p>
              </div>
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}
