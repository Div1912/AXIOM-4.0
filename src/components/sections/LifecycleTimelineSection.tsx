"use client";

import { useState } from "react";
import { motion } from "motion/react";
import { ScrollHorizonLine, ScrollReveal } from "@/components/motion/ScrollReveal";
import { SpecTooltip } from "@/components/ui/VisualPrimitives";
import { LIFECYCLE_STAGES } from "@/lib/axiom-data";

function StageVisualizer({ stageIndex }: { stageIndex: number }) {
  return (
    <svg
      viewBox="0 0 540 210"
      className="h-auto w-full rounded border border-[var(--axiom-border)] bg-[#0D0F10]"
      role="img"
      aria-label={`Technical schematic for stage ${stageIndex}`}
    >
      <defs>
        <pattern
          id="stageGrid"
          width="30"
          height="30"
          patternUnits="userSpaceOnUse"
        >
          <path
            d="M 30 0 L 0 0 0 30"
            fill="none"
            stroke="#2B302E"
            strokeWidth="0.5"
            strokeOpacity="0.45"
          />
        </pattern>
      </defs>
      <rect width="540" height="210" fill="url(#stageGrid)" />

      {/* Stage 1: Liquidity Horizon Curve */}
      {stageIndex === 1 && (
        <g>
          <line x1="40" y1="165" x2="500" y2="165" stroke="#2B302E" />
          <line
            x1="40"
            y1="65"
            x2="500"
            y2="65"
            stroke="#D0F59A"
            strokeDasharray="5 4"
          />
          <text
            x="44"
            y="56"
            fill="#D0F59A"
            fontSize="10.5"
            fontFamily="var(--font-geist-mono), monospace"
          >
            REQUIRED: 100.00 USDC
          </text>
          <path
            d="M 40 140 L 180 140 L 230 140 L 380 140"
            stroke="#969C98"
            strokeWidth="2"
            fill="none"
          />
          <rect
            x="380"
            y="65"
            width="108"
            height="75"
            fill="rgba(229, 184, 92, 0.14)"
            stroke="#E5B85C"
            strokeDasharray="3 3"
          />
          <text
            x="434"
            y="108"
            textAnchor="middle"
            fill="#E5B85C"
            fontSize="11"
            fontWeight="600"
            fontFamily="var(--font-geist-mono), monospace"
          >
            -80.00 USDC
          </text>
          <text
            x="44"
            y="132"
            fill="#F5F5F2"
            fontSize="10.5"
            fontFamily="var(--font-geist-mono), monospace"
          >
            EXISTING: 20.00 USDC
          </text>
        </g>
      )}

      {/* Stage 2: EVSI vs x402 */}
      {stageIndex === 2 && (
        <g>
          <rect
            x="36"
            y="42"
            width="180"
            height="120"
            rx="5"
            fill="#171A1B"
            stroke="#2B302E"
          />
          <text
            x="50"
            y="68"
            fill="#969C98"
            fontSize="10"
            fontFamily="var(--font-geist-mono), monospace"
          >
            ENSv2 TRUST CHECK
          </text>
          <text
            x="50"
            y="95"
            fill="#D0F59A"
            fontSize="13"
            fontWeight="600"
            fontFamily="var(--font-geist-mono), monospace"
          >
            STATUS: ACTIVE
          </text>
          <text
            x="50"
            y="120"
            fill="#F5F5F2"
            fontSize="11"
            fontFamily="var(--font-geist-mono), monospace"
          >
            EVSI = 1.12 USDC
          </text>
          <text
            x="50"
            y="142"
            fill="#969C98"
            fontSize="11"
            fontFamily="var(--font-geist-mono), monospace"
          >
            x402 Fee = 0.12 USDC
          </text>

          <path
            d="M 216 102 L 304 102"
            stroke="#D0F59A"
            strokeWidth="2"
            fill="none"
          />
          <polygon points="304,97 314,102 304,107" fill="#D0F59A" />

          <rect
            x="320"
            y="42"
            width="184"
            height="120"
            rx="5"
            fill="#171A1B"
            stroke="#D0F59A"
          />
          <text
            x="336"
            y="68"
            fill="#D0F59A"
            fontSize="10.5"
            fontFamily="var(--font-geist-mono), monospace"
          >
            NET INFO GAIN: +1.00
          </text>
          <text
            x="336"
            y="95"
            fill="#F5F5F2"
            fontSize="13"
            fontWeight="600"
            fontFamily="var(--font-space-grotesk), sans-serif"
          >
            Acquire Fresh Quote
          </text>
          <text
            x="336"
            y="122"
            fill="#969C98"
            fontSize="11"
            fontFamily="var(--font-geist-mono), monospace"
          >
            HTTP 402 Paid Proof
          </text>
        </g>
      )}

      {/* Stage 3: Strategy Synthesis Tree */}
      {stageIndex === 3 && (
        <g>
          <rect
            x="28"
            y="78"
            width="130"
            height="54"
            rx="5"
            fill="#171A1B"
            stroke="#D0F59A"
          />
          <text
            x="93"
            y="109"
            textAnchor="middle"
            fill="#F5F5F2"
            fontSize="12"
            fontWeight="600"
            fontFamily="var(--font-space-grotesk), sans-serif"
          >
            80 USDC Goal
          </text>

          <path
            d="M 158 105 L 228 45 M 158 105 L 228 105 M 158 105 L 228 165"
            stroke="#3B423F"
            strokeWidth="1.5"
          />

          {[
            { y: 24, title: "S1: Local SaucerSwap", meta: "0.44 USDC | 42s" },
            { y: 84, title: "S2: Unichain + Route", meta: "1.06 USDC | 285s" },
            { y: 144, title: "S3: Mixed 30 + 50 Split", meta: "0.96 USDC | 240s" },
          ].map((item) => (
            <g key={item.title} transform={`translate(228, ${item.y})`}>
              <rect
                width="280"
                height="42"
                rx="4"
                fill="#171A1B"
                stroke="#2B302E"
              />
              <text
                x="14"
                y="20"
                fill="#F5F5F2"
                fontSize="11.5"
                fontWeight="600"
                fontFamily="var(--font-space-grotesk), sans-serif"
              >
                {item.title}
              </text>
              <text
                x="14"
                y="35"
                fill="#D0F59A"
                fontSize="10"
                fontFamily="var(--font-geist-mono), monospace"
              >
                {item.meta}
              </text>
            </g>
          ))}
        </g>
      )}

      {/* Stage 4: Adversarial Stress Matrix */}
      {stageIndex === 4 && (
        <g>
          {[
            { x: 30, label: "Depth -68%", state: "S1 REJECT", col: "#E5B85C" },
            { x: 192, label: "Relay +500s", state: "S2 REJECT", col: "#E5B85C" },
            { x: 354, label: "Policy Proof", state: "S3 VERIFIED", col: "#D0F59A" },
          ].map((box) => (
            <g key={box.label} transform={`translate(${box.x}, 48)`}>
              <rect
                width="156"
                height="112"
                rx="5"
                fill="#171A1B"
                stroke={box.col}
              />
              <text
                x="14"
                y="32"
                fill="#969C98"
                fontSize="10.5"
                fontFamily="var(--font-geist-mono), monospace"
              >
                ADVERSARIAL TWIN
              </text>
              <text
                x="14"
                y="62"
                fill="#F5F5F2"
                fontSize="14"
                fontWeight="600"
                fontFamily="var(--font-space-grotesk), sans-serif"
              >
                {box.label}
              </text>
              <text
                x="14"
                y="92"
                fill={box.col}
                fontSize="11.5"
                fontWeight="700"
                fontFamily="var(--font-geist-mono), monospace"
              >
                {box.state}
              </text>
            </g>
          ))}
        </g>
      )}

      {/* Stage 5: Execute & HCS */}
      {stageIndex === 5 && (
        <g>
          <rect
            x="36"
            y="55"
            width="145"
            height="98"
            rx="5"
            fill="#171A1B"
            stroke="#2B302E"
          />
          <text
            x="52"
            y="84"
            fill="#969C98"
            fontSize="10"
            fontFamily="var(--font-geist-mono), monospace"
          >
            NONCE LOCK
          </text>
          <text
            x="52"
            y="108"
            fill="#F5F5F2"
            fontSize="13"
            fontWeight="600"
            fontFamily="var(--font-space-grotesk), sans-serif"
          >
            Fresh Quote Check
          </text>
          <text
            x="52"
            y="130"
            fill="#D0F59A"
            fontSize="10.5"
            fontFamily="var(--font-geist-mono), monospace"
          >
            TTL &lt; 15s Valid
          </text>

          <path d="M 181 104 L 222 104" stroke="#D0F59A" strokeWidth="2" />
          <rect
            x="222"
            y="55"
            width="135"
            height="98"
            rx="5"
            fill="#171A1B"
            stroke="#D0F59A"
          />
          <text
            x="236"
            y="84"
            fill="#D0F59A"
            fontSize="10"
            fontFamily="var(--font-geist-mono), monospace"
          >
            HEDERA TX
          </text>
          <text
            x="236"
            y="108"
            fill="#F5F5F2"
            fontSize="13"
            fontWeight="600"
            fontFamily="var(--font-space-grotesk), sans-serif"
          >
            USDC Settled
          </text>
          <text
            x="236"
            y="130"
            fill="#969C98"
            fontSize="10.5"
            fontFamily="var(--font-geist-mono), monospace"
          >
            Finality Confirmed
          </text>

          <path d="M 357 104 L 392 104" stroke="#D0F59A" strokeWidth="2" />
          <rect
            x="392"
            y="55"
            width="118"
            height="98"
            rx="5"
            fill="#121515"
            stroke="#3B423F"
          />
          <text
            x="404"
            y="84"
            fill="#969C98"
            fontSize="10"
            fontFamily="var(--font-geist-mono), monospace"
          >
            HCS LOG
          </text>
          <text
            x="404"
            y="108"
            fill="#F5F5F2"
            fontSize="12.5"
            fontWeight="600"
            fontFamily="var(--font-space-grotesk), sans-serif"
          >
            Proof Anchored
          </text>
        </g>
      )}

      {/* Stage 6: Recovery Fork */}
      {stageIndex === 6 && (
        <g>
          <rect
            x="32"
            y="72"
            width="148"
            height="66"
            rx="5"
            fill="#171A1B"
            stroke="#E5B85C"
          />
          <text
            x="46"
            y="98"
            fill="#E5B85C"
            fontSize="10.5"
            fontFamily="var(--font-geist-mono), monospace"
          >
            PARTIAL FILL / STALL
          </text>
          <text
            x="46"
            y="120"
            fill="#F5F5F2"
            fontSize="12.5"
            fontWeight="600"
            fontFamily="var(--font-space-grotesk), sans-serif"
          >
            50.00 USDC Residual
          </text>

          <path
            d="M 180 105 L 250 62 M 180 105 L 250 148"
            stroke="#D0F59A"
            strokeWidth="1.5"
          />

          <rect
            x="250"
            y="34"
            width="256"
            height="54"
            rx="5"
            fill="#171A1B"
            stroke="#D0F59A"
          />
          <text
            x="266"
            y="57"
            fill="#D0F59A"
            fontSize="10.5"
            fontFamily="var(--font-geist-mono), monospace"
          >
            RECOVER ROUTE
          </text>
          <text
            x="266"
            y="75"
            fill="#F5F5F2"
            fontSize="12"
            fontFamily="var(--font-geist-sans), sans-serif"
          >
            Re-solve residual 50 USDC within deadline
          </text>

          <rect
            x="250"
            y="122"
            width="256"
            height="54"
            rx="5"
            fill="#171A1B"
            stroke="#E86D6D"
          />
          <text
            x="266"
            y="145"
            fill="#E86D6D"
            fontSize="10.5"
            fontFamily="var(--font-geist-mono), monospace"
          >
            SAFE STOP FALLBACK
          </text>
          <text
            x="266"
            y="163"
            fill="#F5F5F2"
            fontSize="12"
            fontFamily="var(--font-geist-sans), sans-serif"
          >
            Halt without duplicate spend; escalate
          </text>
        </g>
      )}

      {/* Stage 7 & 8: Evaluate & Improve */}
      {(stageIndex === 7 || stageIndex === 8) && (
        <g>
          <rect
            x="32"
            y="44"
            width="210"
            height="122"
            rx="5"
            fill="#171A1B"
            stroke="#2B302E"
          />
          <text
            x="48"
            y="72"
            fill="#969C98"
            fontSize="10"
            fontFamily="var(--font-geist-mono), monospace"
          >
            {stageIndex === 7 ? "COUNTERFACTUAL REGRET" : "WORLD MODEL CALIBRATION"}
          </text>
          <text
            x="48"
            y="98"
            fill="#F5F5F2"
            fontSize="13.5"
            fontWeight="600"
            fontFamily="var(--font-space-grotesk), sans-serif"
          >
            {stageIndex === 7
              ? "Realized vs Feasible Best"
              : "Bayesian Prior Update"}
          </text>
          <text
            x="48"
            y="124"
            fill="#D0F59A"
            fontSize="11.5"
            fontFamily="var(--font-geist-mono), monospace"
          >
            {stageIndex === 7
              ? "Regret Delta: 0.00 USDC"
              : "Relay Prior Updated (v4.2)"}
          </text>
          <text
            x="48"
            y="146"
            fill="#969C98"
            fontSize="10.5"
            fontFamily="var(--font-geist-mono), monospace"
          >
            Source: Hedera HCS Receipt
          </text>

          <path d="M 242 105 L 296 105" stroke="#D0F59A" strokeWidth="2" />
          <polygon points="296,100 306,105 296,110" fill="#D0F59A" />

          <rect
            x="306"
            y="44"
            width="202"
            height="122"
            rx="5"
            fill="#171A1B"
            stroke="#D0F59A"
          />
          <text
            x="322"
            y="72"
            fill="#D0F59A"
            fontSize="10"
            fontFamily="var(--font-geist-mono), monospace"
          >
            NEXT TREASURY CYCLE
          </text>
          <text
            x="322"
            y="98"
            fill="#F5F5F2"
            fontSize="13.5"
            fontWeight="600"
            fontFamily="var(--font-space-grotesk), sans-serif"
          >
            Improved Judgment
          </text>
          <text
            x="322"
            y="124"
            fill="#969C98"
            fontSize="11"
            fontFamily="var(--font-geist-sans), sans-serif"
          >
            Sharper EVSI &amp; latency bounds
          </text>
        </g>
      )}
    </svg>
  );
}

