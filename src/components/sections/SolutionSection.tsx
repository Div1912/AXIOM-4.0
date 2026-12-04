"use client";

import { useState } from "react";
import { Check, Minus } from "lucide-react";

const CAPABILITIES = [
  {
    id: "anticipate",
    index: "01",
    title: "Anticipate financial problems before they occur.",
    detail:
      "Monitors treasury cashflow curves and cross-chain balance projections ahead of payment cutoffs so obligations never force panicked market orders.",
    coords: { x: 110, y: 78 },
    line: "M 190 92 L 265 142",
  },
  {
    id: "construct",
    index: "02",
    title: "Discover and construct suitable financial strategies.",
    detail:
      "Synthesizes local SaucerSwap routes, Unichain/Uniswap external sourcing, and hybrid split executions filtered by qualified contract capabilities.",
    coords: { x: 450, y: 78 },
    line: "M 370 92 L 295 142",
  },
  {
    id: "challenge",
    index: "03",
    title: "Challenge assumptions and verify financial decisions.",
    detail:
      "Runs adversarial twin simulations and neuro-symbolic proof checks against slippage, deadline, and ENSv2 evidence freshness constraints before signing.",
    coords: { x: 110, y: 242 },
    line: "M 190 228 L 265 178",
  },
  {
    id: "recover",
    index: "04",
    title: "Recover from failures and improve through experience.",
    detail:
      "Re-routes residual shortfalls after partial fills or relay delays, anchors decision evidence on Hedera HCS, and calibrates Bayesian priors from outcomes.",
    coords: { x: 450, y: 242 },
    line: "M 370 228 L 295 178",
  },
] as const;

const COMPARISON_ROWS = [
  {
    dimension: "Decision logic",
    bot: "Static if-then triggers",
    axiom: "Neuro-symbolic strategy synthesis + adversarial proof",
  },
  {
    dimension: "Information spend",
    bot: "Blind polling or stale cached quotes",
    axiom: "EVSI-rational x402 acquisition when expected gain > cost",
  },
  {
    dimension: "Failure response",
    bot: "Reverts repeatedly or drains slippage",
    axiom: "Objective-level recovery or deterministic safe halt",
  },
  {
    dimension: "Post-execution loop",
    bot: "None — repeats identical mistakes",
    axiom: "HCS decision records + counterfactual regret calibration",
  },
];

