"use client";

import { useState } from "react";
import dynamic from "next/dynamic";
import * as Tabs from "@radix-ui/react-tabs";
import {
  AlertTriangle,
  CheckCircle2,
  Clock,
  Info,
  ShieldAlert,
  ShieldCheck,
  SlidersHorizontal,
  XCircle,
} from "lucide-react";
import {
  SCENARIOS,
  TREASURY_OBJECTIVE,
  type ExecutionStatus,
  type ScenarioId,
  type StrategyId,
} from "@/lib/axiom-simulation";

const LiquidityTrajectoryChart = dynamic(
  () =>
    import("@/components/charts/LiquidityTrajectoryChart").then(
      (mod) => mod.LiquidityTrajectoryChart
    ),
  {
    ssr: false,
    loading: () => (
      <div className="flex h-[220px] w-full items-center justify-center rounded border border-[var(--axiom-border)] bg-[var(--axiom-bg-alt)] font-mono-tabular text-xs text-[var(--axiom-ink-secondary)]">
        Initializing trajectory canvas...
      </div>
    ),
  }
);

const SCENARIO_ORDER: ScenarioId[] = [
  "normal",
  "reduced-liquidity",
  "delayed-delivery",
  "revoked-provider",
];

const STRATEGY_ORDER: StrategyId[] = ["local", "cross-chain", "mixed"];

function StatusBadge({ status }: { status: ExecutionStatus }) {
  if (status === "SELECTED") {
    return (
      <span className="inline-flex items-center gap-1.5 rounded border border-[var(--axiom-accent-border)] bg-[var(--axiom-accent-dim)] px-2.5 py-1 font-mono-tabular text-[11px] font-semibold text-[var(--axiom-accent)]">
        <CheckCircle2 className="h-3.5 w-3.5" />
        SELECTED
      </span>
    );
  }
  if (status === "STANDBY") {
    return (
      <span className="inline-flex items-center gap-1.5 rounded border border-[#7CC4FA]/35 bg-[#7CC4FA]/10 px-2.5 py-1 font-mono-tabular text-[11px] font-semibold text-[#7CC4FA]">
        <Clock className="h-3.5 w-3.5" />
        STANDBY
      </span>
    );
  }
  if (status === "REJECTED") {
    return (
      <span className="inline-flex items-center gap-1.5 rounded border border-[var(--axiom-warn)]/40 bg-[var(--axiom-warn-dim)] px-2.5 py-1 font-mono-tabular text-[11px] font-semibold text-[var(--axiom-warn)]">
        <XCircle className="h-3.5 w-3.5" />
        REJECTED
      </span>
    );
  }
  return (
    <span className="inline-flex items-center gap-1.5 rounded border border-[var(--axiom-danger)]/45 bg-[var(--axiom-danger-dim)] px-2.5 py-1 font-mono-tabular text-[11px] font-semibold text-[var(--axiom-danger)]">
      <ShieldAlert className="h-3.5 w-3.5" />
      SAFELY HALTED
    </span>
  );
}

