import Link from "next/link";
import { AxiomMark, GithubMark } from "@/components/icons/BrandMarks";

export function SiteFooter() {
  return (
    <footer className="axiom-glass-footer border-t border-[var(--axiom-border)] py-14 text-sm text-[var(--axiom-ink-secondary)]">
        <div className="axiom-container">
          <div className="grid grid-cols-1 gap-10 md:grid-cols-12">
            {/* Brand & Tagline */}
            <div className="md:col-span-5">
              <Link
                href="/#top"
                className="inline-flex items-center gap-2.5 text-[var(--axiom-ink)]"
              >
                <AxiomMark className="h-7 w-7" />
                <span className="font-display text-lg font-bold tracking-[-0.02em]">
                  AXIOM
                </span>
              </Link>
              <p className="mt-3 max-w-[38ch] leading-relaxed text-[var(--axiom-ink-secondary)]">
                Predictive and Adaptive Cross-Chain Financial Intelligence.
              </p>
              <p className="mt-4 font-mono-tabular text-xs text-[var(--axiom-ink-secondary)]">
                AXIOM — Anticipate. Challenge. Recover. Improve.
              </p>
            </div>

            {/* Product */}
            <div className="md:col-span-2">
              <h2 className="font-mono-tabular text-xs font-semibold text-[var(--axiom-ink)]">
                Product
              </h2>
              <ul className="mt-4 space-y-2.5">
                <li>
                  <Link
                    href="/#top"
                    className="transition-colors hover:text-[var(--axiom-ink)]"
                  >
                    Overview
                  </Link>
                </li>
                <li>
                  <Link
                    href="/#intelligence-action"
                    className="transition-colors hover:text-[var(--axiom-ink)]"
                  >
                    Intelligence
                  </Link>
                </li>
                <li>
                  <Link
                    href="/app"
                    className="transition-colors hover:text-[var(--axiom-ink)]"
                  >
                    Treasury
                  </Link>
                </li>
                <li>
                  <Link
                    href="/app?view=activity"
                    className="transition-colors hover:text-[var(--axiom-ink)]"
                  >
                    Activity
                  </Link>
                </li>
              </ul>
            </div>

            {/* Technology */}
            <div className="md:col-span-3">
              <h2 className="font-mono-tabular text-xs font-semibold text-[var(--axiom-ink)]">
                Technology
              </h2>
              <ul className="mt-4 space-y-2.5">
                <li>
                  <Link
                    href="/#ecosystem"
                    className="transition-colors hover:text-[var(--axiom-ink)]"
                  >
                    Hedera
                  </Link>
                </li>
                <li>
                  <Link
                    href="/#ecosystem"
                    className="transition-colors hover:text-[var(--axiom-ink)]"
                  >
                    Uniswap
                  </Link>
                </li>
                <li>
                  <Link
                    href="/#cross-chain"
                    className="transition-colors hover:text-[var(--axiom-ink)]"
                  >
                    ENS
                  </Link>
                </li>
                <li>
                  <Link
                    href="/#cross-chain"
                    className="transition-colors hover:text-[var(--axiom-ink)]"
                  >
                    x402
                  </Link>
                </li>
              </ul>
            </div>

            {/* Resources */}
            <div className="md:col-span-2">
              <h2 className="font-mono-tabular text-xs font-semibold text-[var(--axiom-ink)]">
                Resources
              </h2>
              <ul className="mt-4 space-y-2.5">
                <li>
                  <Link
                    href="/docs"
                    className="transition-colors hover:text-[var(--axiom-ink)]"
                  >
                    Documentation
                  </Link>
                </li>
                <li>
                  <a
                    href="https://github.com/Div1912/AXIOM-4.0"
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-1.5 transition-colors hover:text-[var(--axiom-ink)]"
                  >
                    <GithubMark className="h-3.5 w-3.5" />
                    GitHub
                  </a>
                </li>
                <li>
                  <Link
                    href="/#architecture"
                    className="transition-colors hover:text-[var(--axiom-ink)]"
                  >
                    Architecture
                  </Link>
                </li>
              </ul>
            </div>
          </div>

          <div className="mt-12 flex flex-col justify-between gap-3 border-t border-[var(--axiom-border)] pt-6 text-xs text-[var(--axiom-ink-secondary)] sm:flex-row sm:items-center">
            <p>
              Protocol names and marks (Hedera, Uniswap, Unichain, ENS, x402,
              SaucerSwap) are trademarks of their respective owners.
            </p>
            <p className="font-mono-tabular">
              Landing demonstrations run deterministic simulations without
              custodial keys or live execution.
            </p>
          </div>
        </div>
      </footer>
  );
}
