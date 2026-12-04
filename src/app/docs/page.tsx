import type { Metadata } from "next";
import Link from "next/link";
import { ArrowLeft, ArrowRight, ShieldCheck } from "lucide-react";
import { SiteHeader } from "@/components/chrome/SiteHeader";
import { SiteFooter } from "@/components/chrome/SiteFooter";
import { INTELLIGENCE_MODULES, SECURITY_CONTROLS } from "@/lib/axiom-data";

export const metadata: Metadata = {
  title: "Documentation",
  description:
    "Technical documentation for AXIOM: nine intelligence systems, EVSI information economics, neuro-symbolic proof verification, ENSv2, x402, and Hedera HCS.",
};

export default function DocsPage() {
  return (
    <div className="flex min-h-screen flex-col bg-transparent">
      <SiteHeader />

      <main id="top" className="axiom-glass-section flex-1 py-12 lg:py-16">
        <div className="axiom-container grid grid-cols-1 gap-10 lg:grid-cols-12">
          {/* Sidebar Table of Contents */}
          <aside className="lg:sticky lg:top-24 lg:col-span-3 lg:self-start">
            <Link
              href="/"
              className="inline-flex items-center gap-1.5 font-mono-tabular text-xs text-[var(--axiom-ink-secondary)] hover:text-[var(--axiom-ink)]"
            >
              <ArrowLeft className="h-3.5 w-3.5" />
              Overview
            </Link>

            <nav
              aria-label="Documentation sections"
              className="mt-6 space-y-2 border-l border-[var(--axiom-border)] pl-4 text-sm"
            >
              <a
                href="#positioning"
                className="block py-1 text-[var(--axiom-ink-secondary)] hover:text-[var(--axiom-ink)]"
              >
                1. Purpose &amp; Differentiation
              </a>
              <a
                href="#architecture"
                className="block py-1 text-[var(--axiom-ink-secondary)] hover:text-[var(--axiom-ink)]"
              >
                2. Nine Intelligence Systems
              </a>
              <a
                href="#evsi"
                className="block py-1 text-[var(--axiom-ink-secondary)] hover:text-[var(--axiom-ink)]"
              >
                3. EVSI &amp; x402 Economics
              </a>
              <a
                href="#cross-chain-scope"
                className="block py-1 text-[var(--axiom-ink-secondary)] hover:text-[var(--axiom-ink)]"
              >
                4. Cross-Chain Boundaries
              </a>
              <a
                href="#guardrails"
                className="block py-1 text-[var(--axiom-ink-secondary)] hover:text-[var(--axiom-ink)]"
              >
                5. Security Guardrails
              </a>
            </nav>

            <div className="mt-8">
              <Link
                href="/app"
                className="inline-flex min-h-[42px] w-full items-center justify-center gap-2 rounded bg-[var(--axiom-accent)] px-4 text-xs font-semibold text-[var(--axiom-accent-ink)]"
              >
                Open Workspace Simulation
                <ArrowRight className="h-3.5 w-3.5" />
              </Link>
            </div>
          </aside>

          {/* Documentation Body */}
          <article className="space-y-14 lg:col-span-9">
            <header className="border-b border-[var(--axiom-border)] pb-8">
              <div className="font-mono-tabular text-xs text-[var(--axiom-accent)]">
                AXIOM // TECHNICAL REFERENCE
              </div>
              <h1 className="mt-3 font-display text-3xl font-bold tracking-tight text-[var(--axiom-ink)] sm:text-4xl">
                Predictive and Adaptive Cross-Chain Financial Intelligence
              </h1>
              <p className="mt-4 max-w-[68ch] text-base leading-relaxed text-[var(--axiom-ink-secondary)]">
                AXIOM is an autonomous financial intelligence agent built for
                deadline-constrained treasury liquidity management. Rather than
                executing brittle, static trigger scripts, AXIOM evaluates
                uncertainty, acquires information strictly when economically
                justified, challenges candidate routes before signing, and
                records decision evidence on Hedera Consensus Service (HCS).
              </p>
            </header>

            <section id="positioning" className="space-y-4">
              <h2 className="font-display text-2xl font-bold text-[var(--axiom-ink)]">
                1. Purpose &amp; Differentiation
              </h2>
              <p className="max-w-[68ch] leading-relaxed text-[var(--axiom-ink-secondary)]">
                AXIOM is not a trading bot, a bridge aggregator, a conventional
                portfolio tracker, or a chatbot that executes user prompts
                blindly. Its differentiating core is autonomous financial
                judgment under incomplete information and strict settlement
                deadlines.
              </p>
            </section>

            <section id="architecture" className="space-y-6">
              <h2 className="font-display text-2xl font-bold text-[var(--axiom-ink)]">
                2. Nine Intelligence Systems
              </h2>
              <div className="divide-y divide-[var(--axiom-border)] border-y border-[var(--axiom-border)]">
                {INTELLIGENCE_MODULES.map((mod) => (
                  <div key={mod.id} className="py-5">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <h3 className="font-display text-lg font-semibold text-[var(--axiom-ink)]">
                        <span className="mr-2 font-mono-tabular text-sm text-[var(--axiom-accent)]">
                          {mod.number}.
                        </span>
                        {mod.name}
                      </h3>
                      <span className="font-mono-tabular text-xs text-[var(--axiom-ink-secondary)]">
                        {mod.theme}
                      </span>
                    </div>
                    <p className="mt-2 max-w-[68ch] text-sm leading-relaxed text-[var(--axiom-ink-secondary)]">
                      {mod.technicalDetail}
                    </p>
                  </div>
                ))}
              </div>
            </section>

            <section id="evsi" className="space-y-4">
              <h2 className="font-display text-2xl font-bold text-[var(--axiom-ink)]">
                3. Expected Value of Sample Information (EVSI) &amp; x402
              </h2>
              <p className="max-w-[68ch] leading-relaxed text-[var(--axiom-ink-secondary)]">
                Paying for fresh external liquidity or relay congestion proofs
                via HTTP 402 (x402) carries real treasury cost. The
                Intelligence Portfolio Optimizer computes EVSI prior to
                dispatching payment:
              </p>
              <div className="rounded border border-[var(--axiom-border)] bg-[var(--axiom-bg-alt)] p-4 font-mono-tabular text-xs text-[var(--axiom-ink)]">
                Acquire x402 evidence iff: E[Utility(with_info)] -
                E[Utility(prior)] &gt; fee_x402
              </div>
              <p className="max-w-[68ch] text-sm leading-relaxed text-[var(--axiom-ink-secondary)]">
                Under normal market depth, local SaucerSwap pricing makes paid
                telemetry unnecessary (EVSI &lt; 0.12 USDC), so AXIOM skips the
                fee. Under liquidity shocks or relay tail latency, EVSI rises
                above query cost and triggers x402 acquisition from an
                ENSv2-authorized provider.
              </p>
            </section>

            <section id="cross-chain-scope" className="space-y-4">
              <h2 className="font-display text-2xl font-bold text-[var(--axiom-ink)]">
                4. Cross-Chain Architectural Boundaries
              </h2>
              <div className="rounded border border-[var(--axiom-border-strong)] bg-[var(--axiom-bg-alt)] p-5 text-sm leading-relaxed text-[var(--axiom-ink-secondary)]">
                <p>
                  <strong className="text-[var(--axiom-ink)]">
                    Capital sourcing:
                  </strong>{" "}
                  Uniswap and Unichain provide external treasury reserves and
                  executable swap quotes. Uniswap does not directly bridge
                  tokens onto Hedera.
                </p>
                <p className="mt-3">
                  <strong className="text-[var(--axiom-ink)]">
                    Identity &amp; intelligence:
                  </strong>{" "}
                  ENSv2 resolves active provider credentials and revocations;
                  x402 governs paid evidence requests.
                </p>
                <p className="mt-3">
                  <strong className="text-[var(--axiom-ink)]">
                    Financial settlement &amp; scope distinction:
                  </strong>{" "}
                  Hedera and SaucerSwap execute local swaps, final USDC
                  settlement, and HCS logging. Cross-chain movement from
                  Unichain to Hedera relies on a proposed transfer route kept
                  architecturally distinct from integrations tested end to end.
                </p>
              </div>
            </section>

            <section id="guardrails" className="space-y-4">
              <h2 className="font-display text-2xl font-bold text-[var(--axiom-ink)]">
                5. Deterministic Security Boundaries
              </h2>
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                {SECURITY_CONTROLS.map((ctrl) => (
                  <div
                    key={ctrl.id}
                    className="rounded border border-[var(--axiom-border)] bg-[var(--axiom-bg-alt)] p-4"
                  >
                    <div className="flex items-center gap-2 font-display text-sm font-semibold text-[var(--axiom-ink)]">
                      <ShieldCheck className="h-4 w-4 text-[var(--axiom-accent)]" />
                      {ctrl.title}
                    </div>
                    <p className="mt-1.5 text-xs leading-relaxed text-[var(--axiom-ink-secondary)]">
                      {ctrl.mechanism}
                    </p>
                  </div>
                ))}
              </div>
            </section>
          </article>
        </div>
      </main>

      <SiteFooter />
    </div>
  );
}