export function SimulationWorkspace({
  compactHeading = false,
}: {
  compactHeading?: boolean;
}) {
  const [scenarioId, setScenarioId] = useState<ScenarioId>("normal");
  const [selectedStrategy, setSelectedStrategy] = useState<StrategyId>("local");

  const scenario = SCENARIOS[scenarioId];

  function handleScenarioChange(nextId: ScenarioId) {
    setScenarioId(nextId);
    setSelectedStrategy(SCENARIOS[nextId].recommendedStrategy);
  }

  return (
    <section
      id="intelligence-action"
      {...(compactHeading
        ? { "aria-label": "AXIOM Treasury Simulation Workspace" }
        : { "aria-labelledby": "simulation-heading" })}
      className="border-b border-[var(--axiom-border)] bg-[var(--axiom-bg)] py-20 lg:py-28"
    >
      <div className="axiom-container">
        {!compactHeading && (
          <div className="grid grid-cols-1 gap-6 lg:grid-cols-12 lg:items-end">
            <div className="lg:col-span-7">
              <h2
                id="simulation-heading"
                className="font-display text-[clamp(2rem,3.4vw,3rem)] font-bold leading-[1.1] tracking-[-0.025em] text-[var(--axiom-ink)]"
              >
                Intelligence in action.
              </h2>
              <p className="mt-3 max-w-[62ch] text-base text-[var(--axiom-ink-secondary)]">
                Test how AXIOM responds to liquidity contraction, cross-chain
                relay delays, and ENSv2 evidence revocation under a hard
                10-minute treasury settlement deadline.
              </p>
            </div>
            <div className="flex items-center lg:col-span-5 lg:justify-end">
              <div className="inline-flex items-center gap-2 rounded border border-[var(--axiom-border-strong)] bg-[var(--axiom-surface)] px-3.5 py-2 font-mono-tabular text-xs text-[var(--axiom-ink)]">
                <Info className="h-4 w-4 text-[var(--axiom-accent)]" />
                <span>SIMULATION // DETERMINISTIC SAMPLE DATA</span>
              </div>
            </div>
          </div>
        )}

        {/* Workspace Shell */}
        <div className="mt-10 overflow-hidden rounded-lg border border-[var(--axiom-border-strong)] bg-[var(--axiom-bg-alt)]">
          {/* Top Objective Telemetry Bar */}
          <div className="grid grid-cols-2 divide-x divide-y divide-[var(--axiom-border)] border-b border-[var(--axiom-border)] bg-[var(--axiom-surface)] sm:grid-cols-4 sm:divide-y-0">
            <div className="p-4">
              <div className="font-mono-tabular text-[11px] text-[var(--axiom-ink-secondary)]">
                REQUIRED HEDERA BALANCE
              </div>
              <div className="mt-1 font-mono-tabular text-lg font-bold text-[var(--axiom-ink)]">
                {TREASURY_OBJECTIVE.requiredBalanceUsdc.toFixed(2)} USDC
              </div>
            </div>
            <div className="p-4">
              <div className="font-mono-tabular text-[11px] text-[var(--axiom-ink-secondary)]">
                EXISTING HEDERA BALANCE
              </div>
              <div className="mt-1 font-mono-tabular text-lg font-bold text-[var(--axiom-ink)]">
                {TREASURY_OBJECTIVE.existingBalanceUsdc.toFixed(2)} USDC
              </div>
            </div>
            <div className="p-4">
              <div className="font-mono-tabular text-[11px] text-[var(--axiom-ink-secondary)]">
                FUNDING SHORTFALL
              </div>
              <div className="mt-1 font-mono-tabular text-lg font-bold text-[var(--axiom-accent)]">
                {TREASURY_OBJECTIVE.shortfallUsdc.toFixed(2)} USDC
              </div>
            </div>
            <div className="p-4">
              <div className="font-mono-tabular text-[11px] text-[var(--axiom-ink-secondary)]">
                SETTLEMENT DEADLINE
              </div>
              <div className="mt-1 font-mono-tabular text-lg font-bold text-[var(--axiom-ink)]">
                {TREASURY_OBJECTIVE.deadlineLabel}
              </div>
            </div>
          </div>

          {/* Scenario Controls Row */}
          <div className="border-b border-[var(--axiom-border)] bg-[#101314] p-4 sm:p-5">
            <div className="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
              <div className="flex items-center gap-2 font-mono-tabular text-xs font-medium text-[var(--axiom-ink)]">
                <SlidersHorizontal className="h-4 w-4 text-[var(--axiom-accent)]" />
                <span>SCENARIO CONTROLS</span>
              </div>

              <div
                className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:flex lg:flex-wrap"
                role="group"
                aria-label="Market and evidence scenarios"
              >
                {SCENARIO_ORDER.map((id) => {
                  const sc = SCENARIOS[id];
                  const active = sc.id === scenarioId;
                  return (
                    <button
                      key={sc.id}
                      type="button"
                      onClick={() => handleScenarioChange(sc.id)}
                      aria-pressed={active}
                      className={`inline-flex min-h-[40px] items-center justify-between gap-2.5 rounded border px-3.5 py-2 text-left text-xs font-medium transition-colors ${
                        active
                          ? "border-[var(--axiom-accent)] bg-[var(--axiom-accent-dim)] text-[var(--axiom-ink)]"
                          : "border-[var(--axiom-border)] bg-[var(--axiom-surface)] text-[var(--axiom-ink-secondary)] hover:border-[var(--axiom-border-strong)] hover:text-[var(--axiom-ink)]"
                      }`}
                    >
                      <span>{sc.label}</span>
                      <span
                        className={`font-mono-tabular text-[10px] ${
                          active
                            ? "text-[var(--axiom-accent)]"
                            : "text-[var(--axiom-ink-secondary)]"
                        }`}
                      >
                        {sc.tag}
                      </span>
                    </button>
                  );
                })}
              </div>
            </div>

            {/* Scenario Condition & Engine Rationale */}
            <div className="mt-4 grid grid-cols-1 gap-4 rounded border border-[var(--axiom-border)] bg-[var(--axiom-bg)] p-4 lg:grid-cols-12">
              <div className="lg:col-span-5">
                <div className="font-mono-tabular text-[11px] text-[var(--axiom-ink-secondary)]">
                  OBSERVED CONDITION
                </div>
                <p className="mt-1 text-sm leading-relaxed text-[var(--axiom-ink)]">
                  {scenario.conditionSummary}
                </p>
              </div>
              <div className="border-t border-[var(--axiom-border)] pt-3 lg:col-span-7 lg:border-l lg:border-t-0 lg:pl-5 lg:pt-0">
                <div className="font-mono-tabular text-[11px] text-[var(--axiom-accent)]">
                  WHY AXIOM&apos;S DECISION UPDATES
                </div>
                <p
                  className="mt-1 text-sm leading-relaxed text-[var(--axiom-ink)]"
                  aria-live="polite"
                >
                  {scenario.decisionExplanation}
                </p>
              </div>
            </div>
          </div>

          {/* Main Interactive Workspace Body */}
          <div className="grid grid-cols-1 divide-y divide-[var(--axiom-border)] lg:grid-cols-12 lg:divide-x lg:divide-y-0">
            {/* Left 8 Cols: Candidate Strategies Switcher + Metrics + Chart */}
            <div className="p-4 sm:p-6 lg:col-span-8">
              <Tabs.Root
                value={selectedStrategy}
                onValueChange={(v) => setSelectedStrategy(v as StrategyId)}
              >
                <div className="flex flex-col justify-between gap-3 sm:flex-row sm:items-center">
                  <h3 className="font-display text-base font-semibold text-[var(--axiom-ink)]">
                    Candidate Strategies (Click to inspect)
                  </h3>
                  <span className="font-mono-tabular text-xs text-[var(--axiom-ink-secondary)]">
                    Slippage guardrail: &lt;= {TREASURY_OBJECTIVE.maxSlippagePct.toFixed(2)}%
                  </span>
                </div>

                <Tabs.List
                  aria-label="Candidate funding strategies"
                  className="mt-4 grid grid-cols-1 gap-3 sm:grid-cols-3"
                >
                  {STRATEGY_ORDER.map((stId) => {
                    const st = scenario.strategies[stId];
                    const isViewing = selectedStrategy === stId;
                    return (
                      <Tabs.Trigger
                        key={stId}
                        value={stId}
                        className={`flex flex-col justify-between rounded border p-3.5 text-left transition-colors ${
                          isViewing
                            ? "border-[var(--axiom-accent)] bg-[var(--axiom-surface)]"
                            : "border-[var(--axiom-border)] bg-[var(--axiom-bg)] hover:border-[var(--axiom-border-strong)]"
                        }`}
                      >
                        <div className="flex items-start justify-between gap-2">
                          <span className="font-display text-sm font-semibold text-[var(--axiom-ink)]">
                            {st.shortLabel}
                          </span>
                        </div>
                        <div className="mt-3 flex items-center justify-between gap-2">
                          <span className="font-mono-tabular text-xs text-[var(--axiom-ink-secondary)]">
                            {st.executionCostUsdc.toFixed(2)} USDC
                          </span>
                          <StatusBadge status={st.status} />
                        </div>
                      </Tabs.Trigger>
                    );
                  })}
                </Tabs.List>

                {/* Active Strategy Panel */}
                {STRATEGY_ORDER.map((stId) => {
                  const st = scenario.strategies[stId];
                  return (
                    <Tabs.Content key={stId} value={stId} className="mt-5">
                      <div className="rounded border border-[var(--axiom-border)] bg-[#0D0F10] p-4 sm:p-5">
                        <div className="flex flex-col justify-between gap-3 border-b border-[var(--axiom-border)] pb-4 sm:flex-row sm:items-center">
                          <div>
                            <div className="font-mono-tabular text-[11px] text-[var(--axiom-ink-secondary)]">
                              ROUTE SPECIFICATION
                            </div>
                            <div className="mt-0.5 font-display text-lg font-semibold text-[var(--axiom-ink)]">
                              {st.name}
                            </div>
                            <p className="mt-0.5 font-mono-tabular text-xs text-[var(--axiom-ink-secondary)]">
                              {st.routeSummary}
                            </p>
                          </div>
                          <StatusBadge status={st.status} />
                        </div>

                        {/* Metrics Grid */}
                        <div className="mt-4 grid grid-cols-2 gap-4 sm:grid-cols-4">
                          <div>
                            <div className="font-mono-tabular text-[11px] text-[var(--axiom-ink-secondary)]">
                              EST. EXECUTION COST
                            </div>
                            <div className="mt-1 font-mono-tabular text-base font-bold text-[var(--axiom-ink)]">
                              {st.executionCostUsdc.toFixed(2)} USDC
                            </div>
                          </div>
                          <div>
                            <div className="font-mono-tabular text-[11px] text-[var(--axiom-ink-secondary)]">
                              DELIVERY TIME
                            </div>
                            <div
                              className={`mt-1 font-mono-tabular text-base font-bold ${
                                st.constraints.deadlinePass
                                  ? "text-[var(--axiom-ink)]"
                                  : "text-[var(--axiom-warn)]"
                              }`}
                            >
                              {st.deliveryLabel}
                            </div>
                          </div>
                          <div>
                            <div className="font-mono-tabular text-[11px] text-[var(--axiom-ink-secondary)]">
                              SIMULATED SLIPPAGE
                            </div>
                            <div
                              className={`mt-1 font-mono-tabular text-base font-bold ${
                                st.constraints.slippagePass
                                  ? "text-[var(--axiom-ink)]"
                                  : "text-[var(--axiom-warn)]"
                              }`}
                            >
                              {st.slippagePct.toFixed(2)}%
                            </div>
                          </div>
                          <div>
                            <div className="font-mono-tabular text-[11px] text-[var(--axiom-ink-secondary)]">
                              SHORTFALL COVERED
                            </div>
                            <div className="mt-1 font-mono-tabular text-base font-bold text-[var(--axiom-accent)]">
                              {st.shortfallCoveredUsdc.toFixed(2)} USDC
                            </div>
                          </div>
                        </div>

                        {/* Cost Breakdown + Constraint Checks */}
                        <div className="mt-5 grid grid-cols-1 gap-4 border-t border-[var(--axiom-border)] pt-4 md:grid-cols-2">
                          <div>
                            <div className="font-mono-tabular text-[11px] text-[var(--axiom-ink-secondary)]">
                              ITEMIZED FEE & IMPACT MODEL
                            </div>
                            <dl className="mt-2 space-y-1.5 text-xs">
                              {st.costBreakdown.map((item) => (
                                <div
                                  key={item.label}
                                  className="flex items-center justify-between gap-2"
                                >
                                  <dt className="text-[var(--axiom-ink-secondary)]">
                                    {item.label}
                                  </dt>
                                  <dd className="font-mono-tabular text-[var(--axiom-ink)]">
                                    {item.amountUsdc.toFixed(2)} USDC
                                  </dd>
                                </div>
                              ))}
                              <div className="flex items-center justify-between border-t border-[var(--axiom-border)] pt-1.5 font-semibold">
                                <dt className="text-[var(--axiom-ink)]">
                                  Total modeled cost
                                </dt>
                                <dd className="font-mono-tabular text-[var(--axiom-accent)]">
                                  {st.executionCostUsdc.toFixed(2)} USDC
                                </dd>
                              </div>
                            </dl>
                          </div>

                          <div className="space-y-2.5">
                            <div className="font-mono-tabular text-[11px] text-[var(--axiom-ink-secondary)]">
                              CONSTRAINTS & ENSv2 AUTHORIZATION
                            </div>
                            <div className="grid grid-cols-2 gap-2 text-xs">
                              <div className="flex items-center justify-between rounded border border-[var(--axiom-border)] bg-[var(--axiom-surface)] px-2.5 py-1.5">
                                <span className="text-[var(--axiom-ink-secondary)]">
                                  Slippage &lt;= 1.5%
                                </span>
                                <span
                                  className={`font-mono-tabular font-semibold ${
                                    st.constraints.slippagePass
                                      ? "text-[var(--axiom-accent)]"
                                      : "text-[var(--axiom-warn)]"
                                  }`}
                                >
                                  {st.constraints.slippagePass ? "PASS" : "FAIL"}
                                </span>
                              </div>
                              <div className="flex items-center justify-between rounded border border-[var(--axiom-border)] bg-[var(--axiom-surface)] px-2.5 py-1.5">
                                <span className="text-[var(--axiom-ink-secondary)]">
                                  ETA &lt;= 10m
                                </span>
                                <span
                                  className={`font-mono-tabular font-semibold ${
                                    st.constraints.deadlinePass
                                      ? "text-[var(--axiom-accent)]"
                                      : "text-[var(--axiom-warn)]"
                                  }`}
                                >
                                  {st.constraints.deadlinePass ? "PASS" : "FAIL"}
                                </span>
                              </div>
                              <div className="flex items-center justify-between rounded border border-[var(--axiom-border)] bg-[var(--axiom-surface)] px-2.5 py-1.5">
                                <span className="text-[var(--axiom-ink-secondary)]">
                                  ENSv2 Provider
                                </span>
                                <span
                                  className={`font-mono-tabular font-semibold ${
                                    st.ensProvider.status === "ACTIVE"
                                      ? "text-[var(--axiom-accent)]"
                                      : "text-[var(--axiom-danger)]"
                                  }`}
                                >
                                  {st.ensProvider.status}
                                </span>
                              </div>
                              <div className="flex items-center justify-between rounded border border-[var(--axiom-border)] bg-[var(--axiom-surface)] px-2.5 py-1.5">
                                <span className="text-[var(--axiom-ink-secondary)]">
                                  x402 EVSI
                                </span>
                                <span className="font-mono-tabular font-semibold text-[var(--axiom-ink)]">
                                  {st.x402QueryCostUsdc > 0
                                    ? `+${(st.evsiGainUsdc - st.x402QueryCostUsdc).toFixed(2)}`
                                    : "SKIPPED"}
                                </span>
                              </div>
                            </div>

                            <div className="rounded border border-[var(--axiom-border)] bg-[var(--axiom-surface)] px-3 py-2 text-xs">
                              <span className="font-mono-tabular text-[var(--axiom-ink-secondary)]">
                                Provider:{" "}
                              </span>
                              <span className="font-mono-tabular text-[var(--axiom-ink)]">
                                {st.ensProvider.name}
                              </span>
                              <p className="mt-1 text-[var(--axiom-ink-secondary)]">
                                {st.infoRequirement}
                              </p>
                            </div>
                          </div>
                        </div>

                        {/* Lightweight Charts Liquidity Trajectory */}
                        <div className="mt-5 border-t border-[var(--axiom-border)] pt-4">
                          <div className="mb-2.5 flex items-center justify-between gap-2">
                            <span className="font-mono-tabular text-[11px] text-[var(--axiom-ink-secondary)]">
                              SIMULATED HEDERA BALANCE PROJECTION (USDC)
                            </span>
                            <span className="font-mono-tabular text-[11px] text-[var(--axiom-ink)]">
                              {st.decisionReason}
                            </span>
                          </div>
                          <LiquidityTrajectoryChart
                            trajectoryUsdc={st.trajectoryUsdc}
                            status={st.status}
                            strategyName={st.shortLabel}
                          />
                        </div>
                      </div>
                    </Tabs.Content>
                  );
                })}
              </Tabs.Root>
            </div>

            {/* Right 4 Cols: 6-Stage Intelligence Lifecycle Trace */}
            <div className="bg-[#0F1213] p-4 sm:p-6 lg:col-span-4">
              <div className="flex items-center justify-between border-b border-[var(--axiom-border)] pb-3">
                <h3 className="font-display text-base font-semibold text-[var(--axiom-ink)]">
                  Intelligence Lifecycle Trace
                </h3>
                <ShieldCheck className="h-4 w-4 text-[var(--axiom-accent)]" />
              </div>

              <ol className="mt-4 space-y-3">
                {scenario.lifecycleTrace.map((trace, idx) => {
                  const isWarn = trace.state === "WARNING";
                  const isHalt = trace.state === "HALTED";
                  return (
                    <li
                      key={trace.step}
                      className="relative rounded border border-[var(--axiom-border)] bg-[var(--axiom-surface)] p-3"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-mono-tabular text-xs font-semibold text-[var(--axiom-ink)]">
                          0{idx + 1}. {trace.step}
                        </span>
                        <span
                          className={`inline-flex items-center gap-1 font-mono-tabular text-[10px] font-semibold ${
                            isHalt
                              ? "text-[var(--axiom-danger)]"
                              : isWarn
                                ? "text-[var(--axiom-warn)]"
                                : "text-[var(--axiom-accent)]"
                          }`}
                        >
                          {isHalt ? (
                            <ShieldAlert className="h-3 w-3" />
                          ) : isWarn ? (
                            <AlertTriangle className="h-3 w-3" />
                          ) : (
                            <CheckCircle2 className="h-3 w-3" />
                          )}
                          {trace.state}
                        </span>
                      </div>
                      <p className="mt-1.5 text-xs leading-relaxed text-[var(--axiom-ink-secondary)]">
                        {trace.summary}
                      </p>
                    </li>
                  );
                })}
              </ol>

              <p className="mt-4 border-t border-[var(--axiom-border)] pt-3 font-mono-tabular text-[11px] leading-relaxed text-[var(--axiom-ink-secondary)]">
                Simulation notice: values model deterministic fee, slippage,
                latency, and ENSv2 policy state. No live wallets or blockchain
                receipts are invoked from this landing page.
              </p>
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}
