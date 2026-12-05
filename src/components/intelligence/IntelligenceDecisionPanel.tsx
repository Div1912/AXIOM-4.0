"use client";

import { useCallback, useEffect, useState } from "react";
import { formatIntegerTokenUnits } from "@/lib/treasury-overview";
import {
  evaluateWorkspaceObjectiveIntelligence,
  fetchWorkspaceDecisions,
} from "@/lib/workspace-api";
import type { DecisionStatus, FinancialDecisionRecord } from "@/types/intelligence";

export type IntelligencePanelFocus =
  | "intelligence"
  | "strategies"
  | "twin"
  | "evidence"
  | "execution"
  | "activity";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function statusTone(status: DecisionStatus | "ready"): string {
  switch (status) {
    case "selected":
    case "evaluated":
      return "text-[var(--axiom-success)] border-[var(--axiom-success)]/35 bg-[var(--axiom-success)]/10";
    case "abstained":
    case "recovering":
      return "text-[var(--axiom-warn)] border-[var(--axiom-warn)]/35 bg-[var(--axiom-warn-dim)]";
    case "blocked":
      return "text-[#FCA5A5] border-red-400/35 bg-red-500/10";
    default:
      return "text-white/75 border-white/15 bg-black/45";
  }
}

function fmtUsdc(units: string | null | undefined): string {
  if (units === null || units === undefined) return "Unavailable";
  if (!/^-?\d+$/.test(units)) return units;
  const neg = units.startsWith("-");
  const abs = BigInt(neg ? units.slice(1) : units);
  return `${neg ? "-" : ""}${formatIntegerTokenUnits(abs, 6, 2)} USDC`;
}

function fmtEvsiAmount(units: string | null | undefined, unit: "usd_cents" | "usdc_base_units"): string {
  if (units === null || units === undefined) return "Unsupported";
  if (unit === "usd_cents") {
    const n = Number(units) / 100;
    return Number.isFinite(n) ? `${n >= 0 ? "" : "-"}$${Math.abs(n).toFixed(2)}` : units;
  }
  return fmtUsdc(units);
}

/**
 * Compact, high-density Phase 07 Core Intelligence Engine panel with expandable domain details.
 * Strictly preserves AXIOM's dark surface tokens, 1-line summary hierarchy, and zero decorative chrome.
 */
