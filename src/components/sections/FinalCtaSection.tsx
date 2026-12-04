import Link from "next/link";
import { ArrowRight, BookOpen, ShieldCheck, Cpu, FileCheck2 } from "lucide-react";
import { AxiomMark } from "@/components/icons/BrandMarks";
import { ScrollHorizonLine, ScrollReveal } from "@/components/motion/ScrollReveal";

const PILLARS = [
  {
    icon: ShieldCheck,
    label: "Bounded Execution",
    value: "Pre-Execution Proof",
  },
  {
    icon: Cpu,
    label: "Information Pricing",
    value: "EVSI > x402 Cost",
  },
  {
    icon: FileCheck2,
    label: "Audit Record",
    value: "Hedera HCS Logs",
  },
] as const;

export function FinalCtaSection() {
  return (
    <section
      aria-labelledby="final-cta-heading"
      className="axiom-glass-section-alt relative border-b border-[var(--axiom-border)] py-20 lg:py-24"
    >
      <ScrollHorizonLine className="absolute top-0 left-0 right-0" once={true} />
      <div className="axiom-container">
        <ScrollReveal variant="scale" once={true} amount={0.14}>
          <div className="relative overflow-hidden rounded-lg border border-[var(--axiom-border-strong)] bg-[#0D0F10]/82 px-6 py-14 backdrop-blur-md sm:px-12 lg:px-16 lg:py-18">
            <div className="flex flex-col justify-between gap-10 lg:flex-row lg:items-center">
              <div className="max-w-xl">
                <div className="inline-flex items-center gap-2 font-mono-tabular text-xs font-medium text-[var(--axiom-accent)]">
                  <AxiomMark className="h-5 w-5" />
                  <span>AXIOM</span>
                </div>

                <h2
                  id="final-cta-heading"
                  className="mt-4 font-display text-[clamp(2.2rem,4.4vw,3.5rem)] font-bold leading-[1.04] tracking-[-0.03em] text-[var(--axiom-ink)]"
                >
                  Intelligence before execution.
                </h2>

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
                    Documentation
                  </Link>
                </div>
              </div>

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-3 lg:w-[440px] lg:grid-cols-1">
                {PILLARS.map((item) => {
                  const Icon = item.icon;
                  return (
                    <div
                      key={item.label}
                      className="flex items-center justify-between gap-3 rounded-md border border-[var(--axiom-border)] bg-[var(--axiom-surface)]/80 px-4 py-3"
                    >
                      <div className="flex items-center gap-2.5">
                        <Icon className="h-4 w-4 text-[var(--axiom-accent)]" />
                        <span className="font-mono-tabular text-[11px] text-[var(--axiom-ink-secondary)]">
                          {item.label}
                        </span>
                      </div>
                      <span className="font-mono-tabular text-xs font-semibold text-[var(--axiom-ink)]">
                        {item.value}
                      </span>
                    </div>
                  );
                })}
              </div>
            </div>
          </div>
        </ScrollReveal>
      </div>
    </section>
  );
}
