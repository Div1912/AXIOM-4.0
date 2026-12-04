"use client";

import { useState } from "react";
import { AlertCircle, CheckCircle2, ArrowRight, Globe, Cpu, Landmark } from "lucide-react";
import { ScrollHorizonLine, ScrollReveal } from "@/components/motion/ScrollReveal";
import { SpecTooltip } from "@/components/ui/VisualPrimitives";

type PathwayId = "local" | "cross-chain" | "mixed";

const PATHWAYS: Record<
  PathwayId,
  {
    label: string;
    cost: string;
    timing: string;
    latencyScorePct: number;
    uncertainty: string;
    constraintNote: string;
    integrationScope: string;
    layersActive: string[];
    splitLabel: string;
  }
> = {
  local: {
    label: "Local Pathway",
    cost: "0.44 USDC",
    timing: "42s finality",
    latencyScorePct: 14,
    uncertainty: "SaucerSwap pool depth variance",
    constraintNote: "Optimal while Hedera depth clears <= 1.50% slippage",
    integrationScope: "Tested Hedera + SaucerSwap settlement",
    layersActive: ["identity", "settlement"],
    splitLabel: "80 LOCAL / 0 EXT",
  },
  "cross-chain": {
    label: "Cross-Chain",
    cost: "1.06 USDC",
    timing: "4m 45s relay",
    latencyScorePct: 62,
    uncertainty: "Relay ETA variance (+/- 195s)",
    constraintNote: "Enforced when Hedera liquidity cannot meet slippage bounds",
    integrationScope: "Proposed transfer path from Unichain quote",
    layersActive: ["sourcing", "identity", "settlement"],
    splitLabel: "0 LOCAL / 80 EXT",
  },
  mixed: {
    label: "Mixed Split",
    cost: "0.96 USDC",
    timing: "4m 00s hybrid",
    latencyScorePct: 48,
    uncertainty: "Split leg relay coordination",
    constraintNote: "Routes 30 USDC locally under depth knee + 50 USDC external",
    integrationScope: "Tested Hedera leg + proposed external leg",
    layersActive: ["sourcing", "identity", "settlement"],
    splitLabel: "30 LOCAL / 50 EXT",
  },
};

const NETWORK_LAYERS = [
  {
    num: "01",
    title: "Capital Sourcing",
    stack: "Uniswap + Unichain",
    tag: "EXTERNAL QUOTES",
    icon: Globe,
    detail:
      "Uniswap executes swaps on Unichain to price and access external liquidity; it does not directly bridge assets to Hedera.",
  },
  {
    num: "02",
    title: "Identity & Telemetry",
    stack: "ENSv2 + x402",
    tag: "EVSI GATED",
    icon: Cpu,
    detail:
      "ENSv2 verifies evidence-provider keys and revocation status while x402 dispatches paid queries strictly when EVSI > fee.",
  },
  {
    num: "03",
    title: "Settlement & Audit",
    stack: "Hedera + SaucerSwap + HCS",
    tag: "IMMUTABLE LOG",
    icon: Landmark,
    detail:
      "SaucerSwap handles Hedera-native execution and destination USDC settlement while HCS records verifiable rationale.",
  },
] as const;