export function SolutionSection() {
  const [activeId, setActiveId] = useState<string>("anticipate");
  const activeCap =
    CAPABILITIES.find((c) => c.id === activeId) ?? CAPABILITIES[0];

  return (
    <section
      aria-labelledby="solution-heading"
      className="border-b border-[var(--axiom-border)] bg-[var(--axiom-bg-alt)] py-20 lg:py-28"
    >
      <div className="axiom-container">
        <div className="grid grid-cols-1 gap-8 lg:grid-cols-12 lg:items-end">
          <div className="lg:col-span-7">
            <h2
              id="solution-heading"
              className="font-display text-[clamp(2rem,3.4vw,3rem)] font-bold leading-[1.1] tracking-[-0.025em] text-[var(--axiom-ink)]"
            >
              Not another DeFi bot. A financial intelligence engine.
            </h2>
          </div>
          <div className="lg:col-span-5">
            <p className="text-base leading-relaxed text-[var(--axiom-ink-secondary)]">
              AXIOM converts a treasury objective into an independently
              constructed, adversarially verified, and adaptable execution
              strategy. Its value is autonomous financial reasoning, not blind
              transaction automation.
            </p>
          </div>
        </div>

        {/* Interactive Convergent Visual System */}
        <div className="mt-12 grid grid-cols-1 gap-8 lg:grid-cols-12 lg:items-stretch">
          {/* Left: 4 Capabilities Selector */}
          <div className="flex flex-col justify-between gap-3 lg:col-span-5">
            {CAPABILITIES.map((cap) => {
              const selected = cap.id === activeId;
              return (
                <button
                  key={cap.id}
                  type="button"
                  onClick={() => setActiveId(cap.id)}
                  aria-pressed={selected}
                  className={`w-full rounded-md border px-5 py-4 text-left transition-colors ${
                    selected
                      ? "border-[var(--axiom-accent)] bg-[var(--axiom-surface)]"
                      : "border-[var(--axiom-border)] bg-[var(--axiom-bg)] hover:border-[var(--axiom-border-strong)]"
                  }`}
                >
                  <div className="flex items-start gap-3.5">
                    <span
                      className={`mt-0.5 font-mono-tabular text-xs font-semibold ${
                        selected
                          ? "text-[var(--axiom-accent)]"
                          : "text-[var(--axiom-ink-secondary)]"
                      }`}
                    >
                      {cap.index}
                    </span>
                    <div className="min-w-0">
                      <h3 className="font-display text-base font-semibold leading-snug text-[var(--axiom-ink)]">
                        {cap.title}
                      </h3>
                      <p className="mt-1.5 text-sm leading-relaxed text-[var(--axiom-ink-secondary)]">
                        {cap.detail}
                      </p>
                    </div>
                  </div>
                </button>
              );
            })}
          </div>

          {/* Right: Convergent Reasoning Diagram + Reasoning vs Automation Table */}
          <div className="flex flex-col justify-between gap-6 lg:col-span-7">
            <div className="rounded-lg border border-[var(--axiom-border)] bg-[#0D0F10] p-4 sm:p-5">
              <div className="flex items-center justify-between border-b border-[var(--axiom-border)] pb-3">
                <span className="font-mono-tabular text-xs text-[var(--axiom-ink)]">
                  CONVERGENT FINANCIAL REASONING SYSTEM
                </span>
                <span className="font-mono-tabular text-xs text-[var(--axiom-accent)]">
                  ACTIVE NODE: {activeCap.index}
                </span>
              </div>

              <svg
                viewBox="0 0 560 320"
                className="mt-3 h-auto w-full"
                role="img"
                aria-label="Diagram connecting AXIOM's four core intelligence capabilities around a single financial objective"
              >
                {/* Connecting lines */}
                {CAPABILITIES.map((cap) => {
                  const isActive = cap.id === activeId;
                  return (
                    <path
                      key={cap.id}
                      d={cap.line}
                      fill="none"
                      stroke={isActive ? "#D0F59A" : "#2B302E"}
                      strokeWidth={isActive ? "2" : "1.25"}
                      strokeDasharray={isActive ? "none" : "4 4"}
                    />
                  );
                })}

                {/* Outer 4 Capability Nodes */}
                {CAPABILITIES.map((cap) => {
                  const isActive = cap.id === activeId;
                  return (
                    <g
                      key={cap.id}
                      transform={`translate(${cap.coords.x - 86}, ${cap.coords.y - 42})`}
                      onClick={() => setActiveId(cap.id)}
                      className="cursor-pointer"
                    >
                      <rect
                        width="172"
                        height="84"
                        rx="6"
                        fill={isActive ? "#171A1B" : "#121515"}
                        stroke={isActive ? "#D0F59A" : "#2B302E"}
                        strokeWidth={isActive ? "1.75" : "1"}
                      />
                      <text
                        x="14"
                        y="24"
                        fill={isActive ? "#D0F59A" : "#969C98"}
                        fontSize="10.5"
                        fontWeight="600"
                        fontFamily="var(--font-geist-mono), monospace"
                      >
                        CAPABILITY {cap.index}
                      </text>
                      <text
                        x="14"
                        y="48"
                        fill="#F5F5F2"
                        fontSize="14"
                        fontWeight="600"
                        fontFamily="var(--font-space-grotesk), sans-serif"
                      >
                        {cap.id === "anticipate"
                          ? "Anticipate"
                          : cap.id === "construct"
                            ? "Construct"
                            : cap.id === "challenge"
                              ? "Challenge & Verify"
                              : "Recover & Improve"}
                      </text>
                      <text
                        x="14"
                        y="67"
                        fill="#969C98"
                        fontSize="10.5"
                        fontFamily="var(--font-geist-mono), monospace"
                      >
                        {cap.id === "anticipate"
                          ? "Liquidity horizon"
                          : cap.id === "construct"
                            ? "Qualified routes"
                            : cap.id === "challenge"
                              ? "Adversarial proof"
                              : "Counterfactual loop"}
                      </text>
                    </g>
                  );
                })}

                {/* Central Financial Objective Node */}
                <g transform="translate(200, 118)">
                  <rect
                    width="160"
                    height="84"
                    rx="6"
                    fill="#171A1B"
                    stroke="#D0F59A"
                    strokeWidth="1.5"
                  />
                  <text
                    x="80"
                    y="26"
                    textAnchor="middle"
                    fill="#D0F59A"
                    fontSize="10"
                    fontWeight="600"
                    fontFamily="var(--font-geist-mono), monospace"
                  >
                    ONE OBJECTIVE
                  </text>
                  <text
                    x="80"
                    y="48"
                    textAnchor="middle"
                    fill="#F5F5F2"
                    fontSize="14"
                    fontWeight="700"
                    fontFamily="var(--font-space-grotesk), sans-serif"
                  >
                    100.00 USDC Hedera
                  </text>
                  <text
                    x="80"
                    y="67"
                    textAnchor="middle"
                    fill="#969C98"
                    fontSize="10.5"
                    fontFamily="var(--font-geist-mono), monospace"
                  >
                    Bounded Execution
                  </text>
                </g>
              </svg>
            </div>

            {/* Concise Reasoning vs Automation Comparison Table */}
            <div className="overflow-x-auto rounded-lg border border-[var(--axiom-border)] bg-[var(--axiom-bg)]">
              <table className="w-full border-collapse text-left text-sm">
                <thead>
                  <tr className="border-b border-[var(--axiom-border)] bg-[var(--axiom-surface)]">
                    <th className="px-4 py-3 font-mono-tabular text-xs font-medium text-[var(--axiom-ink-secondary)]">
                      Capability
                    </th>
                    <th className="px-4 py-3 font-mono-tabular text-xs font-medium text-[var(--axiom-ink-secondary)]">
                      Conventional Bot
                    </th>
                    <th className="px-4 py-3 font-mono-tabular text-xs font-semibold text-[var(--axiom-accent)]">
                      AXIOM Judgment
                    </th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[var(--axiom-border)]">
                  {COMPARISON_ROWS.map((row) => (
                    <tr key={row.dimension}>
                      <td className="px-4 py-3 font-medium text-[var(--axiom-ink)]">
                        {row.dimension}
                      </td>
                      <td className="px-4 py-3 text-[var(--axiom-ink-secondary)]">
                        <span className="inline-flex items-center gap-1.5">
                          <Minus className="h-3.5 w-3.5 shrink-0 text-[var(--axiom-ink-secondary)]" />
                          {row.bot}
                        </span>
                      </td>
                      <td className="px-4 py-3 text-[var(--axiom-ink)]">
                        <span className="inline-flex items-center gap-1.5">
                          <Check className="h-3.5 w-3.5 shrink-0 text-[var(--axiom-accent)]" />
                          {row.axiom}
                        </span>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}
