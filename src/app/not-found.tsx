import Link from "next/link";
import { SiteHeader } from "@/components/chrome/SiteHeader";
import { SiteFooter } from "@/components/chrome/SiteFooter";

export default function NotFoundPage() {
  return (
    <div className="flex min-h-screen flex-col bg-transparent">
      <SiteHeader />
      <main className="axiom-glass-section flex flex-1 items-center py-24">
        <div className="axiom-container max-w-2xl">
          <div className="font-mono-tabular text-xs text-[var(--axiom-accent)]">
            404 // ROUTE NOT FOUND
          </div>
          <h1 className="mt-3 font-display text-4xl font-bold tracking-tight text-[var(--axiom-ink)]">
            This resource does not exist.
          </h1>
          <p className="mt-3 text-base text-[var(--axiom-ink-secondary)]">
            Return to the AXIOM overview, inspect the interactive treasury
            workspace simulation, or review the technical documentation.
          </p>
          <div className="mt-7 flex flex-wrap gap-3">
            <Link
              href="/"
              className="inline-flex min-h-[44px] items-center rounded bg-[var(--axiom-accent)] px-5 text-sm font-semibold text-[var(--axiom-accent-ink)]"
            >
              Return Home
            </Link>
            <Link
              href="/app"
              className="inline-flex min-h-[44px] items-center rounded border border-[var(--axiom-border)] bg-[var(--axiom-surface)] px-5 text-sm font-medium text-[var(--axiom-ink)]"
            >
              Launch Simulation
            </Link>
            <Link
              href="/docs"
              className="inline-flex min-h-[44px] items-center rounded border border-[var(--axiom-border)] bg-[var(--axiom-surface)] px-5 text-sm font-medium text-[var(--axiom-ink)]"
            >
              Documentation
            </Link>
          </div>
        </div>
      </main>
      <SiteFooter />
    </div>
  );
}
