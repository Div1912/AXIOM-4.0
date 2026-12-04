"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { motion } from "motion/react";
import { ArrowRight, Pause, Play, ShieldCheck } from "lucide-react";

const ENGINE_PHASES = [
  {
    id: "inputs",
    label: "Capital Discovery",
    code: "01 // LIQUIDITY HORIZON",
    metric: "80.00 USDC shortfall detected",
    detail: "Hedera: 20.00 USDC + HBAR | Unichain: Uniswap v4 depth active",
  },
  {
    id: "evidence",
    label: "ENSv2 & x402 Proof",
    code: "02 // EVSI OPTIMIZER",
    metric: "EVSI +1.00 USDC > 0.12 fee",
    detail: "ENSv2 attestor ACTIVE | x402 quote freshness verified (2s TTL)",
  },
  {
    id: "evaluate",
    label: "Strategy Challenge",
    code: "03 // DEBATE & PROOF",
    metric: "3 routes simulated vs bounds",
    detail: "Slippage <= 1.50% | Deadline <= 10m 00s | Budget <= 102.00 USDC",
  },
  {
    id: "settle",
    label: "Verified Settlement",
    code: "04 // HEDERA HCS RECORD",
    metric: "100.00 USDC target settled",
    detail: "SaucerSwap execution committed | HCS rationale proof anchored",
  },
] as const;

