"use client";

import { useState } from "react";
import { AlertTriangle, Unplug, Clock } from "lucide-react";
import { ScrollHorizonLine, ScrollReveal } from "@/components/motion/ScrollReveal";
import { AnimatedMetric } from "@/components/ui/VisualPrimitives";

interface FailureMode {
  id: "fragmented" | "telemetry" | "automation";
  index: string;
  title: string;
  metricLabel: string;
  severityPct: number;
  summary: string;
  highlightNode: "pool" | "feed" | "rule";
  icon: typeof Unplug;
}

const FAILURE_MODES: FailureMode[] = [
  {
    id: "fragmented",
    index: "01",
    title: "Fragmented Capital",
    metricLabel: "80% OFF-HEDERA",
    severityPct: 80,
    summary: "Treasury reserves sit idle on external chains while payouts lock locally.",
    highlightNode: "pool",
    icon: Unplug,
  },
  {
    id: "telemetry",
    index: "02",
    title: "Stale Telemetry",
    metricLabel: "UNVERIFIED TTL",
    severityPct: 68,
    summary: "Outdated prices and ambiguous relay ETAs corrupt route assumptions.",
    highlightNode: "feed",
    icon: Clock,
  },
  {
    id: "automation",
    index: "03",
    title: "Brittle Cron Bots",
    metricLabel: "0% RECOVERY",
    severityPct: 95,
    summary: "Predetermined scripts fail silently when pool depth contracts.",
    highlightNode: "rule",
    icon: AlertTriangle,
  },
];