export function LifecycleTimelineSection() {
  const [activeIndex, setActiveIndex] = useState(1);
  const current =
    LIFECYCLE_STAGES.find((s) => s.index === activeIndex) ?? LIFECYCLE_STAGES[0];

  return (
    <section
      aria-labelledby="lifecycle-heading"
      className="axiom-glass-section relative border-b border-[var(--axiom-border)] py-20 lg:py-24"
    >
      <ScrollHorizonLine className="absolute top-0 left-0 right-0" />
      <div className="axiom-container">
        <ScrollReveal variant="up" amount={0.18}>
          <div className="flex flex-col justify-between gap-4 lg:flex-row lg:items-end">
            <div>
              <h2
                id="lifecycle-heading"
                className="font-display text-[clamp(1.9rem,3.2vw,2.85rem)] font-bold leading-[1.08] tracking-[-0.025em] text-[var(--axiom-ink)]"
              >
                Eight-Stage Closed Loop
              </h2>
              <p className="mt-2 max-w-[48ch] text-sm text-[var(--axiom-ink-secondary)]">
                Inspect each autonomous state transition from early obligation
                detection to HCS calibration.
              </p>
            </div>
            <div className="font-mono-tabular text-xs text-[var(--axiom-accent)]">
              ACTIVE STAGE: 0{current.index} / 0{LIFECYCLE_STAGES.length}
            </div>
          </div>
        </ScrollReveal>

        {/* Desktop Connected Horizontal Timeline Rail (lg+) */}
        <ScrollReveal variant="scale" delay={0.08} amount={0.1}>
          <div className="relative mt-8 hidden lg:block">
            {/* Connected Background Track & Dynamic Fill */}
            <div
              aria-hidden="true"
              className="pointer-events-none absolute top-3.5 right-6 left-6 h-px bg-[var(--axiom-border)]"
            />
            <div
              aria-hidden="true"
              className="pointer-events-none absolute top-3.5 left-6 right-6 h-px origin-left bg-[var(--axiom-accent)] transition-transform duration-300"
              style={{
                transform: `scaleX(${(activeIndex - 1) / (LIFECYCLE_STAGES.length - 1)})`,
              }}
            />

            <div
              className="relative grid grid-cols-8 gap-2"
              role="tablist"
              aria-label="Eight-stage decision lifecycle"
            >
              {LIFECYCLE_STAGES.map((stage) => {
                const selected = stage.index === activeIndex;
                const passed = stage.index < activeIndex;
                return (
                  <button
                    key={stage.index}
                    type="button"
                    role="tab"
                    aria-selected={selected}
                    onClick={() => setActiveIndex(stage.index)}
                    className={`group relative flex min-h-[76px] flex-col justify-between rounded border p-3 text-left transition-colors ${
                      selected
                        ? "border-[var(--axiom-accent)] bg-[#171A1B]/95"
                        : passed
                          ? "border-[var(--axiom-accent-border)] bg-[#0D0F10]/85"
                          : "border-[var(--axiom-border)] bg-[#0D0F10]/70 hover:border-[var(--axiom-border-strong)]"
                    }`}
                  >
                    <div className="flex w-full items-center justify-between">
                      <span
                        className={`font-mono-tabular text-xs font-semibold ${
                          selected || passed
                            ? "text-[var(--axiom-accent)]"
                            : "text-[var(--axiom-ink-secondary)]"
                        }`}
                      >
                        0{stage.index}
                      </span>
                      <span
                        className={`h-2 w-2 rounded-full ${
                          selected
                            ? "bg-[var(--axiom-accent)]"
                            : passed
                              ? "bg-[var(--axiom-accent)]/60"
                              : "bg-[var(--axiom-border-strong)]"
                        }`}
                      />
                    </div>
                    <span className="font-display text-[13px] font-semibold leading-tight text-[var(--axiom-ink)]">
                      {stage.title}
                    </span>
                  </button>
                );
              })}
            </div>
          </div>

          {/* Mobile / Tablet Selector (< lg) */}
          <div className="mt-7 grid grid-cols-2 gap-2 sm:grid-cols-4 lg:hidden">
            {LIFECYCLE_STAGES.map((stage) => {
              const selected = stage.index === activeIndex;
              return (
                <button
                  key={stage.index}
                  type="button"
                  onClick={() => setActiveIndex(stage.index)}
                  aria-pressed={selected}
                  className={`flex min-h-[56px] flex-col justify-between rounded border p-3 text-left transition-colors ${
                    selected
                      ? "border-[var(--axiom-accent)] bg-[var(--axiom-surface)]"
                      : "border-[var(--axiom-border)] bg-[var(--axiom-bg-alt)]"
                  }`}
                >
                  <span
                    className={`font-mono-tabular text-[11px] font-semibold ${
                      selected
                        ? "text-[var(--axiom-accent)]"
                        : "text-[var(--axiom-ink-secondary)]"
                    }`}
                  >
                    0{stage.index}
                  </span>
                  <span className="font-display text-xs font-semibold text-[var(--axiom-ink)]">
                    {stage.title}
                  </span>
                </button>
              );
            })}
          </div>

          {/* Active Stage Blueprint & Schematic */}
          <motion.div
            key={current.index}
            initial={{ opacity: 0, y: 6 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.25, ease: [0.16, 1, 0.3, 1] }}
            className="mt-6 grid grid-cols-1 gap-6 rounded-lg border border-[var(--axiom-border)] bg-[#0D0F10]/85 p-5 sm:p-6 lg:grid-cols-12 lg:items-center"
          >
            <div className="min-w-0 lg:col-span-5">
              <div className="flex items-center justify-between gap-2">
                <span className="font-mono-tabular text-xs font-semibold text-[var(--axiom-accent)]">
                  STAGE 0{current.index} {"//"} {current.moduleRef}
                </span>
                <SpecTooltip
                  label="Inspect detailed stage mechanics"
                  content={current.description}
                />
              </div>

              <h3 className="mt-2 font-display text-xl font-bold text-[var(--axiom-ink)] sm:text-2xl">
                {current.headline}
              </h3>

              <div className="mt-5 grid grid-cols-1 gap-3 border-t border-[var(--axiom-border)] pt-4">
                <div className="rounded border border-[var(--axiom-border)] bg-[var(--axiom-surface)] p-3">
                  <div className="font-mono-tabular text-[10px] text-[var(--axiom-ink-secondary)]">
                    INPUT CONTRACT
                  </div>
                  <div className="mt-1 font-mono-tabular text-xs text-[var(--axiom-ink)]">
                    {current.inputContract}
                  </div>
                </div>
                <div className="rounded border border-[var(--axiom-accent-border)] bg-[var(--axiom-accent-dim)] p-3">
                  <div className="font-mono-tabular text-[10px] text-[var(--axiom-accent)]">
                    OUTPUT CONTRACT
                  </div>
                  <div className="mt-1 font-mono-tabular text-xs text-[var(--axiom-ink)]">
                    {current.outputContract}
                  </div>
                </div>
              </div>
            </div>

            <div className="min-w-0 lg:col-span-7">
              <StageVisualizer stageIndex={current.index} />
            </div>
          </motion.div>
        </ScrollReveal>
      </div>
    </section>
  );
}
