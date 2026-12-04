"use client";

import { useState } from "react";
import { AlertCircle, CheckCircle2, ArrowRight } from "lucide-react";

type PathwayId = "local" | "cross-chain" | "mixed";

const PATHWAYS: Record<
  PathwayId,
  {
    label: string;
    cost: string;
    timing: string;
    uncertainty: string;
    constraintNote: string;
    integrationScope: string;
    layersActive: string[];
  }
> = {
  local: {
    label: "Local Pathway",
    cost: "0.44 USDC modeled",
    timing: "42s finality",
    uncertainty: "SaucerSwap pool depth variance",
    constraintNote: "Optimal when Hedera liquidity holds within 1.50% slippage",
    integrationScope: "Tested end to end on Hedera + SaucerSwap + HCS",
    layersActive: ["identity", "settlement"],
  },
  "cross-chain": {
    label: "Cross-Chain Pathway",
    cost: "1.06 USDC modeled",
    timing: "4m 45s (baseline) to 13m+ (congested)",
    uncertainty: "Transfer relay finality tail risk + bridge fee drift",
    constraintNote:
      "Uniswap sources external liquidity on Unichain; Uniswap does NOT bridge directly to Hedera.",
    integrationScope:
      "Uniswap/Unichain sourcing verified + Proposed cross-chain transfer path to Hedera",
    layersActive: ["sourcing", "identity", "settlement"],
  },
  mixed: {
    label: "Mixed Pathway",
    cost: "0.96 USDC modeled (30 + 50 USDC)",
    timing: "4m 00s blended",
    uncertainty: "Joint slippage curve + cross-chain relay latency",
    constraintNote:
      "Splits execution under local slippage knee while buffering external sourcing.",
    integrationScope:
      "Combines tested Hedera execution with proposed cross-chain transfer path",
    layersActive: ["sourcing", "identity", "settlement"],
  },
};

