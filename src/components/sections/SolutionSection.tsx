"use client";

import { useState } from "react";
import { Check, Minus, ArrowRight } from "lucide-react";
import { ScrollHorizonLine, ScrollReveal } from "@/components/motion/ScrollReveal";
import { SpecTooltip } from "@/components/ui/VisualPrimitives";

const CAPABILITIES = [
  {
    id: "anticipate",
    index: "01",
    title: "Anticipate",
    subtitle: "Detects treasury deficits early across payout horizons.",
    metricBadge: "HORIZON: T-600s",
    detail:
      "Continuously forecasts destination cashflow curves against payout windows before urgency forces adverse market slippage.",
    coords: { x: 110, y: 74 },
    line: "M 196 86 L 260 132",
  },
  {
    id: "construct",
    index: "02",
    title: "Construct",
    subtitle: "Synthesizes local, external, and split funding routes.",
    metricBadge: "3 PATHWAYS",
    detail:
      "Evaluates SaucerSwap liquidity, Unichain/Uniswap swaps, and hybrid split executions inside approved contract boundaries.",
    coords: { x: 450, y: 74 },
    line: "M 364 86 L 300 132",
  },
  {
    id: "challenge",
    index: "03",
    title: "Challenge & Verify",
    subtitle: "Prices EVSI probes via x402 and proves bounds.",
    metricBadge: "EVSI > FEE",
    detail:
      "Simulates liquidity shock and relay delays adversarially; proves compliance against slippage and deadline guardrails prior to dispatch.",
    coords: { x: 110, y: 234 },
    line: "M 196 222 L 260 176",
  },
  {
    id: "recover",
    index: "04",
    title: "Recover & Improve",
    subtitle: "Re-routes partial execution and calibrates priors on HCS.",
    metricBadge: "HCS LOOP",
    detail:
      "Recomputes around residual balances if a cross-chain leg stalls and updates Bayesian market priors from verified receipts.",
    coords: { x: 450, y: 234 },
    line: "M 364 222 L 300 176",
  },
] as const;

const COMPARISON_ROWS = [
  {
    dimension: "Discovery",
    bot: "Fixed cron trigger",
    axiom: "Proactive shortfall horizon",
  },
  {
    dimension: "Telemetry",
    bot: "Blind RPC polling",
    axiom: "EVSI-justified x402 probes",
  },
  {
    dimension: "Verification",
    bot: "Assumes success",
    axiom: "Digital Twin + proof gate",
  },
  {
    dimension: "Recovery",
    bot: "Aborts / duplicates",
    axiom: "Residual-aware replanning",
  },
];