export function HeroSection() {
  const [activePhase, setActivePhase] = useState(0);
  const [isPaused, setIsPaused] = useState(false);

  useEffect(() => {
    const prefersReduced =
      typeof window !== "undefined" &&
      window.matchMedia("(prefers-reduced-motion: reduce)").matches;

    if (isPaused || prefersReduced) return;

    const timer = window.setInterval(() => {
      setActivePhase((prev) => (prev + 1) % ENGINE_PHASES.length);
    }, 3200);

    return () => window.clearInterval(timer);
  }, [isPaused]);

  const current = ENGINE_PHASES[activePhase];

  return (
    <section
      id="top"
      className="relative flex min-h-[calc(100svh-4rem)] items-center border-b border-[var(--axiom-border)] bg-[var(--axiom-bg)] py-10 lg:py-12"
    >
      <div className="axiom-container grid grid-cols-1 items-center gap-10 lg:grid-cols-12 lg:gap-10">
        {/* Left: Editorial Messaging */}
        <motion.div
          initial={{ opacity: 0, y: 10 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.45, ease: [0.16, 1, 0.3, 1] }}
          className="min-w-0 lg:col-span-5"
        >
          <div className="mb-5 inline-flex items-center gap-2.5 font-mono-tabular text-xs font-medium tracking-[0.08em] text-[var(--axiom-accent)]">
            <span className="inline-block h-1.5 w-1.5 rounded-full bg-[var(--axiom-accent)]" />
            AUTONOMOUS FINANCIAL INTELLIGENCE
          </div>

          <h1 className="font-display text-[clamp(2.1rem,3.3vw,3rem)] font-bold leading-[1.08] tracking-[-0.03em] text-[var(--axiom-ink)]">
            Capital is decentralized.
            <br />
            Intelligence shouldn&apos;t be fragmented.
          </h1>

          <p className="mt-5 max-w-[54ch] text-base leading-[1.6] text-[var(--axiom-ink-secondary)] sm:text-[17px]">
            AXIOM anticipates financial needs, discovers capital across chains,
            constructs intelligent strategies, and executes verifiable financial
            decisions under uncertainty.
          </p>

          <div className="mt-7 flex flex-wrap items-center gap-3.5">
            <Link
              href="/app"
              className="inline-flex min-h-[48px] items-center gap-2 rounded bg-[var(--axiom-accent)] px-6 text-[15px] font-semibold text-[var(--axiom-accent-ink)] transition-opacity hover:opacity-90 active:scale-[0.98]"
            >
              Launch AXIOM
              <ArrowRight className="h-4 w-4" />
            </Link>

            <a
              href="#intelligence-action"
              className="inline-flex min-h-[48px] items-center gap-2 rounded border border-[var(--axiom-border-strong)] bg-[var(--axiom-surface)] px-5 text-[15px] font-medium text-[var(--axiom-ink)] transition-colors hover:border-[var(--axiom-ink-secondary)] hover:bg-[var(--axiom-surface-elevated)] active:scale-[0.98]"
            >
              Explore Intelligence
            </a>
          </div>

          <div className="mt-7 grid grid-cols-3 gap-4 border-t border-[var(--axiom-border)] pt-5">
            <div>
              <div className="font-mono-tabular text-xs text-[var(--axiom-ink-secondary)]">
                Decision Model
              </div>
              <div className="mt-0.5 font-display text-sm font-semibold text-[var(--axiom-ink)]">
                Neuro-Symbolic + EVSI
              </div>
            </div>
            <div>
              <div className="font-mono-tabular text-xs text-[var(--axiom-ink-secondary)]">
                Execution Anchor
              </div>
              <div className="mt-0.5 font-display text-sm font-semibold text-[var(--axiom-ink)]">
                Hedera + HCS Proof
              </div>
            </div>
            <div>
              <div className="font-mono-tabular text-xs text-[var(--axiom-ink-secondary)]">
                Trust Root
              </div>
              <div className="mt-0.5 font-display text-sm font-semibold text-[var(--axiom-ink)]">
                ENSv2 + x402
              </div>
            </div>
          </div>
        </motion.div>

        {/* Right: AXIOM Intelligence Engine Topology Visualization */}
        <motion.div
          initial={{ opacity: 0, y: 12 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.55, delay: 0.08, ease: [0.16, 1, 0.3, 1] }}
          className="min-w-0 lg:col-span-7"
        >
          <div className="rounded-lg border border-[var(--axiom-border)] bg-[var(--axiom-bg-alt)] p-4 sm:p-5">
            {/* Engine Header Controls */}
            <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[var(--axiom-border)] pb-3.5">
              <div className="flex items-center gap-2.5 font-mono-tabular text-xs text-[var(--axiom-ink)]">
                <ShieldCheck className="h-4 w-4 text-[var(--axiom-accent)]" />
                <span>AXIOM 4.0 // DECISION TOPOLOGY</span>
              </div>

              <div className="flex items-center gap-2">
                <div className="flex items-center gap-1" role="tablist" aria-label="Engine lifecycle stage">
                  {ENGINE_PHASES.map((phase, idx) => (
                    <button
                      key={phase.id}
                      type="button"
                      role="tab"
                      aria-selected={activePhase === idx}
                      onClick={() => {
                        setActivePhase(idx);
                        setIsPaused(true);
                      }}
                      className={`min-h-[32px] rounded px-2.5 font-mono-tabular text-[11px] transition-colors ${
                        activePhase === idx
                          ? "bg-[var(--axiom-accent)] font-semibold text-[var(--axiom-accent-ink)]"
                          : "border border-[var(--axiom-border)] bg-[var(--axiom-surface)] text-[var(--axiom-ink-secondary)] hover:text-[var(--axiom-ink)]"
                      }`}
                    >
                      0{idx + 1}
                    </button>
                  ))}
                </div>
                <button
                  type="button"
                  onClick={() => setIsPaused((p) => !p)}
                  aria-label={isPaused ? "Resume engine cycle" : "Pause engine cycle"}
                  className="inline-flex h-8 w-8 items-center justify-center rounded border border-[var(--axiom-border)] bg-[var(--axiom-surface)] text-[var(--axiom-ink-secondary)] transition-colors hover:text-[var(--axiom-ink)]"
                >
                  {isPaused ? (
                    <Play className="h-3.5 w-3.5" />
                  ) : (
                    <Pause className="h-3.5 w-3.5" />
                  )}
                </button>
              </div>
            </div>

            {/* Precision Vector Architecture Diagram */}
            <div className="relative mt-4 overflow-hidden rounded border border-[var(--axiom-border)] bg-[#0D0F10] p-3 sm:p-4">
              <svg
                viewBox="0 0 720 350"
                className="h-auto w-full"
                role="img"
                aria-label="AXIOM Intelligence Engine diagram linking Hedera and Unichain inputs, ENSv2 authorized evidence providers, strategy evaluation, and Hedera verified settlement"
              >
                <defs>
                  <pattern
                    id="heroGrid"
                    width="36"
                    height="36"
                    patternUnits="userSpaceOnUse"
                  >
                    <path
                      d="M 36 0 L 0 0 0 36"
                      fill="none"
                      stroke="#2B302E"
                      strokeWidth="0.6"
                      strokeOpacity="0.45"
                    />
                  </pattern>
                </defs>
                <rect width="720" height="350" fill="url(#heroGrid)" />

                {/* Connection Paths: Inputs -> Evaluation Core -> Settlement */}
                {/* Hedera Input -> Core */}
                <path
                  d="M 210 66 L 262 66 L 288 148 L 310 148"
                  fill="none"
                  stroke={activePhase === 0 ? "#D0F59A" : "#3B423F"}
                  strokeWidth={activePhase === 0 ? "2" : "1.25"}
                />
                {/* Unichain Input -> Core */}
                <path
                  d="M 210 175 L 310 175"
                  fill="none"
                  stroke={activePhase === 0 || activePhase === 2 ? "#D0F59A" : "#3B423F"}
                  strokeWidth={activePhase === 0 || activePhase === 2 ? "2" : "1.25"}
                />
                {/* ENSv2 + x402 Evidence -> Core */}
                <path
                  d="M 210 284 L 262 284 L 288 202 L 310 202"
                  fill="none"
                  stroke={activePhase === 1 ? "#D0F59A" : "#3B423F"}
                  strokeWidth={activePhase === 1 ? "2" : "1.25"}
                  strokeDasharray={activePhase === 1 ? "none" : "4 4"}
                />
                {/* Core -> Settlement */}
                <path
                  d="M 468 175 L 522 175"
                  fill="none"
                  stroke={activePhase === 3 ? "#D0F59A" : "#3B423F"}
                  strokeWidth={activePhase === 3 ? "2.25" : "1.25"}
                />
                {/* Settlement -> HCS Proof */}
                <path
                  d="M 612 220 L 612 254"
                  fill="none"
                  stroke={activePhase === 3 ? "#D0F59A" : "#3B423F"}
                  strokeWidth={activePhase === 3 ? "2" : "1.25"}
                />

                {/* Animated Packet Markers (subtle, deterministic) */}
                {activePhase === 0 && (
                  <circle cx="250" cy="66" r="4" fill="#D0F59A" />
                )}
                {activePhase === 1 && (
                  <circle cx="262" cy="284" r="4" fill="#D0F59A" />
                )}
                {activePhase === 2 && (
                  <circle cx="389" cy="112" r="4" fill="#D0F59A" />
                )}
                {activePhase === 3 && (
                  <circle cx="495" cy="175" r="4.5" fill="#D0F59A" />
                )}

                {/* Left Node 1: Hedera Liquidity */}
                <g transform="translate(22, 24)">
                  <rect
                    width="188"
                    height="84"
                    rx="6"
                    fill="#171A1B"
                    stroke={activePhase === 0 ? "#D0F59A" : "#2B302E"}
                    strokeWidth={activePhase === 0 ? "1.5" : "1"}
                  />
                  <text
                    x="14"
                    y="24"
                    fill="#969C98"
                    fontSize="10"
                    fontFamily="var(--font-geist-mono), monospace"
                  >
                    INPUT // HEDERA
                  </text>
                  <text
                    x="14"
                    y="47"
                    fill="#F5F5F2"
                    fontSize="14"
                    fontWeight="600"
                    fontFamily="var(--font-space-grotesk), sans-serif"
                  >
                    SaucerSwap + Balance
                  </text>
                  <text
                    x="14"
                    y="68"
                    fill="#D0F59A"
                    fontSize="11.5"
                    fontFamily="var(--font-geist-mono), monospace"
                  >
                    20.00 USDC | HBAR Ready
                  </text>
                </g>

                {/* Left Node 2: Unichain + Uniswap */}
                <g transform="translate(22, 133)">
                  <rect
                    width="188"
                    height="84"
                    rx="6"
                    fill="#171A1B"
                    stroke={activePhase === 0 || activePhase === 2 ? "#D0F59A" : "#2B302E"}
                    strokeWidth={activePhase === 0 || activePhase === 2 ? "1.5" : "1"}
                  />
                  <text
                    x="14"
                    y="24"
                    fill="#969C98"
                    fontSize="10"
                    fontFamily="var(--font-geist-mono), monospace"
                  >
                    INPUT // UNICHAIN
                  </text>
                  <text
                    x="14"
                    y="47"
                    fill="#F5F5F2"
                    fontSize="14"
                    fontWeight="600"
                    fontFamily="var(--font-space-grotesk), sans-serif"
                  >
                    Uniswap Capital Source
                  </text>
                  <text
                    x="14"
                    y="68"
                    fill="#969C98"
                    fontSize="11.5"
                    fontFamily="var(--font-geist-mono), monospace"
                  >
                    Executable Quote Ready
                  </text>
                </g>

                {/* Left Node 3: ENSv2 + x402 */}
                <g transform="translate(22, 242)">
                  <rect
                    width="188"
                    height="84"
                    rx="6"
                    fill="#171A1B"
                    stroke={activePhase === 1 ? "#D0F59A" : "#2B302E"}
                    strokeWidth={activePhase === 1 ? "1.5" : "1"}
                  />
                  <text
                    x="14"
                    y="24"
                    fill="#969C98"
                    fontSize="10"
                    fontFamily="var(--font-geist-mono), monospace"
                  >
                    EVIDENCE // ENSv2 + x402
                  </text>
                  <text
                    x="14"
                    y="47"
                    fill="#F5F5F2"
                    fontSize="14"
                    fontWeight="600"
                    fontFamily="var(--font-space-grotesk), sans-serif"
                  >
                    Authorized Providers
                  </text>
                  <text
                    x="14"
                    y="68"
                    fill={activePhase === 1 ? "#D0F59A" : "#969C98"}
                    fontSize="11.5"
                    fontFamily="var(--font-geist-mono), monospace"
                  >
                    EVSI Check // Key ACTIVE
                  </text>
                </g>

                {/* Center Node: AXIOM Strategy Evaluation Core */}
                <g transform="translate(310, 96)">
                  <rect
                    width="158"
                    height="158"
                    rx="8"
                    fill="#121515"
                    stroke={activePhase === 2 ? "#D0F59A" : "#3B423F"}
                    strokeWidth={activePhase === 2 ? "1.75" : "1.25"}
                  />
                  <rect
                    x="10"
                    y="10"
                    width="138"
                    height="24"
                    rx="4"
                    fill="#171A1B"
                    stroke="#2B302E"
                  />
                  <text
                    x="79"
                    y="26"
                    textAnchor="middle"
                    fill="#D0F59A"
                    fontSize="10"
                    fontWeight="600"
                    fontFamily="var(--font-geist-mono), monospace"
                  >
                    REASONING ENGINE
                  </text>

                  <text
                    x="79"
                    y="62"
                    textAnchor="middle"
                    fill="#F5F5F2"
                    fontSize="14"
                    fontWeight="700"
                    fontFamily="var(--font-space-grotesk), sans-serif"
                  >
                    Strategy Evaluation
                  </text>
                  <text
                    x="79"
                    y="84"
                    textAnchor="middle"
                    fill="#969C98"
                    fontSize="11"
                    fontFamily="var(--font-geist-sans), sans-serif"
                  >
                    Neuro-Symbolic Proof
                  </text>
                  <text
                    x="79"
                    y="102"
                    textAnchor="middle"
                    fill="#969C98"
                    fontSize="11"
                    fontFamily="var(--font-geist-sans), sans-serif"
                  >
                    Adversarial Digital Twin
                  </text>

                  <line
                    x1="18"
                    y1="118"
                    x2="140"
                    y2="118"
                    stroke="#2B302E"
                  />
                  <text
                    x="79"
                    y="138"
                    textAnchor="middle"
                    fill={activePhase >= 2 ? "#D0F59A" : "#F5F5F2"}
                    fontSize="11"
                    fontFamily="var(--font-geist-mono), monospace"
                  >
                    {activePhase === 2
                      ? "CHALLENGING ROUTES"
                      : activePhase === 3
                        ? "PLAN VERIFIED"
                        : "CONSTRAINTS ARMED"}
                  </text>
                </g>

                {/* Right Top Node: Verified Settlement */}
                <g transform="translate(522, 118)">
                  <rect
                    width="176"
                    height="102"
                    rx="6"
                    fill="#171A1B"
                    stroke={activePhase === 3 ? "#D0F59A" : "#2B302E"}
                    strokeWidth={activePhase === 3 ? "1.75" : "1"}
                  />
                  <text
                    x="14"
                    y="24"
                    fill="#969C98"
                    fontSize="10"
                    fontFamily="var(--font-geist-mono), monospace"
                  >
                    OUTPUT // SETTLEMENT
                  </text>
                  <text
                    x="14"
                    y="50"
                    fill="#F5F5F2"
                    fontSize="14.5"
                    fontWeight="600"
                    fontFamily="var(--font-space-grotesk), sans-serif"
                  >
                    100.00 USDC Settled
                  </text>
                  <text
                    x="14"
                    y="72"
                    fill="#D0F59A"
                    fontSize="11"
                    fontFamily="var(--font-geist-mono), monospace"
                  >
                    Hedera Finality (&lt;10m)
                  </text>
                  <text
                    x="14"
                    y="90"
                    fill="#969C98"
                    fontSize="10.5"
                    fontFamily="var(--font-geist-mono), monospace"
                  >
                    Policy Bounds: PASSED
                  </text>
                </g>

                {/* Right Bottom Node: HCS Decision Record */}
                <g transform="translate(522, 254)">
                  <rect
                    width="176"
                    height="72"
                    rx="6"
                    fill="#121515"
                    stroke={activePhase === 3 ? "#D0F59A" : "#2B302E"}
                    strokeWidth={activePhase === 3 ? "1.5" : "1"}
                  />
                  <text
                    x="14"
                    y="24"
                    fill="#969C98"
                    fontSize="10"
                    fontFamily="var(--font-geist-mono), monospace"
                  >
                    AUDIT // HEDERA HCS
                  </text>
                  <text
                    x="14"
                    y="45"
                    fill="#F5F5F2"
                    fontSize="13"
                    fontWeight="600"
                    fontFamily="var(--font-space-grotesk), sans-serif"
                  >
                    Verifiable Decision Log
                  </text>
                  <text
                    x="14"
                    y="62"
                    fill="#969C98"
                    fontSize="10.5"
                    fontFamily="var(--font-geist-mono), monospace"
                  >
                    Evidence + Regret Hook
                  </text>
                </g>
              </svg>
            </div>

            {/* Live Phase Status Footer */}
            <div className="mt-3.5 flex flex-col justify-between gap-2 rounded border border-[var(--axiom-border)] bg-[var(--axiom-surface)] px-3.5 py-2.5 sm:flex-row sm:items-center">
              <div className="min-w-0">
                <div className="font-mono-tabular text-[11px] text-[var(--axiom-accent)]">
                  {current.code} — {current.label}
                </div>
                <p className="truncate text-xs text-[var(--axiom-ink-secondary)]">
                  {current.detail}
                </p>
              </div>
              <div className="shrink-0 font-mono-tabular text-xs font-semibold text-[var(--axiom-ink)]">
                {current.metric}
              </div>
            </div>
          </div>
        </motion.div>
      </div>
    </section>
  );
}
