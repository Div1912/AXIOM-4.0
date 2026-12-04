"use client";

import { useState } from "react";
import { useSearchParams } from "next/navigation";
import Link from "next/link";
import { ArrowLeft, Activity, Cpu, ShieldCheck } from "lucide-react";
import { SimulationWorkspace } from "@/components/sections/SimulationWorkspace";

const SIMULATED_ACTIVITY_LOG = [
  {
    id: "sim-event-04",
    scenario: "Revoked evidence provider",
    stage: "Verify -> Safely Stop",
    action: "Deterministic halt before signature; ENSv2 attestation REVOKED",
    netCost: "0.00 USDC spent",
    status: "SAFELY HALTED",
  },
  {
    id: "sim-event-03",
    scenario: "Delayed cross-chain delivery",
    stage: "Investigate -> Construct -> Execute",
    action:
      "Paid 0.12 USDC via x402 (EVSI +2.40 USDC); rejected 790s relay and executed Local Hedera path (42s)",
    netCost: "0.56 USDC modeled (0.44 + 0.12)",
    status: "SIMULATED PASS",
  },
  {
    id: "sim-event-02",
    scenario: "Reduced liquidity",
    stage: "Challenge -> Split Execute",
    action:
      "Detected 2.35% local slippage; pivoted to Mixed 30 USDC SaucerSwap + 50 USDC Unichain route",
    netCost: "0.96 USDC modeled",
    status: "SIMULATED PASS",
  },
  {
    id: "sim-event-01",
    scenario: "Normal market",
    stage: "Discover -> Verify -> Execute",
    action:
      "Skipped x402 probe (EVSI < fee); settled 80.00 USDC shortfall locally on SaucerSwap in 42s",
    netCost: "0.44 USDC modeled",
    status: "SIMULATED PASS",
  },
];

export function AppWorkspaceClient() {
  const searchParams = useSearchParams();
  const initialView =
    searchParams.get("view") === "activity" ? "activity" : "treasury";
  const [view, setView] = useState<"treasury" | "activity">(initialView);

  return (
    <main id="top" className="flex-1 bg-[var(--axiom-bg)]">
      <div className="border-b border-[var(--axiom-border)] bg-[var(--axiom-bg-alt)] py-8">
        <div className="axiom-container">
          <div className="flex flex-col justify-between gap-4 sm:flex-row sm:items-center">
            <div>
              <Link
                href="/"
                className="inline-flex items-center gap-1.5 font-mono-tabular text-xs text-[var(--axiom-ink-secondary)] hover:text-[var(--axiom-ink)]"
              >
                <ArrowLeft className="h-3.5 w-3.5" />
                Back to overview
              </Link>
              <h1 className="mt-2 font-display text-2xl font-bold tracking-tight text-[var(--axiom-ink)] sm:text-3xl">
                AXIOM 4.0 Treasury Workspace
              </h1>
              <p className="mt-1 text-sm text-[var(--axiom-ink-secondary)]">
                Interactive deterministic simulation mode. Zero private keys,
                wallet approvals, or live transactions are initiated here.
              </p>
            </div>

            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => setView("treasury")}
                aria-pressed={view === "treasury"}
                className={`inline-flex min-h-[42px] items-center gap-2 rounded border px-4 text-xs font-semibold transition-colors ${
                  view === "treasury"
                    ? "border-[var(--axiom-accent)] bg-[var(--axiom-accent)] text-[var(--axiom-accent-ink)]"
                    : "border-[var(--axiom-border)] bg-[var(--axiom-surface)] text-[var(--axiom-ink)] hover:border-[var(--axiom-border-strong)]"
                }`}
              >
                <Cpu className="h-4 w-4" />
                Treasury Simulator
              </button>
              <button
                type="button"
                onClick={() => setView("activity")}
                aria-pressed={view === "activity"}
                className={`inline-flex min-h-[42px] items-center gap-2 rounded border px-4 text-xs font-semibold transition-colors ${
                  view === "activity"
                    ? "border-[var(--axiom-accent)] bg-[var(--axiom-accent)] text-[var(--axiom-accent-ink)]"
                    : "border-[var(--axiom-border)] bg-[var(--axiom-surface)] text-[var(--axiom-ink)] hover:border-[var(--axiom-border-strong)]"
                }`}
              >
                <Activity className="h-4 w-4" />
                Simulated Activity
              </button>
            </div>
          </div>
        </div>
      </div>

      {view === "treasury" ? (
        <SimulationWorkspace compactHeading />
      ) : (
        <section className="py-12 lg:py-16">
          <div className="axiom-container">
            <div className="rounded-lg border border-[var(--axiom-border)] bg-[var(--axiom-bg-alt)] p-5 sm:p-6">
              <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[var(--axiom-border)] pb-4">
                <div>
                  <h2 className="font-display text-lg font-semibold text-[var(--axiom-ink)]">
                    Simulated Decision &amp; HCS Rationale Ledger
                  </h2>
                  <p className="mt-1 text-sm text-[var(--axiom-ink-secondary)]">
                    Sample counterfactual records showing how AXIOM logs
                    evidence, rejected paths, and safe halts.
                  </p>
                </div>
                <span className="inline-flex items-center gap-1.5 rounded border border-[var(--axiom-border)] bg-[var(--axiom-surface)] px-3 py-1 font-mono-tabular text-xs text-[var(--axiom-accent)]">
                  <ShieldCheck className="h-3.5 w-3.5" />
                  SIMULATED RECORDS ONLY
                </span>
              </div>

              <div className="mt-4 divide-y divide-[var(--axiom-border)]">
                {SIMULATED_ACTIVITY_LOG.map((entry) => (
                  <div
                    key={entry.id}
                    className="grid grid-cols-1 gap-3 py-4 md:grid-cols-12 md:items-center"
                  >
                    <div className="font-mono-tabular text-xs text-[var(--axiom-ink-secondary)] md:col-span-2">
                      {entry.id.toUpperCase()}
                    </div>
                    <div className="md:col-span-3">
                      <div className="font-display text-sm font-semibold text-[var(--axiom-ink)]">
                        {entry.scenario}
                      </div>
                      <div className="font-mono-tabular text-[11px] text-[var(--axiom-ink-secondary)]">
                        {entry.stage}
                      </div>
                    </div>
                    <div className="text-sm text-[var(--axiom-ink-secondary)] md:col-span-4">
                      {entry.action}
                    </div>
                    <div className="font-mono-tabular text-xs text-[var(--axiom-ink)] md:col-span-2">
                      {entry.netCost}
                    </div>
                    <div className="md:col-span-1 md:text-right">
                      <span
                        className={`font-mono-tabular text-[11px] font-semibold ${
                          entry.status === "SAFELY HALTED"
                            ? "text-[var(--axiom-danger)]"
                            : "text-[var(--axiom-accent)]"
                        }`}
                      >
                        {entry.status}
                      </span>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          </div>
        </section>
      )}
    </main>
  );
}