export function SolutionSection() {
  const [activeId, setActiveId] = useState<string>("anticipate");
  const activeCap =
    CAPABILITIES.find((c) => c.id === activeId) ?? CAPABILITIES[0];

  return (
    <section
      aria-labelledby="solution-heading"
      className="axiom-glass-section-alt relative border-b border-[var(--axiom-border)] py-20 lg:py-24"
    >
      <ScrollHorizonLine className="absolute top-0 left-0 right-0" />
      <div className="axiom-container">
        <ScrollReveal variant="up" amount={0.18}>
          <div className="flex flex-col justify-between gap-4 lg:flex-row lg:items-end">
            <h2
              id="solution-heading"
              className="font-display text-[clamp(1.9rem,3.2vw,2.85rem)] font-bold leading-[1.08] tracking-[-0.025em] text-[var(--axiom-ink)]"
            >
              Not a static bot. A reasoning engine.
            </h2>
            <p className="max-w-[44ch] text-sm text-[var(--axiom-ink-secondary)]">
              Turns deadline treasury objectives into adversarially proven
              execution paths.
            </p>
          </div>
        </ScrollReveal>

        <ScrollReveal variant="scale" delay={0.08} amount={0.12}>
          <div className="mt-10 grid grid-cols-1 gap-6 lg:grid-cols-12 lg:items-stretch">
            {/* Left: 4 Compact Capability Triggers + Visual Before/After */}
            <div className="flex flex-col justify-between gap-4 lg:col-span-5">
              <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2 lg:grid-cols-1">
                {CAPABILITIES.map((cap) => {
                  const selected = cap.id === activeId;
                  return (
                    <button
                      key={cap.id}
                      type="button"
                      onClick={() => setActiveId(cap.id)}
                      onMouseEnter={() => setActiveId(cap.id)}
                      aria-pressed={selected}
                      className={`w-full rounded-md border px-4 py-3.5 text-left transition-colors ${
                        selected
                          ? "border-[var(--axiom-accent)] bg-[#171A1B]/90"
                          : "border-[var(--axiom-border)] bg-[#0D0F10]/70 hover:border-[var(--axiom-border-strong)]"
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <div className="flex items-center gap-2.5">
                          <span
                            className={`font-mono-tabular text-xs font-semibold ${
                              selected
                                ? "text-[var(--axiom-accent)]"
                                : "text-[var(--axiom-ink-secondary)]"
                            }`}
                          >
                            {cap.index}
                          </span>
                          <span className="font-display text-[15px] font-semibold text-[var(--axiom-ink)]">
                            {cap.title}
                          </span>
                        </div>
                        <span className="font-mono-tabular text-[10px] text-[var(--axiom-ice)]">
                          {cap.metricBadge}
                        </span>
                      </div>
                      <p className="mt-1 text-xs text-[var(--axiom-ink-secondary)]">
                        {cap.subtitle}
                      </p>
                    </button>
                  );
                })}
              </div>

              {/* Compact Before / After Comparison Matrix */}
              <div className="overflow-hidden rounded-lg border border-[var(--axiom-border)] bg-[#0D0F10]/85">
                <div className="grid grid-cols-3 border-b border-[var(--axiom-border)] bg-[var(--axiom-surface)] px-3.5 py-2 font-mono-tabular text-[10px] font-semibold">
                  <span className="text-[var(--axiom-ink-secondary)]">DIMENSION</span>
                  <span className="text-[var(--axiom-ink-secondary)]">LEGACY BOT</span>
                  <span className="text-[var(--axiom-accent)]">AXIOM</span>
                </div>
                <div className="divide-y divide-[var(--axiom-border)]">
                  {COMPARISON_ROWS.map((row) => (
                    <div
                      key={row.dimension}
                      className="grid grid-cols-3 items-center gap-2 px-3.5 py-2.5 text-xs"
                    >
                      <span className="font-medium text-[var(--axiom-ink)]">
                        {row.dimension}
                      </span>
                      <span className="inline-flex items-center gap-1 text-[11px] text-[var(--axiom-ink-secondary)]">
                        <Minus className="h-3 w-3 shrink-0 text-[var(--axiom-ink-secondary)]" />
                        {row.bot}
                      </span>
                      <span className="inline-flex items-center gap-1 text-[11px] font-medium text-[var(--axiom-ink)]">
                        <Check className="h-3 w-3 shrink-0 text-[var(--axiom-accent)]" />
                        {row.axiom}
                      </span>
                    </div>
                  ))}
                </div>
              </div>
            </div>

            {/* Right: Convergent Interactive Diagram + Active Inspector */}
            <div className="flex flex-col justify-between rounded-lg border border-[var(--axiom-border)] bg-[#0D0F10]/85 p-4 sm:p-5 lg:col-span-7">
              <div className="flex items-center justify-between border-b border-[var(--axiom-border)] pb-3">
                <span className="font-mono-tabular text-xs font-medium text-[var(--axiom-ink)]">
                  CONVERGENT FINANCIAL REASONING SYSTEM
                </span>
                <div className="flex items-center gap-2">
                  <span className="font-mono-tabular text-xs text-[var(--axiom-accent)]">
                    ACTIVE: {activeCap.index}
                  </span>
                  <SpecTooltip
                    label="Inspect active capability detail"
                    content={activeCap.detail}
                  />
                </div>
              </div>

              <svg
                viewBox="0 0 560 310"
                className="my-3 h-auto w-full"
                role="img"
                aria-label="Diagram connecting AXIOM's four core intelligence capabilities around a single financial objective"
              >
                {CAPABILITIES.map((cap) => {
                  const isActive = cap.id === activeId;
                  return (
                    <path
                      key={cap.id}
                      d={cap.line}
                      fill="none"
                      stroke={isActive ? "#D0F59A" : "#2B302E"}
                      strokeWidth={isActive ? "2" : "1.25"}
                      className={isActive ? "anim-signal-flow" : ""}
                    />
                  );
                })}

                {CAPABILITIES.map((cap) => {
                  const isActive = cap.id === activeId;
                  return (
                    <g
                      key={cap.id}
                      transform={`translate(${cap.coords.x - 86}, ${cap.coords.y - 38})`}
                      onClick={() => setActiveId(cap.id)}
                      className="cursor-pointer"
                    >
                      <rect
                        width="172"
                        height="76"
                        rx="6"
                        fill={isActive ? "#1D2122" : "#121515"}
                        stroke={isActive ? "#D0F59A" : "#2B302E"}
                        strokeWidth={isActive ? "1.75" : "1"}
                      />
                      <text
                        x="14"
                        y="22"
                        fill={isActive ? "#D0F59A" : "#969C98"}
                        fontSize="10"
                        fontWeight="600"
                        fontFamily="var(--font-geist-mono), monospace"
                      >
                        {`${cap.index} // ${cap.metricBadge}`}
                      </text>
                      <text
                        x="14"
                        y="46"
                        fill="#F5F5F2"
                        fontSize="14"
                        fontWeight="600"
                        fontFamily="var(--font-space-grotesk), sans-serif"
                      >
                        {cap.title}
                      </text>
                      <text
                        x="14"
                        y="64"
                        fill="#969C98"
                        fontSize="10"
                        fontFamily="var(--font-geist-mono), monospace"
                      >
                        {isActive ? "SELECTED" : "CLICK TO INSPECT"}
                      </text>
                    </g>
                  );
                })}

                <g transform="translate(200, 114)">
                  <rect
                    width="160"
                    height="82"
                    rx="6"
                    fill="#171A1B"
                    stroke="#AFDDFF"
                    strokeWidth="1.5"
                  />
                  <text
                    x="80"
                    y="24"
                    textAnchor="middle"
                    fill="#AFDDFF"
                    fontSize="10"
                    fontWeight="600"
                    fontFamily="var(--font-geist-mono), monospace"
                  >
                    SINGLE OBJECTIVE
                  </text>
                  <text
                    x="80"
                    y="47"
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
                    y="66"
                    textAnchor="middle"
                    fill="#D0F59A"
                    fontSize="10"
                    fontFamily="var(--font-geist-mono), monospace"
                  >
                    Verified &amp; Recoverable
                  </text>
                </g>
              </svg>

              {/* Active Detail Strip */}
              <div className="flex items-start justify-between gap-3 rounded border border-[var(--axiom-border)] bg-[var(--axiom-surface)] p-3.5">
                <div className="min-w-0">
                  <div className="flex items-center gap-2 font-mono-tabular text-xs font-semibold text-[var(--axiom-accent)]">
                    <span>{activeCap.index}.</span>
                    <span className="text-[var(--axiom-ink)]">{activeCap.title}</span>
                    <ArrowRight className="h-3 w-3 text-[var(--axiom-accent)]" />
                    <span className="text-[var(--axiom-ice)]">{activeCap.metricBadge}</span>
                  </div>
                  <p className="mt-1 text-xs leading-relaxed text-[var(--axiom-ink-secondary)]">
                    {activeCap.detail}
                  </p>
                </div>
              </div>
            </div>
          </div>
        </ScrollReveal>
      </div>
    </section>
  );
}