export function ProblemSection() {
  const [activeId, setActiveId] = useState<FailureMode["id"]>("fragmented");
  const activeMode =
    FAILURE_MODES.find((f) => f.id === activeId) ?? FAILURE_MODES[0];

  return (
    <section
      id="product"
      aria-labelledby="problem-heading"
      className="axiom-glass-section relative border-b border-[var(--axiom-border)] py-20 lg:py-24"
    >
      <ScrollHorizonLine className="absolute top-0 left-0 right-0" />
      <div className="axiom-container grid grid-cols-1 items-start gap-10 lg:grid-cols-12 lg:gap-12">
        {/* Left: Compact Failure-Mode Cards */}
        <div className="min-w-0 lg:col-span-5">
          <ScrollReveal variant="up" once={true} amount={0.15}>
            <h2
              id="problem-heading"
              className="font-display text-[clamp(1.9rem,3.1vw,2.75rem)] font-bold leading-[1.08] tracking-[-0.025em] text-[var(--axiom-ink)]"
            >
              Capital is fragmented. Legacy rules break first.
            </h2>
            <p className="mt-3 text-sm leading-relaxed text-[var(--axiom-ink-secondary)]">
              Select a bottleneck to inspect where conventional treasury scripts
              fail before settlement.
            </p>
          </ScrollReveal>

          <div className="mt-7 space-y-3">
            {FAILURE_MODES.map((item, idx) => {
              const Icon = item.icon;
              const selected = item.id === activeMode.id;
              return (
                <ScrollReveal
                  key={item.id}
                  variant="left"
                  delay={idx * 0.06}
                  once={true}
                  amount={0.15}
                >
                  <button
                    type="button"
                    onClick={() => setActiveId(item.id)}
                    onMouseEnter={() => setActiveId(item.id)}
                    aria-pressed={selected}
                    className={`w-full rounded-md border p-4 text-left transition-colors ${
                      selected
                        ? "border-[var(--axiom-warn)] bg-[#171A1B]/90"
                        : "border-[var(--axiom-border)] bg-[#0D0F10]/70 hover:border-[var(--axiom-border-strong)]"
                    }`}
                  >
                    <div className="flex items-center justify-between gap-3">
                      <div className="flex items-center gap-2.5">
                        <Icon
                          className={`h-4 w-4 ${
                            selected
                              ? "text-[var(--axiom-warn)]"
                              : "text-[var(--axiom-ink-secondary)]"
                          }`}
                        />
                        <span className="font-display text-base font-semibold text-[var(--axiom-ink)]">
                          {item.index}. {item.title}
                        </span>
                      </div>
                      <span
                        className={`rounded border px-2 py-0.5 font-mono-tabular text-[10px] font-semibold ${
                          selected
                            ? "border-[var(--axiom-warn)]/50 bg-[var(--axiom-warn-dim)] text-[var(--axiom-warn)]"
                            : "border-[var(--axiom-border)] bg-[var(--axiom-surface)] text-[var(--axiom-ink-secondary)]"
                        }`}
                      >
                        {item.metricLabel}
                      </span>
                    </div>

                    <p className="mt-2 text-xs leading-snug text-[var(--axiom-ink-secondary)]">
                      {item.summary}
                    </p>

                    {/* Severity progress bar */}
                    <div className="mt-3 h-1 w-full overflow-hidden rounded-full bg-[var(--axiom-border)]">
                      <div
                        className="h-full rounded-full transition-transform duration-300 origin-left"
                        style={{
                          transform: `scaleX(${item.severityPct / 100})`,
                          backgroundColor: selected ? "#E5B85C" : "#969C98",
                        }}
                      />
                    </div>
                  </button>
                </ScrollReveal>
              );
            })}
          </div>
        </div>

        {/* Right: Live Obligation Gap Visualizer */}
        <ScrollReveal
          variant="scale"
          delay={0.08}
          once={true}
          amount={0.12}
          className="min-w-0 lg:col-span-7"
        >
          <div className="rounded-lg border border-[var(--axiom-border)] bg-[#121515]/80 p-5 sm:p-6">
            {/* Top Telemetry Header + Live Deficit Bar */}
            <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[var(--axiom-border)] pb-4">
              <div>
                <div className="font-mono-tabular text-[11px] text-[var(--axiom-ink-secondary)]">
                  LIVE SCENARIO BASELINE // T-10m CUTOFF
                </div>
                <div className="mt-1 flex items-baseline gap-2">
                  <AnimatedMetric
                    value={20}
                    decimals={2}
                    suffix=" USDC"
                    className="text-xl font-bold text-[var(--axiom-ink)]"
                  />
                  <span className="font-mono-tabular text-xs text-[var(--axiom-ink-secondary)]">
                    / 100.00 USDC REQUIRED
                  </span>
                </div>
              </div>

              <span className="rounded border border-[var(--axiom-warn)]/45 bg-[var(--axiom-warn-dim)] px-3 py-1 font-mono-tabular text-xs font-semibold text-[var(--axiom-warn)]">
                80.00 USDC DEFICIT
              </span>
            </div>

            {/* Balance Gap Bar */}
            <div className="mt-4">
              <div className="flex justify-between font-mono-tabular text-[10px] text-[var(--axiom-ink-secondary)]">
                <span>LOCAL LIQUIDITY: 20%</span>
                <span className="text-[var(--axiom-warn)]">UNFUNDED GAP: 80%</span>
              </div>
              <div className="mt-1.5 flex h-2 w-full overflow-hidden rounded-full bg-[#0D0F10]">
                <div className="w-[20%] bg-[var(--axiom-accent)]" />
                <div className="w-[80%] border-l border-[#0D0F10] bg-[var(--axiom-warn)]/35" />
              </div>
            </div>

            {/* Interactive SVG Failure Schematic */}
            <div className="mt-5 overflow-hidden rounded border border-[var(--axiom-border)] bg-[#0D0F10] p-3">
              <svg
                viewBox="0 0 560 320"
                className="h-auto w-full"
                role="img"
                aria-label="Interactive failure mode schematic linking fragmented pools, stale quotes, and brittle rules to a 100 USDC Hedera obligation"
              >
                <line
                  x1="280"
                  y1="14"
                  x2="280"
                  y2="306"
                  stroke="#2B302E"
                  strokeDasharray="4 4"
                />
                <text
                  x="130"
                  y="24"
                  textAnchor="middle"
                  fill="#969C98"
                  fontSize="10"
                  fontFamily="var(--font-geist-mono), monospace"
                >
                  DISTRIBUTED POOLS &amp; FEEDS
                </text>
                <text
                  x="430"
                  y="24"
                  textAnchor="middle"
                  fill="#969C98"
                  fontSize="10"
                  fontFamily="var(--font-geist-mono), monospace"
                >
                  SETTLEMENT TARGET
                </text>

                {/* Pool 1: Local Hedera */}
                <g transform="translate(24, 42)">
                  <rect
                    width="212"
                    height="66"
                    rx="5"
                    fill="#171A1B"
                    stroke={
                      activeMode.highlightNode === "rule" ? "#E5B85C" : "#2B302E"
                    }
                    strokeWidth={activeMode.highlightNode === "rule" ? "1.5" : "1"}
                  />
                  <text
                    x="14"
                    y="23"
                    fill="#F5F5F2"
                    fontSize="12"
                    fontWeight="600"
                    fontFamily="var(--font-space-grotesk), sans-serif"
                  >
                    Hedera Treasury
                  </text>
                  <text
                    x="14"
                    y="41"
                    fill="#D0F59A"
                    fontSize="11"
                    fontFamily="var(--font-geist-mono), monospace"
                  >
                    20.00 USDC Ready
                  </text>
                  <text
                    x="14"
                    y="56"
                    fill="#969C98"
                    fontSize="10"
                    fontFamily="var(--font-geist-sans), sans-serif"
                  >
                    {activeMode.highlightNode === "rule"
                      ? "Static swaps spike past 1.50% limit"
                      : "Insufficient alone for 100 USDC payout"}
                  </text>
                </g>

                {/* Pool 2: Unichain Reserve */}
                <g transform="translate(24, 124)">
                  <rect
                    width="212"
                    height="66"
                    rx="5"
                    fill="#171A1B"
                    stroke={
                      activeMode.highlightNode === "pool" ? "#E5B85C" : "#2B302E"
                    }
                    strokeWidth={activeMode.highlightNode === "pool" ? "1.5" : "1"}
                  />
                  <text
                    x="14"
                    y="23"
                    fill="#F5F5F2"
                    fontSize="12"
                    fontWeight="600"
                    fontFamily="var(--font-space-grotesk), sans-serif"
                  >
                    Unichain Reserve (Uniswap)
                  </text>
                  <text
                    x="14"
                    y="41"
                    fill="#7CC4FA"
                    fontSize="11"
                    fontFamily="var(--font-geist-mono), monospace"
                  >
                    External Capital Pool
                  </text>
                  <text
                    x="14"
                    y="56"
                    fill="#E5B85C"
                    fontSize="10"
                    fontFamily="var(--font-geist-sans), sans-serif"
                  >
                    Relay latency variance (4m–13m)
                  </text>
                </g>

                {/* Pool 3: Unverified Feeds */}
                <g transform="translate(24, 206)">
                  <rect
                    width="212"
                    height="66"
                    rx="5"
                    fill="#121515"
                    stroke={
                      activeMode.highlightNode === "feed" ? "#E86D6D" : "#E86D6D"
                    }
                    strokeOpacity={activeMode.highlightNode === "feed" ? "1" : "0.45"}
                    strokeWidth={activeMode.highlightNode === "feed" ? "1.75" : "1"}
                    strokeDasharray="4 3"
                  />
                  <text
                    x="14"
                    y="23"
                    fill="#F5F5F2"
                    fontSize="12"
                    fontWeight="600"
                    fontFamily="var(--font-space-grotesk), sans-serif"
                  >
                    Unverified Quote Feeds
                  </text>
                  <text
                    x="14"
                    y="41"
                    fill="#E86D6D"
                    fontSize="11"
                    fontFamily="var(--font-geist-mono), monospace"
                  >
                    Stale / Contradictory TTL
                  </text>
                  <text
                    x="14"
                    y="56"
                    fill="#969C98"
                    fontSize="10"
                    fontFamily="var(--font-geist-sans), sans-serif"
                  >
                    Cron triggers execute blind
                  </text>
                </g>

                {/* Animated Risk Links */}
                <path
                  d="M 236 75 L 330 132"
                  stroke={activeMode.highlightNode === "rule" ? "#E5B85C" : "#3C4340"}
                  strokeWidth="1.5"
                  className={
                    activeMode.highlightNode === "rule" ? "anim-signal-flow" : ""
                  }
                />
                <path
                  d="M 236 157 L 330 157"
                  stroke={activeMode.highlightNode === "pool" ? "#E5B85C" : "#3C4340"}
                  strokeWidth="1.5"
                  className={
                    activeMode.highlightNode === "pool" ? "anim-signal-flow" : ""
                  }
                />
                <path
                  d="M 236 239 L 330 185"
                  stroke="#E86D6D"
                  strokeWidth={activeMode.highlightNode === "feed" ? "2" : "1.2"}
                  className="anim-signal-flow"
                />

                {/* Obligation Card */}
                <g transform="translate(330, 82)">
                  <rect
                    width="206"
                    height="156"
                    rx="6"
                    fill="#171A1B"
                    stroke="#D0F59A"
                    strokeWidth="1.5"
                  />
                  <rect
                    x="14"
                    y="14"
                    width="178"
                    height="24"
                    rx="3"
                    fill="rgba(208, 245, 154, 0.12)"
                  />
                  <text
                    x="103"
                    y="30"
                    textAnchor="middle"
                    fill="#D0F59A"
                    fontSize="10"
                    fontWeight="600"
                    fontFamily="var(--font-geist-mono), monospace"
                  >
                    HARD DEADLINE: 10m 00s
                  </text>
                  <text
                    x="16"
                    y="62"
                    fill="#969C98"
                    fontSize="10"
                    fontFamily="var(--font-geist-mono), monospace"
                  >
                    HEDERA PAYOUT TARGET
                  </text>
                  <text
                    x="16"
                    y="88"
                    fill="#F5F5F2"
                    fontSize="22"
                    fontWeight="700"
                    fontFamily="var(--font-geist-mono), monospace"
                  >
                    100.00 USDC
                  </text>
                  <line x1="16" y1="104" x2="190" y2="104" stroke="#2B302E" />
                  <text
                    x="16"
                    y="124"
                    fill="#969C98"
                    fontSize="11"
                    fontFamily="var(--font-geist-mono), monospace"
                  >
                    Existing: 20.00 USDC
                  </text>
                  <text
                    x="16"
                    y="142"
                    fill="#E5B85C"
                    fontSize="11"
                    fontWeight="600"
                    fontFamily="var(--font-geist-mono), monospace"
                  >
                    Shortfall: 80.00 USDC
                  </text>
                </g>
              </svg>
            </div>
          </div>
        </ScrollReveal>
      </div>
    </section>
  );
}
