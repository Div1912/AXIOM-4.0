"use client";

import Link from "next/link";
import { RotateCcw, AlertTriangle } from "lucide-react";

export default function GlobalError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  return (
    <main className="flex min-h-screen items-center justify-center bg-[var(--axiom-bg)] px-6 py-16">
      <div className="w-full max-w-md rounded-lg border border-[var(--axiom-border-strong)] bg-[var(--axiom-bg-alt)] p-6">
        <div className="flex items-center gap-2 font-mono-tabular text-xs text-[var(--axiom-warn)]">
          <AlertTriangle className="h-4 w-4" />
          <span>RUNTIME BOUNDARY // SAFE RECOVERY</span>
        </div>
        <h1 className="mt-3 font-display text-2xl font-bold text-[var(--axiom-ink)]">
          Unable to render this view
        </h1>
        <p className="mt-2 text-sm text-[var(--axiom-ink-secondary)]">
          {error.message || "An unexpected client rendering error occurred."}
        </p>
        <div className="mt-6 flex flex-wrap gap-3">
          <button
            type="button"
            onClick={reset}
            className="inline-flex min-h-[42px] items-center gap-2 rounded bg-[var(--axiom-accent)] px-4 text-xs font-semibold text-[var(--axiom-accent-ink)]"
          >
            <RotateCcw className="h-3.5 w-3.5" />
            Retry View
          </button>
          <Link
            href="/"
            className="inline-flex min-h-[42px] items-center rounded border border-[var(--axiom-border)] bg-[var(--axiom-surface)] px-4 text-xs font-medium text-[var(--axiom-ink)]"
          >
            Return Home
          </Link>
        </div>
      </div>
    </main>
  );
}
