export function ProblemSection() {
  const problems = [
    {
      index: "01",
      title: "Fragmented liquidity",
      body: "Financial capital exists across multiple blockchain networks while payment obligations require settlement on a specific network.",
      meta: "CROSS-CHAIN SHORTFALL",
    },
    {
      index: "02",
      title: "Incomplete financial information",
      body: "Market prices, liquidity conditions, transaction costs, and cross-chain delivery estimates can be incomplete, stale, or contradictory.",
      meta: "UNCERTAIN TELEMETRY",
    },
    {
      index: "03",
      title: "Rigid financial automation",
      body: "Conventional automation follows predetermined rules and often struggles when unexpected financial conditions invalidate existing strategies.",
      meta: "BRITTLE EXECUTION",
    },
  ];

  return (
    <section
      id="product"
      aria-labelledby="problem-heading"
      className="border-b border-[var(--axiom-border)] bg-[var(--axiom-bg)] py-20 lg:py-28"
    >
      <div className="axiom-container grid grid-cols-1 items-start gap-12 lg:grid-cols-12 lg:gap-12">
        {/* Left: Editorial Dossier */}
        <div className="min-w-0 lg:col-span-6">
          <h2
            id="problem-heading"
            className="font-display text-[clamp(2rem,3.4vw,3rem)] font-bold leading-[1.1] tracking-[-0.025em] text-[var(--axiom-ink)]"
          >
            Capital is fragmented. Financial decisions are still reactive.
          </h2>

          <div className="mt-10 divide-y divide-[var(--axiom-border)] border-y border-[var(--axiom-border)]">
            {problems.map((item) => (
              <article key={item.index} className="py-6 first:pt-5 last:pb-5">
                <div className="flex items-baseline justify-between gap-4">
                  <h3 className="font-display text-xl font-semibold text-[var(--axiom-ink)]">
                    <span className="mr-3 font-mono-tabular text-sm font-medium text-[var(--axiom-accent)]">
                      {item.index}
                    </span>
                    {item.title}
                  </h3>
                  <span className="hidden shrink-0 font-mono-tabular text-[11px] text-[var(--axiom-ink-secondary)] sm:inline">
                    {item.meta}
                  </span>
                </div>
                <p className="mt-2.5 max-w-[60ch] text-[15px] leading-[1.65] text-[var(--axiom-ink-secondary)]">
                  {item.body}
                </p>
              </article>
            ))}
          </div>
        </div>

        {/* Right: Distributed Capital vs Urgent Obligation Schematic */}
        <div className="min-w-0 lg:col-span-6">
          <div className="rounded-lg border border-[var(--axiom-border)] bg-[var(--axiom-bg-alt)] p-5 sm:p-6">
            <div className="flex items-center justify-between border-b border-[var(--axiom-border)] pb-3">
              <span className="font-mono-tabular text-xs font-medium text-[var(--axiom-ink)]">
                LIQUIDITY DISTRIBUTION VS OBLIGATION
              </span>
              <span className="rounded border border-[var(--axiom-warn)]/40 bg-[var(--axiom-warn-dim)] px-2.5 py-0.5 font-mono-tabular text-[11px] font-medium text-[var(--axiom-warn)]">
                80.00 USDC SHORTFALL
              </span>
            </div>

            <div className="mt-4 overflow-hidden rounded border border-[var(--axiom-border)] bg-[#0D0F10] p-3">
              <svg
                viewBox="0 0 560 360"
                className="h-auto w-full"
                role="img"
                aria-label="Diagram comparing distributed liquidity across Unichain and Ethereum against a 100 USDC deadline obligation on Hedera"
              >
                {/* Background structural columns */}
                <line
                  x1="280"
                  y1="16"
                  x2="280"
                  y2="344"
                  stroke="#2B302E"
                  strokeDasharray="4 4"
                />
                <text
                  x="130"
                  y="28"
                  textAnchor="middle"
                  fill="#969C98"
                  fontSize="10.5"
                  fontFamily="var(--font-geist-mono), monospace"
                >
                  DISTRIBUTED CAPITAL POOLS
                </text>
                <text
                  x="430"
                  y="28"
                  textAnchor="middle"
                  fill="#969C98"
                  fontSize="10.5"
                  fontFamily="var(--font-geist-mono), monospace"
                >
                  SETTLEMENT TARGET
                </text>

                {/* Pool 1: Hedera Local */}
                <g transform="translate(24, 52)">
                  <rect
                    width="212"
                    height="72"
                    rx="5"
                    fill="#171A1B"
                    stroke="#2B302E"
                  />
                  <text
                    x="14"
                    y="24"
                    fill="#F5F5F2"
                    fontSize="13"
                    fontWeight="600"
                    fontFamily="var(--font-space-grotesk), sans-serif"
                  >
                    Hedera Treasury
                  </text>
                  <text
                    x="14"
                    y="45"
                    fill="#D0F59A"
                    fontSize="12"
                    fontFamily="var(--font-geist-mono), monospace"
                  >
                    20.00 USDC + HBAR
                  </text>
                  <text
                    x="14"
                    y="61"
                    fill="#969C98"
                    fontSize="10.5"
                    fontFamily="var(--font-geist-mono), monospace"
                  >
                    Local SaucerSwap depth varies
                  </text>
                </g>

                {/* Pool 2: Unichain */}
                <g transform="translate(24, 146)">
                  <rect
                    width="212"
                    height="72"
                    rx="5"
                    fill="#171A1B"
                    stroke="#2B302E"
                  />
                  <text
                    x="14"
                    y="24"
                    fill="#F5F5F2"
                    fontSize="13"
                    fontWeight="600"
                    fontFamily="var(--font-space-grotesk), sans-serif"
                  >
                    Unichain (Uniswap v4)
                  </text>
                  <text
                    x="14"
                    y="45"
                    fill="#F5F5F2"
                    fontSize="12"
                    fontFamily="var(--font-geist-mono), monospace"
                  >
                    External Capital Reserve
                  </text>
                  <text
                    x="14"
                    y="61"
                    fill="#E5B85C"
                    fontSize="10.5"
                    fontFamily="var(--font-geist-mono), monospace"
                  >
                    Relay ETA uncertain (4m–13m)
                  </text>
                </g>

                {/* Pool 3: Stale Telemetry Risk */}
                <g transform="translate(24, 240)">
                  <rect
                    width="212"
                    height="72"
                    rx="5"
                    fill="#121515"
                    stroke="#E86D6D"
                    strokeOpacity="0.45"
                    strokeDasharray="4 3"
                  />
                  <text
                    x="14"
                    y="24"
                    fill="#F5F5F2"
                    fontSize="13"
                    fontWeight="600"
                    fontFamily="var(--font-space-grotesk), sans-serif"
                  >
                    Unverified Quote Feeds
                  </text>
                  <text
                    x="14"
                    y="45"
                    fill="#E86D6D"
                    fontSize="11.5"
                    fontFamily="var(--font-geist-mono), monospace"
                  >
                    Stale / Contradictory Pricing
                  </text>
                  <text
                    x="14"
                    y="61"
                    fill="#969C98"
                    fontSize="10.5"
                    fontFamily="var(--font-geist-mono), monospace"
                  >
                    Static rules fail silently here
                  </text>
                </g>

                {/* Convergence Arrows across uncertainty gap */}
                <path
                  d="M 236 88 L 324 148"
                  stroke="#969C98"
                  strokeWidth="1.25"
                />
                <path
                  d="M 236 182 L 324 182"
                  stroke="#E5B85C"
                  strokeWidth="1.25"
                  strokeDasharray="4 4"
                />
                <path
                  d="M 236 276 L 324 212"
                  stroke="#E86D6D"
                  strokeWidth="1.25"
                  strokeDasharray="3 3"
                />

                {/* Gap label pill */}
                <rect
                  x="246"
                  y="168"
                  width="68"
                  height="26"
                  rx="4"
                  fill="#171A1B"
                  stroke="#3B423F"
                />
                <text
                  x="280"
                  y="185"
                  textAnchor="middle"
                  fill="#E5B85C"
                  fontSize="10"
                  fontWeight="600"
                  fontFamily="var(--font-geist-mono), monospace"
                >
                  GAP
                </text>

                {/* Urgent Obligation Target */}
                <g transform="translate(326, 98)">
                  <rect
                    width="210"
                    height="172"
                    rx="6"
                    fill="#171A1B"
                    stroke="#D0F59A"
                    strokeWidth="1.5"
                  />
                  <rect
                    x="14"
                    y="14"
                    width="182"
                    height="24"
                    rx="3"
                    fill="rgba(208, 245, 154, 0.12)"
                  />
                  <text
                    x="105"
                    y="30"
                    textAnchor="middle"
                    fill="#D0F59A"
                    fontSize="10.5"
                    fontWeight="600"
                    fontFamily="var(--font-geist-mono), monospace"
                  >
                    DEADLINE: 10m 00s
                  </text>
                  <text
                    x="18"
                    y="66"
                    fill="#969C98"
                    fontSize="11"
                    fontFamily="var(--font-geist-mono), monospace"
                  >
                    REQUIRED ON HEDERA
                  </text>
                  <text
                    x="18"
                    y="94"
                    fill="#F5F5F2"
                    fontSize="24"
                    fontWeight="700"
                    fontFamily="var(--font-space-grotesk), sans-serif"
                  >
                    100.00 USDC
                  </text>
                  <line
                    x1="18"
                    y1="112"
                    x2="192"
                    y2="112"
                    stroke="#2B302E"
                  />
                  <text
                    x="18"
                    y="134"
                    fill="#969C98"
                    fontSize="11.5"
                    fontFamily="var(--font-geist-mono), monospace"
                  >
                    Existing: 20.00 USDC
                  </text>
                  <text
                    x="18"
                    y="154"
                    fill="#E5B85C"
                    fontSize="11.5"
                    fontWeight="600"
                    fontFamily="var(--font-geist-mono), monospace"
                  >
                    Shortfall: 80.00 USDC
                  </text>
                </g>
              </svg>
            </div>

            <p className="mt-4 text-sm leading-relaxed text-[var(--axiom-ink-secondary)]">
              Static cron bots assume liquidity stays deep and bridge relays
              settle on schedule. Treasury operators need judgment that prices
              uncertainty before capital moves.
            </p>
          </div>
        </div>
      </div>
    </section>
  );
}