export function IntelligenceDecisionPanel({
  workspaceId,
  objectiveId,
  focus = "intelligence",
  compact = false,
}: {
  workspaceId: string;
  objectiveId?: string;
  focus?: IntelligencePanelFocus;
  compact?: boolean;
}) {
  const validObjectiveId = objectiveId && UUID_RE.test(objectiveId) ? objectiveId : undefined;
  const [decisions, setDecisions] = useState<FinancialDecisionRecord[]>([]);
  const [expanded, setExpanded] = useState(false);
  const [busy, setBusy] = useState(false);
  const [loading, setLoading] = useState(true);
  const [err, setErr] = useState<string | null>(null);

  const loadDecisions = useCallback(async () => {
    setLoading(true);
    const res = await fetchWorkspaceDecisions(workspaceId, {
      objectiveId: validObjectiveId,
      limit: focus === "activity" ? 8 : 3,
    });
    setLoading(false);
    if ("data" in res) {
      setDecisions(res.data.decisions);
      setErr(null);
    } else {
      setErr(res.error.message);
    }
  }, [workspaceId, validObjectiveId, focus]);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      const res = await fetchWorkspaceDecisions(workspaceId, {
        objectiveId: validObjectiveId,
        limit: focus === "activity" ? 8 : 3,
      });
      if (cancelled) return;
      setLoading(false);
      if ("data" in res) {
        setDecisions(res.data.decisions);
        setErr(null);
      } else {
        setErr(res.error.message);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [workspaceId, validObjectiveId, focus]);

  const runEvaluation = async (action: "evaluate" | "recover") => {
    if (!validObjectiveId) return;
    setBusy(true);
    setErr(null);
    const res = await evaluateWorkspaceObjectiveIntelligence(workspaceId, {
      action,
      objectiveId: validObjectiveId,
      persist: true,
      includeRecovery: action === "recover",
    });
    setBusy(false);
    if ("error" in res) {
      setErr(res.error.message);
      return;
    }
    setDecisions((prev) => [res.data.decision, ...prev.filter((d) => d.id !== res.data.decision.id)]);
    setExpanded(true);
  };

  const latest = decisions[0] ?? null;
  if (!latest && !validObjectiveId && !err && !loading) return null;

  const qualifiedCount = latest ? latest.capabilities.filter((c) => c.qualified).length : 0;
  const totalCapCount = latest ? latest.capabilities.length : 0;
  const paretoCount = latest ? latest.searchResult.paretoSet.length : 0;
  const candidateCount = latest ? latest.searchResult.candidates.length : 0;
  const findingsCount = latest ? latest.debateAndProof.findings.length : 0;
  const blockingFindingsCount = latest
    ? latest.debateAndProof.findings.filter((f) => f.severity === "blocking").length
    : 0;

  return (
    <section
      aria-label="Core Intelligence Engine"
      className="space-y-1.5 rounded-[6px] border border-white/12 bg-[#0B0E11]/78 px-4 py-2.5 text-xs backdrop-blur-md"
    >
      <div className="flex flex-wrap items-center justify-between gap-2 font-mono-tabular text-[11px]">
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
          <span className="text-[var(--axiom-ink-secondary)]">CORE INTELLIGENCE</span>
          <span
            className={`rounded-[3px] border px-1.5 py-0.5 text-[10px] uppercase ${statusTone(
              latest ? latest.status : "ready"
            )}`}
          >
            {loading ? "LOADING" : latest ? latest.status.toUpperCase() : "NO DECISION YET"}
          </span>

          {latest && (
            <>
              <span className="text-white/80">
                Mode:{" "}
                {latest.interpretation.interpretationMode === "llm_verified"
                  ? `LLM+Symbolic (${latest.interpretation.modelId ?? "verified"})`
                  : "Deterministic Symbolic"}
              </span>
              <span className="text-white/80">
                Capabilities: {qualifiedCount}/{totalCapCount}
              </span>
              <span className="text-[#AFDDFF]">
                Pareto: {paretoCount}/{candidateCount}
              </span>
              <span
                className={
                  latest.executionEligible
                    ? "text-[var(--axiom-success)]"
                    : "text-[var(--axiom-warn)]"
                }
              >
                {latest.executionEligible ? "PROOF VERIFIED · ELIGIBLE" : "EXECUTION WITHHELD"}
              </span>
              {findingsCount > 0 && (
                <span className={blockingFindingsCount > 0 ? "text-[#FCA5A5]" : "text-white/70"}>
                  Debate: {findingsCount} ({blockingFindingsCount} blocking)
                </span>
              )}
            </>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          {validObjectiveId && (
            <button
              type="button"
              disabled={busy}
              onClick={() => void runEvaluation("evaluate")}
              className="rounded-[4px] border border-white/15 bg-black/60 px-2 py-0.5 text-[11px] text-[#AFDDFF] transition-colors duration-150 hover:border-[#AFDDFF]/50 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[#AFDDFF] disabled:opacity-50"
            >
              {busy ? "Evaluating…" : latest ? "Re-evaluate" : "Evaluate Objective"}
            </button>
          )}
          {validObjectiveId && !compact && (
            <button
              type="button"
              disabled={busy}
              onClick={() => void runEvaluation("recover")}
              className="rounded-[4px] border border-white/15 bg-black/60 px-2 py-0.5 text-[11px] text-white/80 transition-colors duration-150 hover:text-white focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[#AFDDFF] disabled:opacity-50"
            >
              Check Recovery
            </button>
          )}
          {latest && (
            <button
              type="button"
              onClick={() => setExpanded((v) => !v)}
              className="rounded-[4px] border border-white/15 bg-black/60 px-2 py-0.5 text-[11px] text-white/70 transition-colors duration-150 hover:text-white focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[#AFDDFF]"
            >
              {expanded ? "Hide Details" : "Decision Details"}
            </button>
          )}
          {!validObjectiveId && !latest && !loading && (
            <button
              type="button"
              onClick={() => void loadDecisions()}
              className="rounded-[4px] border border-white/15 bg-black/60 px-2 py-0.5 text-[11px] text-white/70 hover:text-white focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[#AFDDFF]"
            >
              Refresh
            </button>
          )}
        </div>
      </div>

      {latest && (
        <p className="truncate font-manrope text-[11px] text-white/80">
          {latest.selectedTradeoffReason}
        </p>
      )}

      {expanded && latest && (
        <div className="space-y-2 border-t border-white/10 pt-2 font-mono-tabular text-[11px] text-white/80">
          <div className="flex flex-wrap gap-x-4 gap-y-1 text-white/70">
            <span>
              Decision: <code>{latest.id.slice(0, 8)}</code>
            </span>
            <span>
              World Rev: <code>{latest.worldRevisionHash.slice(0, 12)}…</code>
            </span>
            <span>Policy v{latest.policyVersion}</span>
            <span>
              Shortfall: {fmtUsdc(latest.interpretation.incrementalShortfall)} (Target{" "}
              {fmtUsdc(latest.interpretation.targetBalance)})
            </span>
            <span>Revisits: {latest.revisitCount}</span>
          </div>

          {(focus === "intelligence" || focus === "strategies") && (
            <div className="space-y-1">
              <div className="text-[10px] uppercase text-[var(--axiom-ink-secondary)]">
                Symbolic Strategy Search ({latest.searchResult.searchStats.expandedStates} states, pruned{" "}
                {latest.searchResult.searchStats.prunedCount}, bounded-optimal:{" "}
                {latest.searchResult.searchStats.optimalWithinSearchBound ? "yes" : "limit reached"})
              </div>
              {latest.searchResult.candidates.length > 0 ? (
                <div className="space-y-1">
                  {latest.searchResult.candidates.slice(0, 4).map((cand) => (
                    <div
                      key={cand.strategyId}
                      className="flex flex-wrap items-center justify-between gap-2 rounded-[4px] border border-white/10 bg-black/40 px-2.5 py-1"
                    >
                      <span>
                        {cand.strategyId === latest.selectedStrategyId ? "★ " : ""}
                        {cand.label} [{cand.fundingMode}] {cand.paretoOptimal ? "· PARETO" : ""}
                      </span>
                      <span className="text-white/70">
                        Out: {fmtUsdc(cand.estimatedSettlement)} · Cost: {fmtUsdc(cand.estimatedCostUsdc)} ·{" "}
                        {cand.conservativeDurationSeconds}s
                      </span>
                    </div>
                  ))}
                </div>
              ) : (
                <div className="text-[var(--axiom-warn)]">
                  Infeasible: {latest.searchResult.infeasibilityReasons.slice(0, 2).join(" · ") || "No qualified routes."}
                  {latest.searchResult.minimumFeasibilityChanges.length > 0 &&
                    ` | Minimum change: ${latest.searchResult.minimumFeasibilityChanges[0]}`}
                </div>
              )}
            </div>
          )}

          {(focus === "twin" || focus === "intelligence") && latest.simulations.length > 0 && (
            <div className="space-y-1">
              <div className="text-[10px] uppercase text-[var(--axiom-ink-secondary)]">
                Adversarial Digital Twin Stress & Reverse Boundaries
              </div>
              {latest.simulations.slice(0, 3).map((sim) => {
                const failedScenarios = sim.scenarios.filter((s) => !s.feasibleUnderScenario);
                const topBoundary = sim.reverseStressBoundaries[0];
                return (
                  <div
                    key={sim.strategyId}
                    className="rounded-[4px] border border-white/10 bg-black/40 px-2.5 py-1 text-white/75"
                  >
                    <span>
                      <code>{sim.strategyId.slice(0, 18)}</code> ·{" "}
                      {sim.robustFeasible ? "ROBUST (7/7 scenarios)" : `${failedScenarios.length}/7 stress breaks`} ·
                      Worst Shortfall: {fmtUsdc(sim.worstCaseShortfallUsdc)} · Mode: {sim.empiricalMode}
                    </span>
                    {topBoundary && (
                      <div className="text-[10px] text-white/60">
                        Reverse stress [{topBoundary.dimension}]: {topBoundary.smallestAdversePerturbation} (threshold{" "}
                        {topBoundary.thresholdValue})
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}

          {(focus === "evidence" || focus === "intelligence") && latest.evidencePortfolio && (
            <div className="space-y-1">
              <div className="text-[10px] uppercase text-[var(--axiom-ink-secondary)]">
                EVSI Information Portfolio ({latest.evidencePortfolio.gaps.length} gap(s) · Stop:{" "}
                {latest.evidencePortfolio.stoppedReason})
              </div>
              {latest.evidencePortfolio.evaluations.slice(0, 3).map((ev) => (
                <div
                  key={`${ev.gapId}-${ev.providerId ?? "free"}`}
                  className="rounded-[4px] border border-white/10 bg-black/40 px-2.5 py-1 text-white/75"
                >
                  {ev.gapId} ({ev.providerEns ?? "on-chain"}) · {ev.estimationMethod} · Gross:{" "}
                  {fmtEvsiAmount(ev.grossEvsi, ev.unit)} · Cost: {fmtEvsiAmount(ev.acquisitionCost, ev.unit)} · Net:{" "}
                  {fmtEvsiAmount(ev.netInformationValue, ev.unit)} → <strong>{ev.decision}</strong>
                </div>
              ))}
            </div>
          )}

          {(focus === "execution" || focus === "intelligence") && (
            <div className="space-y-1">
              <div className="text-[10px] uppercase text-[var(--axiom-ink-secondary)]">
                Challenger Debate, Independent Proof & Recovery
              </div>
              {latest.debateAndProof.primaryVerification && (
                <div className="rounded-[4px] border border-white/10 bg-black/40 px-2.5 py-1">
                  Proof ({latest.debateAndProof.primaryVerification.verifiedConstraints.length} passed,{" "}
                  {latest.debateAndProof.primaryVerification.failedConstraints.length} failed) · Recalculated Cost:{" "}
                  {fmtUsdc(latest.debateAndProof.primaryVerification.recalculatedTotals.estimatedCostUsdc)} ·
                  Authority: User wallet approval required (orchestration never auto-executes).
                </div>
              )}
              {latest.debateAndProof.findings.slice(0, 2).map((f) => (
                <div key={f.findingId} className="text-white/70">
                  [{f.severity.toUpperCase()} · {f.category}] {f.description}
                </div>
              ))}
              {latest.recoveryPlan && (
                <div className="rounded-[4px] border border-[var(--axiom-warn)]/30 bg-[var(--axiom-warn-dim)] px-2.5 py-1 text-white/85">
                  Recovery [{latest.recoveryPlan.recoveryMode}] · Confirmed:{" "}
                  {fmtUsdc(latest.recoveryPlan.reconstruction.verifiedSettlementBalance)} · Remaining Shortfall:{" "}
                  {fmtUsdc(latest.recoveryPlan.reconstruction.remainingObjectiveShortfall)} · Sunk Cost:{" "}
                  {fmtUsdc(latest.recoveryPlan.reconstruction.sunkCostUsdc)}
                </div>
              )}
            </div>
          )}

          {(focus === "activity" || focus === "intelligence") && latest.regretEvaluation && (
            <div className="space-y-1">
              <div className="text-[10px] uppercase text-[var(--axiom-ink-secondary)]">
                Decision Regret & Counterfactual Audit ({latest.regretEvaluation.dataStatus})
              </div>
              <div className="text-white/75">
                Minimax Regret: {fmtUsdc(latest.regretEvaluation.chosenMinimaxRegretUsdc)} · Realized:{" "}
                {latest.regretEvaluation.realizedStatus.toUpperCase()} · Audit Record:{" "}
                <code>{latest.auditRecordId ? `${latest.auditRecordId.slice(0, 10)}…` : "pending"}</code>
              </div>
              {focus === "activity" && decisions.length > 1 && (
                <div className="text-white/60">
                  Recent Workspace Decisions ({decisions.length}):{" "}
                  {decisions.map((d) => `${d.id.slice(0, 6)}[${d.status}]`).join(" · ")}
                </div>
              )}
            </div>
          )}
        </div>
      )}

      {err && <p className="font-mono-tabular text-[11px] text-[var(--axiom-warn)]">{err}</p>}
    </section>
  );
}
