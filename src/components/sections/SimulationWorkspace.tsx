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
import { ScrollHorizonLine, ScrollReveal } from "@/components/motion/ScrollReveal";
import { AnimatedMetric, SpecTooltip } from "@/components/ui/VisualPrimitives";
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
  const activeStrat = scenario.strategies[selectedStrategy];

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
      className="axiom-glass-section relative border-b border-[var(--axiom-border)] py-20 lg:py-24"
    >
      <ScrollHorizonLine className="absolute top-0 left-0 right-0" />
      <div className="axiom-container">
        {!compactHeading && (
          <ScrollReveal variant="up" amount={0.18}>
            <div className="flex flex-col justify-between gap-4 lg:flex-row lg:items-end">
              <div>
                <h2
                  id="simulation-heading"
                  className="font-display text-[clamp(1.9rem,3.2vw,2.85rem)] font-bold leading-[1.08] tracking-[-0.025em] text-[var(--axiom-ink)]"
                >
                  Interactive Treasury Sandbox
                </h2>
                <p className="mt-2 max-w-[54ch] text-sm text-[var(--axiom-ink-secondary)]">
                  Inject stress scenarios to watch EVSI gating, route splitting,
                  and trajectory settlement adapt live.
                </p>
              </div>

              <div className="inline-flex items-center gap-2 self-start rounded border border-[var(--axiom-border-strong)] bg-[var(--axiom-surface)] px-3.5 py-2 font-mono-tabular text-xs text-[var(--axiom-ink)] lg:self-auto">
                <Info className="h-4 w-4 text-[var(--axiom-accent)]" />
                <span>SIMULATION // DETERMINISTIC DATA</span>
              </div>
            </div>
          </ScrollReveal>
        )}

        {/* Workspace Shell */}
        <ScrollReveal variant="scale" delay={0.08} amount={0.06}>
          <div className="mt-8 overflow-hidden rounded-lg border border-[var(--axiom-border-strong)] bg-[#121515]/85">
            {/* Top Objective Telemetry Bar */}
            <div className="grid grid-cols-2 divide-x divide-y divide-[var(--axiom-border)] border-b border-[var(--axiom-border)] bg-[var(--axiom-surface)] sm:grid-cols-4 sm:divide-y-0">
              <div className="p-4">
                <div className="font-mono-tabular text-[11px] text-[var(--axiom-ink-secondary)]">
                  REQUIRED HEDERA BALANCE
                </div>
                <div className="mt-1 text-lg font-bold text-[var(--axiom-ink)]">
                  <AnimatedMetric
                    value={TREASURY_OBJECTIVE.requiredBalanceUsdc}
                    suffix=" USDC"
                  />
                </div>
              </div>
              <div className="p-4">
                <div className="font-mono-tabular text-[11px] text-[var(--axiom-ink-secondary)]">
                  EXISTING BALANCE
                </div>
                <div className="mt-1 text-lg font-bold text-[var(--axiom-ink)]">
                  <AnimatedMetric
                    value={TREASURY_OBJECTIVE.existingBalanceUsdc}
                    suffix=" USDC"
                  />
                </div>
              </div>
              <div className="p-4">
                <div className="font-mono-tabular text-[11px] text-[var(--axiom-ink-secondary)]">
                  FUNDING SHORTFALL
                </div>
                <div className="mt-1 text-lg font-bold text-[var(--axiom-accent)]">
                  <AnimatedMetric
                    value={TREASURY_OBJECTIVE.shortfallUsdc}
                    suffix=" USDC"
                  />
                </div>
              </div>
              <div className="p-4">
                <div className="font-mono-tabular text-[11px] text-[var(--axiom-ink-secondary)]">
                  DEADLINE WINDOW
                </div>
                <div className="mt-1 font-mono-tabular text-lg font-bold text-[var(--axiom-ink)]">
                  {TREASURY_OBJECTIVE.deadlineLabel}
                </div>
              </div>
            </div>

            {/* Scenario Controls + Compact Visual Decision Telemetry */}
            <div className="border-b border-[var(--axiom-border)] bg-[#101314] p-4 sm:p-5">
              <div className="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
                <div className="flex items-center gap-2 font-mono-tabular text-xs font-medium text-[var(--axiom-ink)]">
                  <SlidersHorizontal className="h-4 w-4 text-[var(--axiom-accent)]" />
                  <span>STRESS SCENARIO</span>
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
                        className={`inline-flex min-h-[38px] items-center justify-between gap-2.5 rounded border px-3.5 py-1.5 text-left text-xs font-medium transition-colors ${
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

              {/* Compact Visual Decision Telemetry Strip */}
              <div className="mt-4 grid grid-cols-1 gap-3 rounded border border-[var(--axiom-border)] bg-[#0D0F10] p-3.5 lg:grid-cols-12 lg:items-center">
                <div className="flex items-start gap-2.5 lg:col-span-7">
                  <span className="mt-0.5 shrink-0 rounded border border-[var(--axiom-accent-border)] bg-[var(--axiom-accent-dim)] px-2 py-0.5 font-mono-tabular text-[10px] font-semibold text-[var(--axiom-accent)]">
                    {scenario.tag}
                  </span>
                  <div className="min-w-0">
                    <div
                      className="text-xs font-medium text-[var(--axiom-ink)]"
                      aria-live="polite"
                    >
                      {activeStrat.decisionReason}
                    </div>
                    <p className="mt-0.5 truncate text-[11px] text-[var(--axiom-ink-secondary)]">
                      {scenario.conditionSummary}
                    </p>
                  </div>
                  <SpecTooltip
                    label="Full scenario rationale"
                    content={
                      <div className="space-y-1.5">
                        <div className="font-mono-tabular text-[10px] text-[var(--axiom-accent)]">
                          FULL ENGINE RATIONALE
                        </div>
                        <p>{scenario.decisionExplanation}</p>
                      </div>
                    }
                  />
                </div>

                {/* Live Capital Split Visual Gauge */}
                <div className="border-t border-[var(--axiom-border)] pt-3 lg:col-span-5 lg:border-l lg:border-t-0 lg:pl-4 lg:pt-0">
                  <div className="flex items-center justify-between font-mono-tabular text-[10px] text-[var(--axiom-ink-secondary)]">
                    <span>
                      LOCAL:{" "}
                      <strong className="text-[var(--axiom-accent)]">
                        {activeStrat.localAllocationUsdc.toFixed(0)} USDC
                      </strong>
                    </span>
                    <span>
                      CROSS-CHAIN:{" "}
                      <strong className="text-[#7CC4FA]">
                        {activeStrat.crossChainAllocationUsdc.toFixed(0)} USDC
                      </strong>
                    </span>
                  </div>
                  <div className="mt-1.5 flex h-2 w-full overflow-hidden rounded-full bg-[var(--axiom-surface)]">
                    <div
                      className="h-full w-full origin-left bg-[var(--axiom-accent)] transition-transform duration-300"
                      style={{
                        transform: `scaleX(${activeStrat.localAllocationUsdc / 80})`,
                      }}
                    />
                  </div>
                  <div className="mt-1 flex h-1.5 w-full overflow-hidden rounded-full bg-[var(--axiom-surface)]">
                    <div
                      className="h-full w-full origin-left bg-[#7CC4FA] transition-transform duration-300"
                      style={{
                        transform: `scaleX(${activeStrat.crossChainAllocationUsdc / 80})`,
                      }}
                    />
                  </div>
                </div>
              </div>
            </div>

            {/* Main Interactive Workspace Body */}
            <div className="grid grid-cols-1 divide-y divide-[var(--axiom-border)] lg:grid-cols-12 lg:divide-x lg:divide-y-0">
              {/* Left 8 Cols: Candidate Strategies Switcher + Metrics + Trajectory Chart */}
              <div className="p-4 sm:p-6 lg:col-span-8">
                <Tabs.Root
                  value={selectedStrategy}
                  onValueChange={(v) => setSelectedStrategy(v as StrategyId)}
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <h3 className="font-display text-sm font-semibold uppercase tracking-wide text-[var(--axiom-ink)]">
                      Candidate Execution Paths
                    </h3>
                    <span className="font-mono-tabular text-xs text-[var(--axiom-ink-secondary)]">
                      Guardrail: &lt;= {TREASURY_OBJECTIVE.maxSlippagePct.toFixed(2)}% slippage
                    </span>
                  </div>

                  <Tabs.List
                    aria-label="Candidate funding strategies"
                    className="mt-3 grid grid-cols-1 gap-2.5 sm:grid-cols-3"
                  >
                    {STRATEGY_ORDER.map((stId) => {
                      const st = scenario.strategies[stId];
                      const isViewing = selectedStrategy === stId;
                      return (
                        <Tabs.Trigger
                          key={stId}
                          value={stId}
                          className={`flex flex-col justify-between rounded border p-3 text-left transition-colors ${
                            isViewing
                              ? "border-[var(--axiom-accent)] bg-[var(--axiom-surface)]"
                              : "border-[var(--axiom-border)] bg-[#0D0F10] hover:border-[var(--axiom-border-strong)]"
                          }`}
                        >
                          <div className="flex items-start justify-between gap-2">
                            <span className="font-display text-sm font-semibold text-[var(--axiom-ink)]">
                              {st.shortLabel}
                            </span>
                          </div>
                          <div className="mt-2.5 flex items-center justify-between gap-2">
                            <span className="font-mono-tabular text-xs text-[var(--axiom-ink-secondary)]">
                              {st.executionCostUsdc.toFixed(2)} USDC
                            </span>
                            <StatusBadge status={st.status} />
                          </div>
                        </Tabs.Trigger>
                      );
                    })}
                  </Tabs.List>

                  {STRATEGY_ORDER.map((stId) => {
                    const st = scenario.strategies[stId];
                    return (
                      <Tabs.Content key={stId} value={stId} className="mt-4">
                        <div className="rounded border border-[var(--axiom-border)] bg-[#0D0F10] p-4 sm:p-5">
                          {/* Highlight KPIs + Trajectory Chart First */}
                          <div className="grid grid-cols-2 gap-3 border-b border-[var(--axiom-border)] pb-4 sm:grid-cols-4">
                            <div>
                              <div className="font-mono-tabular text-[10px] text-[var(--axiom-ink-secondary)]">
                                TOTAL COST
                              </div>
                              <div className="mt-1 text-base font-bold text-[var(--axiom-ink)]">
                                <AnimatedMetric value={st.executionCostUsdc} suffix=" USDC" />
                              </div>
                            </div>
                            <div>
                              <div className="font-mono-tabular text-[10px] text-[var(--axiom-ink-secondary)]">
                                DELIVERY ETA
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
                              <div className="font-mono-tabular text-[10px] text-[var(--axiom-ink-secondary)]">
                                SLIPPAGE
                              </div>
                              <div
                                className={`mt-1 font-mono-tabular text-base font-bold ${
                                  st.constraints.slippagePass
                                    ? "text-[var(--axiom-ink)]"
                                    : "text-[var(--axiom-warn)]"
                                }`}
                              >
                                <AnimatedMetric value={st.slippagePct} suffix="%" />
                              </div>
                            </div>
                            <div>
                              <div className="font-mono-tabular text-[10px] text-[var(--axiom-ink-secondary)]">
                                SHORTFALL COVERED
                              </div>
                              <div className="mt-1 font-mono-tabular text-base font-bold text-[var(--axiom-accent)]">
                                <AnimatedMetric value={st.shortfallCoveredUsdc} suffix=" USDC" />
                              </div>
                            </div>
                          </div>

                          {/* TradingView Trajectory Chart */}
                          <div className="mt-4">
                            <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
                              <span className="font-mono-tabular text-[11px] text-[var(--axiom-ink-secondary)]">
                                LIQUIDITY TRAJECTORY PROJECTION (T-10m {"->"} T-0m)
                              </span>
                              <span className="font-mono-tabular text-[11px] text-[var(--axiom-ice)]">
                                {st.routeSummary}
                              </span>
                            </div>
                            <LiquidityTrajectoryChart
                              trajectoryUsdc={st.trajectoryUsdc}
                              status={st.status}
                              strategyName={st.shortLabel}
                            />
                          </div>

                          {/* Compact Fee Breakdown + Policy Gate LEDs */}
                          <div className="mt-4 grid grid-cols-1 gap-4 border-t border-[var(--axiom-border)] pt-4 md:grid-cols-2">
                            <div>
                              <div className="font-mono-tabular text-[10px] text-[var(--axiom-ink-secondary)]">
                                FEE &amp; IMPACT BREAKDOWN
                              </div>
                              <dl className="mt-2 space-y-1 text-xs">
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
                              </dl>
                            </div>

                            <div>
                              <div className="font-mono-tabular text-[10px] text-[var(--axiom-ink-secondary)]">
                                POLICY &amp; PROBE VERIFICATION
                              </div>
                              <div className="mt-2 grid grid-cols-2 gap-1.5 text-xs">
                                <div className="flex items-center justify-between rounded border border-[var(--axiom-border)] bg-[var(--axiom-surface)] px-2.5 py-1.5">
                                  <span className="text-[var(--axiom-ink-secondary)]">
                                    Slippage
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
                                    Deadline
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
                                    ENSv2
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
                                    EVSI Net
                                  </span>
                                  <span className="font-mono-tabular font-semibold text-[var(--axiom-ink)]">
                                    {st.x402QueryCostUsdc > 0
                                      ? `+${(st.evsiGainUsdc - st.x402QueryCostUsdc).toFixed(2)}`
                                      : "SKIP"}
                                  </span>
                                </div>
                              </div>
                            </div>
                          </div>
                        </div>
                      </Tabs.Content>
                    );
                  })}
                </Tabs.Root>
              </div>

              {/* Right 4 Cols: 6-Stage Execution Trace Stepper */}
              <div className="bg-[#0F1213] p-4 sm:p-6 lg:col-span-4">
                <div className="flex items-center justify-between border-b border-[var(--axiom-border)] pb-3">
                  <h3 className="font-display text-sm font-semibold uppercase tracking-wide text-[var(--axiom-ink)]">
                    Decision Pipeline Trace
                  </h3>
                  <ShieldCheck className="h-4 w-4 text-[var(--axiom-accent)]" />
                </div>

                <ol className="mt-4 space-y-2.5">
                  {scenario.lifecycleTrace.map((trace, idx) => {
                    const isWarn = trace.state === "WARNING";
                    const isHalt = trace.state === "HALTED";
                    return (
                      <li
                        key={trace.step}
                        className="rounded border border-[var(--axiom-border)] bg-[var(--axiom-surface)] p-3"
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
                        <p className="mt-1 text-xs leading-snug text-[var(--axiom-ink-secondary)]">
                          {trace.summary}
                        </p>
                      </li>
                    );
                  })}
                </ol>
              </div>
            </div>
          </div>
        </ScrollReveal>
      </div>
    </section>
  );
}