export function CrossChainSection() {
  const [pathway, setPathway] = useState<PathwayId>("mixed");
  const current = PATHWAYS[pathway];

  return (
    <section
      id="cross-chain"
      aria-labelledby="crosschain-heading"
      className="border-b border-[var(--axiom-border)] bg-[var(--axiom-bg-alt)] py-20 lg:py-28"
    >
      <div className="axiom-container">
        <div className="grid grid-cols-1 gap-6 lg:grid-cols-12 lg:items-end">
          <div className="lg:col-span-7">
            <h2
              id="crosschain-heading"
              className="font-display text-[clamp(2rem,3.4vw,3rem)] font-bold leading-[1.1] tracking-[-0.025em] text-[var(--axiom-ink)]"
            >
              One intelligence engine. Multiple networks.
            </h2>
            <p className="mt-3 max-w-[62ch] text-base text-[var(--axiom-ink-secondary)]">
              AXIOM compares local, cross-chain, and mixed funding pathways
              across cost, delivery timing, hard policy constraints, and
              quantified execution uncertainty.
            </p>
          </div>

          <div className="lg:col-span-5 lg:flex lg:justify-end">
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
                    className={`min-h-[40px] rounded border px-3.5 text-xs font-medium transition-colors ${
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
        </div>

        {/* Custom Interactive Capital-Flow Architecture */}
        <div className="mt-10 grid grid-cols-1 gap-8 lg:grid-cols-12">
          {/* Left 7 Cols: Layered Flow Diagram */}
          <div className="rounded-lg border border-[var(--axiom-border)] bg-[#0D0F10] p-4 sm:p-6 lg:col-span-7">
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--axiom-border)] pb-3">
              <span className="font-mono-tabular text-xs font-medium text-[var(--axiom-ink)]">
                THREE-LAYER CAPITAL &amp; EVIDENCE FLOW
              </span>
              <span className="font-mono-tabular text-xs text-[var(--axiom-accent)]">
                PATHWAY: {current.label.toUpperCase()}
              </span>
            </div>

            <svg
              viewBox="0 0 640 370"
              className="mt-4 h-auto w-full"
              role="img"
              aria-label="Three-layer cross-chain infrastructure diagram showing Capital sourcing on Uniswap and Unichain, Identity and intelligence on ENSv2 and x402, and Financial settlement on Hedera and SaucerSwap"
            >
              {/* Layer 1: Capital Sourcing */}
              <g transform="translate(16, 18)">
                <rect
                  width="608"
                  height="92"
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
                  fontSize="11.5"
                  fontFamily="var(--font-geist-sans), sans-serif"
                >
                  External treasury reserves &amp; executable swap quotes (not a direct bridge to Hedera)
                </text>
                <rect
                  x="442"
                  y="24"
                  width="150"
                  height="44"
                  rx="4"
                  fill="#171A1B"
                  stroke="#2B302E"
                />
                <text
                  x="517"
                  y="43"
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
                  y="59"
                  textAnchor="middle"
                  fill="#969C98"
                  fontSize="9.5"
                  fontFamily="var(--font-geist-mono), monospace"
                >
                  Uniswap v4 Quote
                </text>
              </g>

              {/* Layer 1 -> Layer 3 Proposed Transfer Path (Right outer conduit) */}
              <path
                d="M 520 110 L 520 256"
                fill="none"
                stroke={pathway === "local" ? "#2B302E" : "#E5B85C"}
                strokeWidth={pathway === "local" ? "1.25" : "2"}
                strokeDasharray="5 4"
              />
              <rect
                x="414"
                y="168"
                width="210"
                height="32"
                rx="4"
                fill="#171A1B"
                stroke={pathway === "local" ? "#2B302E" : "#E5B85C"}
              />
              <text
                x="519"
                y="188"
                textAnchor="middle"
                fill={pathway === "local" ? "#969C98" : "#E5B85C"}
                fontSize="10"
                fontWeight="600"
                fontFamily="var(--font-geist-mono), monospace"
              >
                PROPOSED TRANSFER PATH
              </text>

              {/* Layer 2: Identity & Intelligence */}
              <g transform="translate(16, 138)">
                <rect
                  width="374"
                  height="92"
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
                  fontSize="11.5"
                  fontFamily="var(--font-geist-sans), sans-serif"
                >
                  Provider discovery/auth + EVSI-gated evidence acquisition
                </text>
              </g>

              {/* Vertical Conduits through Identity Engine */}
              <path
                d="M 160 110 L 160 138"
                stroke={pathway === "local" ? "#2B302E" : "#D0F59A"}
                strokeWidth="1.5"
              />
              <path
                d="M 160 230 L 160 258"
                stroke="#D0F59A"
                strokeWidth="2"
              />

              {/* Layer 3: Financial Settlement */}
              <g transform="translate(16, 258)">
                <rect
                  width="608"
                  height="92"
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
                  fontSize="11.5"
                  fontFamily="var(--font-geist-sans), sans-serif"
                >
                  Local swap execution, destination USDC settlement, and immutable HCS decision evidence
                </text>
                <rect
                  x="442"
                  y="24"
                  width="150"
                  height="44"
                  rx="4"
                  fill="#171A1B"
                  stroke="#D0F59A"
                />
                <text
                  x="517"
                  y="43"
                  textAnchor="middle"
                  fill="#D0F59A"
                  fontSize="11"
                  fontWeight="600"
                  fontFamily="var(--font-geist-mono), monospace"
                >
                  {pathway === "local"
                    ? "80.00 LOCAL USDC"
                    : pathway === "mixed"
                      ? "30 LOCAL + 50 ROUTE"
                      : "80.00 ROUTE SETTLE"}
                </text>
                <text
                  x="517"
                  y="59"
                  textAnchor="middle"
                  fill="#969C98"
                  fontSize="9.5"
                  fontFamily="var(--font-geist-mono), monospace"
                >
                  + HCS Proof Log
                </text>
              </g>
            </svg>
          </div>

          {/* Right 5 Cols: Three-Layer Technical Specs + Honest Boundary Disclosure */}
          <div className="flex flex-col justify-between gap-4 lg:col-span-5">
            <div className="space-y-3">
              <div className="rounded border border-[var(--axiom-border)] bg-[var(--axiom-bg)] p-4">
                <div className="font-mono-tabular text-xs font-semibold text-[var(--axiom-ink)]">
                  01. CAPITAL SOURCING
                </div>
                <p className="mt-1.5 text-sm leading-relaxed text-[var(--axiom-ink-secondary)]">
                  Uniswap and Unichain provide access to external treasury
                  assets and executable swap quotes. Uniswap executes swaps on
                  Unichain; it does not directly bridge assets to Hedera.
                </p>
              </div>

              <div className="rounded border border-[var(--axiom-border)] bg-[var(--axiom-bg)] p-4">
                <div className="font-mono-tabular text-xs font-semibold text-[var(--axiom-accent)]">
                  02. IDENTITY &amp; INTELLIGENCE
                </div>
                <p className="mt-1.5 text-sm leading-relaxed text-[var(--axiom-ink-secondary)]">
                  ENSv2 supports evidence-provider discovery and authorization
                  checks. x402 enables autonomous paid information acquisition
                  only when justified by EVSI.
                </p>
              </div>

              <div className="rounded border border-[var(--axiom-border)] bg-[var(--axiom-bg)] p-4">
                <div className="font-mono-tabular text-xs font-semibold text-[var(--axiom-ink)]">
                  03. FINANCIAL SETTLEMENT
                </div>
                <p className="mt-1.5 text-sm leading-relaxed text-[var(--axiom-ink-secondary)]">
                  Hedera and SaucerSwap support local financial execution and
                  destination USDC settlement. Hedera Consensus Service (HCS)
                  records verifiable decision evidence.
                </p>
              </div>
            </div>

            {/* Active Pathway Telemetry & Boundary Disclosure */}
            <div className="rounded-lg border border-[var(--axiom-border-strong)] bg-[var(--axiom-surface)] p-4">
              <div className="flex items-center justify-between gap-2 border-b border-[var(--axiom-border)] pb-2.5">
                <span className="font-mono-tabular text-xs font-semibold text-[var(--axiom-ink)]">
                  PATHWAY TELEMETRY // {current.label.toUpperCase()}
                </span>
                <ArrowRight className="h-3.5 w-3.5 text-[var(--axiom-accent)]" />
              </div>

              <dl className="mt-3 space-y-2 text-xs">
                <div className="flex justify-between gap-3">
                  <dt className="text-[var(--axiom-ink-secondary)]">Cost</dt>
                  <dd className="font-mono-tabular text-[var(--axiom-ink)]">
                    {current.cost}
                  </dd>
                </div>
                <div className="flex justify-between gap-3">
                  <dt className="text-[var(--axiom-ink-secondary)]">Timing</dt>
                  <dd className="font-mono-tabular text-[var(--axiom-ink)]">
                    {current.timing}
                  </dd>
                </div>
                <div className="flex justify-between gap-3">
                  <dt className="text-[var(--axiom-ink-secondary)]">
                    Uncertainty
                  </dt>
                  <dd className="text-right font-mono-tabular text-[var(--axiom-warn)]">
                    {current.uncertainty}
                  </dd>
                </div>
              </dl>

              <div className="mt-3 space-y-2 border-t border-[var(--axiom-border)] pt-3 text-xs">
                <div className="flex items-start gap-2 text-[var(--axiom-ink)]">
                  <CheckCircle2 className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[var(--axiom-accent)]" />
                  <span>
                    <strong className="font-medium">Integration scope:</strong>{" "}
                    {current.integrationScope}
                  </span>
                </div>
                <div className="flex items-start gap-2 text-[var(--axiom-ink-secondary)]">
                  <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[var(--axiom-warn)]" />
                  <span>{current.constraintNote}</span>
                </div>
              </div>
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}
