"use client";

import { useEffect, useState, useSyncExternalStore } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import Link from "next/link";
import { ArrowLeft, Activity, CheckCircle2, Cpu, ShieldCheck } from "lucide-react";
import { SimulationWorkspace } from "@/components/sections/SimulationWorkspace";
import { WorkspaceReadyView } from "@/components/workspace/WorkspaceReadyView";
import {
  clearActiveWorkspace,
  getActiveWorkspaceSnapshot,
  subscribeWorkspaceStore,
} from "@/lib/workspace-storage";
import type { TreasuryWorkspace } from "@/types/onboarding";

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
  const router = useRouter();
  const searchParams = useSearchParams();
  const urlView = searchParams.get("view");
  const isExplicitDemo = searchParams.get("demo") === "1";

  const workspace = useSyncExternalStore<TreasuryWorkspace | null | undefined>(
    subscribeWorkspaceStore,
    getActiveWorkspaceSnapshot,
    () => undefined
  );

  const [selectedView, setSelectedView] = useState<
    "ready" | "treasury" | "activity" | null
  >(null);

  useEffect(() => {
    if (
      workspace === null &&
      !isExplicitDemo &&
      urlView !== "activity"
    ) {
      router.replace("/app/onboarding");
    }
  }, [isExplicitDemo, router, urlView, workspace]);

  if (
    workspace === undefined ||
    (workspace === null && !isExplicitDemo && urlView !== "activity")
  ) {
    return (
      <main className="flex-1 bg-transparent py-16">
        <div className="axiom-container font-mono-tabular text-xs text-[var(--axiom-ink-secondary)]">
          Checking AXIOM workspace state...
        </div>
      </main>
    );
  }

  const activeView: "ready" | "treasury" | "activity" =
    selectedView ??
    (urlView === "activity"
      ? "activity"
      : isExplicitDemo
        ? "treasury"
        : workspace
          ? "ready"
          : "treasury");

  return (
    <main id="top" className="flex-1 bg-transparent">
      <div className="axiom-glass-section-alt border-b border-[var(--axiom-border)] py-8">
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
                AXIOM Treasury Workspace
              </h1>
              <p className="mt-1 text-sm text-[var(--axiom-ink-secondary)]">
                {workspace
                  ? `Workspace "${workspace.name}" configured. Simulation views below run deterministically without live transactions.`
                  : "Interactive deterministic simulation mode. Zero private keys, wallet approvals, or live transactions are initiated here."}
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              {workspace && (
                <button
                  type="button"
                  onClick={() => setSelectedView("ready")}
                  aria-pressed={activeView === "ready"}
                  className={`inline-flex min-h-[42px] items-center gap-2 rounded-[3px] border px-4 font-manrope text-xs font-medium transition-colors ${
                    activeView === "ready"
                      ? "border-[#AFDDFF] bg-[#AFDDFF] text-black"
                      : "border-white/15 bg-black/50 text-white hover:border-[#AFDDFF]/60"
                  }`}
                >
                  <CheckCircle2 className="h-4 w-4" />
                  Workspace Ready
                </button>
              )}
              <button
                type="button"
                onClick={() => setSelectedView("treasury")}
                aria-pressed={activeView === "treasury"}
                className={`inline-flex min-h-[42px] items-center gap-2 rounded-[3px] border px-4 font-manrope text-xs font-medium transition-colors ${
                  activeView === "treasury"
                    ? "border-[#AFDDFF] bg-[#AFDDFF] text-black"
                    : "border-white/15 bg-black/50 text-white hover:border-[#AFDDFF]/60"
                }`}
              >
                <Cpu className="h-4 w-4" />
                Treasury Simulator
              </button>
              <button
                type="button"
                onClick={() => setSelectedView("activity")}
                aria-pressed={activeView === "activity"}
                className={`inline-flex min-h-[42px] items-center gap-2 rounded-[3px] border px-4 font-manrope text-xs font-medium transition-colors ${
                  activeView === "activity"
                    ? "border-[#AFDDFF] bg-[#AFDDFF] text-black"
                    : "border-white/15 bg-black/50 text-white hover:border-[#AFDDFF]/60"
                }`}
              >
                <Activity className="h-4 w-4" />
                Simulated Activity
              </button>
            </div>
          </div>
        </div>
      </div>

      {activeView === "ready" && workspace ? (
        <div className="axiom-glass-section">
          <WorkspaceReadyView
            workspace={workspace}
            onOpenDemoSimulator={() => setSelectedView("treasury")}
            onResetWorkspace={() => {
              clearActiveWorkspace();
              router.push("/app/onboarding");
            }}
          />
        </div>
      ) : activeView === "treasury" ? (
        <SimulationWorkspace compactHeading />
      ) : (
        <section className="axiom-glass-section py-12 lg:py-16">
          <div className="axiom-container">
            <div className="rounded-lg border border-[var(--axiom-border)] bg-[#121515]/80 p-5 sm:p-6">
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
