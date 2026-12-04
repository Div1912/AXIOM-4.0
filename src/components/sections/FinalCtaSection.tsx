import Link from "next/link";
import { ArrowRight, BookOpen } from "lucide-react";
import { AxiomMark } from "@/components/icons/BrandMarks";

export function FinalCtaSection() {
  return (
    <section
      aria-labelledby="final-cta-heading"
      className="axiom-glass-section-alt border-b border-[var(--axiom-border)] py-20 lg:py-28"
    >
      <div className="axiom-container">
        <div className="relative overflow-hidden rounded-lg border border-[var(--axiom-border-strong)] bg-[#0D0F10]/78 px-6 py-14 backdrop-blur-md sm:px-12 lg:px-16 lg:py-20">
          <div className="relative z-10 grid grid-cols-1 items-center gap-10 lg:grid-cols-12">
            <div className="lg:col-span-8">
              <div className="inline-flex items-center gap-2.5 font-mono-tabular text-xs font-medium text-[var(--axiom-accent)]">
                <AxiomMark className="h-5 w-5" />
                <span>AXIOM</span>
              </div>

              <h2
                id="final-cta-heading"
                className="mt-4 font-display text-[clamp(2.25rem,4.5vw,3.75rem)] font-bold leading-[1.06] tracking-[-0.03em] text-[var(--axiom-ink)]"
              >
                Intelligence before execution.
              </h2>

              <p className="mt-4 max-w-[54ch] text-base leading-relaxed text-[var(--axiom-ink-secondary)] sm:text-lg">
                Anticipate financial obligations. Challenge every strategy.
                Execute with evidence. Improve through experience.
              </p>

              <div className="mt-8 flex flex-wrap items-center gap-3.5">
                <Link
                  href="/app/onboarding"
                  className="inline-flex min-h-[48px] items-center gap-2 rounded bg-[var(--axiom-accent)] px-6 text-[15px] font-semibold text-[var(--axiom-accent-ink)] transition-opacity hover:opacity-90 active:scale-[0.98]"
                >
                  Launch AXIOM
                  <ArrowRight className="h-4 w-4" />
                </Link>

                <Link
                  href="/docs"
                  className="inline-flex min-h-[48px] items-center gap-2 rounded border border-[var(--axiom-border-strong)] bg-[var(--axiom-surface)] px-5 text-[15px] font-medium text-[var(--axiom-ink)] transition-colors hover:border-[var(--axiom-ink-secondary)] hover:bg-[var(--axiom-surface-elevated)] active:scale-[0.98]"
                >
                  <BookOpen className="h-4 w-4 text-[var(--axiom-accent)]" />
                  Read the Documentation
                </Link>
              </div>
            </div>

            <div className="lg:col-span-4 lg:border-l lg:border-[var(--axiom-border)] lg:pl-10">
              <dl className="space-y-4 font-mono-tabular text-xs">
                <div className="border-b border-[var(--axiom-border)] pb-3">
                  <dt className="text-[var(--axiom-ink-secondary)]">MANDATE</dt>
                  <dd className="mt-1 text-sm font-semibold text-[var(--axiom-ink)]">
                    Anticipate. Challenge. Recover. Improve.
                  </dd>
                </div>
                <div className="border-b border-[var(--axiom-border)] pb-3">
                  <dt className="text-[var(--axiom-ink-secondary)]">
                    EXECUTION GUARDRAIL
                  </dt>
                  <dd className="mt-1 text-sm text-[var(--axiom-ink)]">
                    Deterministic boundaries before every signature
                  </dd>
                </div>
                <div>
                  <dt className="text-[var(--axiom-ink-secondary)]">
                    AUDIT TRAIL
                  </dt>
                  <dd className="mt-1 text-sm text-[var(--axiom-accent)]">
                    Hedera Consensus Service (HCS) proof logs
                  </dd>
                </div>
              </dl>
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}