export function CrossChainSection() {
  const [pathway, setPathway] = useState<PathwayId>("mixed");
  const current = PATHWAYS[pathway];

  return (
    <section
      id="cross-chain"
      aria-labelledby="crosschain-heading"
      className="axiom-glass-section-alt relative border-b border-[var(--axiom-border)] py-20 lg:py-24"
    >
      <ScrollHorizonLine className="absolute top-0 left-0 right-0" />
      <div className="axiom-container">
        <ScrollReveal variant="up" amount={0.18}>
          <div className="flex flex-col justify-between gap-4 lg:flex-row lg:items-end">
            <div>
              <h2
                id="crosschain-heading"
                className="font-display text-[clamp(1.9rem,3.2vw,2.85rem)] font-bold leading-[1.08] tracking-[-0.025em] text-[var(--axiom-ink)]"
              >
                One Engine. Multi-Chain Topology.
              </h2>
              <p className="mt-2 max-w-[46ch] text-sm text-[var(--axiom-ink-secondary)]">
                Switch execution pathways to trace active networks, transfer
                flows, and finality bounds.
              </p>
            </div>

            <div
              className="flex flex-wrap gap-2"
              role="group"
              aria-label="Inspect funding pathways"
            >
              {(["local", "cross-chain", "mixed"] as const).map((id) => {
                const active = pathway === id;
                return (
                  <button
                    key={id}
                    type="button"
                    onClick={() => setPathway(id)}
                    aria-pressed={active}
                    className={`min-h-[38px] rounded border px-3.5 text-xs font-medium transition-colors ${
                      active
                        ? "border-[var(--axiom-accent)] bg-[var(--axiom-accent)] font-semibold text-[var(--axiom-accent-ink)]"
                        : "border-[var(--axiom-border)] bg-[var(--axiom-surface)] text-[var(--axiom-ink-secondary)] hover:border-[var(--axiom-border-strong)] hover:text-[var(--axiom-ink)]"
                    }`}
                  >
                    {PATHWAYS[id].label}
                  </button>
                );
              })}
            </div>
          </div>
        </ScrollReveal>

        <ScrollReveal variant="scale" delay={0.08} amount={0.1}>
          <div className="mt-10 grid grid-cols-1 gap-8 lg:grid-cols-12 lg:items-stretch">
            {/* Left 7 Cols: Animated Three-Layer Capital Flow Topology */}
            <div className="rounded-lg border border-[var(--axiom-border)] bg-[#0D0F10]/90 p-4 sm:p-6 lg:col-span-7">
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--axiom-border)] pb-3">
                <span className="font-mono-tabular text-xs font-medium text-[var(--axiom-ink)]">
                  NETWORK EXECUTION TOPOLOGY
                </span>
                <span className="font-mono-tabular text-xs text-[var(--axiom-accent)]">
                  {current.splitLabel}
                </span>
              </div>

              <svg
                viewBox="0 0 640 364"
                className="mt-4 h-auto w-full"
                role="img"
                aria-label="Three-layer cross-chain infrastructure diagram showing Capital sourcing on Uniswap and Unichain, Identity and intelligence on ENSv2 and x402, and Financial settlement on Hedera and SaucerSwap"
              >
                {/* Layer 1: Capital Sourcing */}
                <g transform="translate(16, 16)">
                  <rect
                    width="608"
                    height="90"
                    rx="6"
                    fill="#121515"
                    stroke={
                      current.layersActive.includes("sourcing")
                        ? "#D0F59A"
                        : "#2B302E"
                    }
                    strokeWidth={
                      current.layersActive.includes("sourcing") ? "1.5" : "1"
                    }
                  />
                  <text
                    x="18"
                    y="24"
                    fill="#969C98"
                    fontSize="10"
                    fontFamily="var(--font-geist-mono), monospace"
                  >
                    LAYER 01 // CAPITAL SOURCING
                  </text>
                  <text
                    x="18"
                    y="48"
                    fill="#F5F5F2"
                    fontSize="16"
                    fontWeight="700"
                    fontFamily="var(--font-space-grotesk), sans-serif"
                  >
                    Uniswap &amp; Unichain
                  </text>
                  <text
                    x="18"
                    y="68"
                    fill="#969C98"
                    fontSize="11"
                    fontFamily="var(--font-geist-sans), sans-serif"
                  >
                    External liquidity quotes &amp; staging reserves
                  </text>
                  <rect
                    x="442"
                    y="22"
                    width="150"
                    height="44"
                    rx="4"
                    fill="#171A1B"
                    stroke={pathway === "local" ? "#2B302E" : "#D0F59A"}
                  />
                  <text
                    x="517"
                    y="41"
                    textAnchor="middle"
                    fill="#F5F5F2"
                    fontSize="11"
                    fontWeight="600"
                    fontFamily="var(--font-geist-mono), monospace"
                  >
                    {pathway === "local"
                      ? "0.00 USDC SOURCED"
                      : pathway === "mixed"
                        ? "50.00 USDC SOURCED"
                        : "80.00 USDC SOURCED"}
                  </text>
                  <text
                    x="517"
                    y="57"
                    textAnchor="middle"
                    fill="#969C98"
                    fontSize="9.5"
                    fontFamily="var(--font-geist-mono), monospace"
                  >
                    Uniswap Quote Feed
                  </text>
                </g>

                {/* Animated Layer 1 -> Layer 3 Transfer Conduit */}
                <path
                  d="M 520 106 L 520 256"
                  fill="none"
                  stroke={pathway === "local" ? "#2B302E" : "#E5B85C"}
                  strokeWidth={pathway === "local" ? "1.25" : "2"}
                  className={pathway === "local" ? "" : "anim-signal-flow"}
                />
                <rect
                  x="414"
                  y="165"
                  width="210"
                  height="32"
                  rx="4"
                  fill="#171A1B"
                  stroke={pathway === "local" ? "#2B302E" : "#E5B85C"}
                />
                <text
                  x="519"
                  y="185"
                  textAnchor="middle"
                  fill={pathway === "local" ? "#969C98" : "#E5B85C"}
                  fontSize="10"
                  fontWeight="600"
                  fontFamily="var(--font-geist-mono), monospace"
                >
                  {pathway === "local"
                    ? "TRANSFER SKIPPED"
                    : "PROPOSED TRANSFER ROUTE"}
                </text>

                {/* Vertical Conduits through Identity Engine */}
                <path
                  d="M 160 106 L 160 136"
                  fill="none"
                  stroke={pathway === "local" ? "#2B302E" : "#D0F59A"}
                  strokeWidth="1.75"
                  className={pathway === "local" ? "" : "anim-signal-flow"}
                />
                <path
                  d="M 160 226 L 160 256"
                  fill="none"
                  stroke="#D0F59A"
                  strokeWidth="2"
                  className="anim-signal-flow"
                />

                {/* Layer 2: Identity & Intelligence */}
                <g transform="translate(16, 136)">
                  <rect
                    width="374"
                    height="90"
                    rx="6"
                    fill="#171A1B"
                    stroke="#D0F59A"
                    strokeWidth="1.5"
                  />
                  <text
                    x="18"
                    y="24"
                    fill="#D0F59A"
                    fontSize="10"
                    fontWeight="600"
                    fontFamily="var(--font-geist-mono), monospace"
                  >
                    LAYER 02 // IDENTITY &amp; INTELLIGENCE
                  </text>
                  <text
                    x="18"
                    y="48"
                    fill="#F5F5F2"
                    fontSize="16"
                    fontWeight="700"
                    fontFamily="var(--font-space-grotesk), sans-serif"
                  >
                    ENSv2 + x402 + AXIOM Core
                  </text>
                  <text
                    x="18"
                    y="68"
                    fill="#969C98"
                    fontSize="11"
                    fontFamily="var(--font-geist-sans), sans-serif"
                  >
                    Key authorization + EVSI-gated telemetry probes
                  </text>
                </g>

                {/* Layer 3: Settlement & Audit */}
                <g transform="translate(16, 256)">
                  <rect
                    width="608"
                    height="90"
                    rx="6"
                    fill="#121515"
                    stroke="#D0F59A"
                    strokeWidth="1.5"
                  />
                  <text
                    x="18"
                    y="24"
                    fill="#D0F59A"
                    fontSize="10"
                    fontWeight="600"
                    fontFamily="var(--font-geist-mono), monospace"
                  >
                    LAYER 03 // FINANCIAL SETTLEMENT &amp; AUDIT
                  </text>
                  <text
                    x="18"
                    y="48"
                    fill="#F5F5F2"
                    fontSize="16"
                    fontWeight="700"
                    fontFamily="var(--font-space-grotesk), sans-serif"
                  >
                    Hedera + SaucerSwap + HCS
                  </text>
                  <text
                    x="18"
                    y="68"
                    fill="#969C98"
                    fontSize="11"
                    fontFamily="var(--font-geist-sans), sans-serif"
                  >
                    Native swaps, 100.00 USDC payout &amp; HCS receipts
                  </text>
                  <rect
                    x="442"
                    y="22"
                    width="150"
                    height="44"
                    rx="4"
                    fill="#171A1B"
                    stroke="#D0F59A"
                  />
                  <text
                    x="517"
                    y="41"
                    textAnchor="middle"
                    fill="#D0F59A"
                    fontSize="11"
                    fontWeight="600"
                    fontFamily="var(--font-geist-mono), monospace"
                  >
                    {current.splitLabel}
                  </text>
                  <text
                    x="517"
                    y="57"
                    textAnchor="middle"
                    fill="#969C98"
                    fontSize="9.5"
                    fontFamily="var(--font-geist-mono), monospace"
                  >
                    + HCS Decision Log
                  </text>
                </g>
              </svg>
            </div>

            {/* Right 5 Cols: Compact Stack Chips + Visual Pathway Telemetry */}
            <div className="flex flex-col justify-between gap-4 lg:col-span-5">
              <div className="space-y-2.5">
                {NETWORK_LAYERS.map((layer) => {
                  const Icon = layer.icon;
                  return (
                    <div
                      key={layer.num}
                      className="flex items-center justify-between gap-3 rounded-md border border-[var(--axiom-border)] bg-[#0D0F10]/85 p-3.5"
                    >
                      <div className="flex items-center gap-3">
                        <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded border border-[var(--axiom-border)] bg-[var(--axiom-surface)] text-[var(--axiom-accent)]">
                          <Icon className="h-4 w-4" />
                        </div>
                        <div>
                          <div className="font-mono-tabular text-[10px] text-[var(--axiom-ink-secondary)]">
                            {layer.num}. {layer.title.toUpperCase()}
                          </div>
                          <div className="font-display text-sm font-semibold text-[var(--axiom-ink)]">
                            {layer.stack}
                          </div>
                        </div>
                      </div>
                      <div className="flex items-center gap-2">
                        <span className="hidden rounded border border-[var(--axiom-border)] bg-[var(--axiom-surface)] px-2 py-0.5 font-mono-tabular text-[10px] text-[var(--axiom-ice)] sm:inline-block">
                          {layer.tag}
                        </span>
                        <SpecTooltip
                          label={`Inspect ${layer.title} architecture`}
                          content={layer.detail}
                        />
                      </div>
                    </div>
                  );
                })}
              </div>

              {/* Active Pathway Quantitative Telemetry */}
              <div className="rounded-lg border border-[var(--axiom-border-strong)] bg-[#0D0F10]/90 p-4">
                <div className="flex items-center justify-between border-b border-[var(--axiom-border)] pb-2.5">
                  <span className="font-mono-tabular text-xs font-semibold text-[var(--axiom-ink)]">
                    TELEMETRY // {current.label.toUpperCase()}
                  </span>
                  <ArrowRight className="h-3.5 w-3.5 text-[var(--axiom-accent)]" />
                </div>

                <div className="mt-3 grid grid-cols-2 gap-3">
                  <div className="rounded border border-[var(--axiom-border)] bg-[var(--axiom-surface)] p-2.5">
                    <div className="font-mono-tabular text-[10px] text-[var(--axiom-ink-secondary)]">
                      MODELED COST
                    </div>
                    <div className="mt-0.5 font-mono-tabular text-sm font-bold text-[var(--axiom-ink)]">
                      {current.cost}
                    </div>
                  </div>
                  <div className="rounded border border-[var(--axiom-border)] bg-[var(--axiom-surface)] p-2.5">
                    <div className="font-mono-tabular text-[10px] text-[var(--axiom-ink-secondary)]">
                      FINALITY WINDOW
                    </div>
                    <div className="mt-0.5 font-mono-tabular text-sm font-bold text-[var(--axiom-accent)]">
                      {current.timing}
                    </div>
                  </div>
                </div>

                {/* Deadline Utilization Gauge */}
                <div className="mt-3">
                  <div className="flex justify-between font-mono-tabular text-[10px] text-[var(--axiom-ink-secondary)]">
                    <span>10m CUTOFF CONSUMPTION</span>
                    <span>{current.latencyScorePct}%</span>
                  </div>
                  <div className="mt-1 h-1.5 w-full overflow-hidden rounded-full bg-[var(--axiom-surface)]">
                    <div
                      className="h-full w-full origin-left bg-[var(--axiom-accent)] transition-transform duration-300"
                      style={{ transform: `scaleX(${current.latencyScorePct / 100})` }}
                    />
                  </div>
                </div>

                <div className="mt-3 space-y-1.5 border-t border-[var(--axiom-border)] pt-3 text-xs">
                  <div className="flex items-center gap-2 text-[var(--axiom-ink)]">
                    <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-[var(--axiom-accent)]" />
                    <span>{current.integrationScope}</span>
                  </div>
                  <div className="flex items-center gap-2 text-[var(--axiom-warn)]">
                    <AlertCircle className="h-3.5 w-3.5 shrink-0" />
                    <span>{current.uncertainty}</span>
                  </div>
                </div>
              </div>
            </div>
          </div>
        </ScrollReveal>
      </div>
    </section>
  );
}
