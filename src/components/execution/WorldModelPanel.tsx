"use client";

import { useCallback, useEffect, useState } from "react";
import { formatIntegerTokenUnits } from "@/lib/treasury-overview";
import { fetchWorkspaceWorldModel, triggerWorkspaceWorldAction } from "@/lib/workspace-api";
import type { UnifiedFinancialWorldSnapshot } from "@/types/world-model";

type WorldModelFocus = "overview" | "intelligence" | "strategies" | "twin" | "treasury" | "evidence" | "activity";

const tone = (status: string) =>
  status === "fresh" || status === "available" || status === "empirical" || status === "active"
    ? "text-[var(--axiom-success)]"
    : status === "stale" || status === "conservative_scenario_fallback" || status === "insufficient_data"
      ? "text-[var(--axiom-warn)]"
      : "text-white/75";

/** Compact telemetry & expandable technical details for the Unified Financial World Model (Phase 06). */
export function WorldModelPanel({
  workspaceId,
  objectiveId,
  focus = "intelligence",
  compact = false,
}: {
  workspaceId: string;
  objectiveId?: string;
  focus?: WorldModelFocus;
  compact?: boolean;
}) {
  const [snap, setSnap] = useState<UnifiedFinancialWorldSnapshot | null>(null);
  const [expanded, setExpanded] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  const load = useCallback(async () => {
    const res = await fetchWorkspaceWorldModel(workspaceId, { objectiveId, includeLiquidity: focus !== "evidence", cache: true });
    if ("data" in res) {
      setSnap(res.data);
      setErr(null);
    } else {
      setErr(res.error.message);
    }
  }, [workspaceId, objectiveId, focus]);

  useEffect(() => {
    let closed = false;
    void (async () => {
      const res = await fetchWorkspaceWorldModel(workspaceId, { objectiveId, includeLiquidity: focus !== "evidence", cache: true });
      if (closed) return;
      if ("data" in res) {
        setSnap(res.data);
        setErr(null);
      } else {
        setErr(res.error.message);
      }
    })();
    return () => {
      closed = true;
    };
  }, [workspaceId, objectiveId, focus]);

  const handleAction = async (action: "snapshot" | "calibrate") => {
    setBusy(true);
    setErr(null);
    const res = await triggerWorkspaceWorldAction(workspaceId, { action, objectiveId });
    setBusy(false);
    if ("error" in res) {
      setErr(res.error.message);
      return;
    }
    await load();
  };

  if (!snap && !err) return null;

  const avail = snap?.state.settlementTotals.availableCapital;
  const shortfall = snap?.temporal.currentShortfall;
  const peakShortfall = snap?.temporal.peakProjectedShortfall;
  const cands = snap?.liquidity?.candidates ?? [];
  const assessments = snap?.risk?.routeAssessments ?? [];
  const fallbackRisk = snap?.risk?.insufficientHistoryFallbackActive ?? true;
  const validEv = snap?.evidence.validEvidenceIds.length ?? 0;
  const activeCals = snap?.adaptive.activeCalibrations ?? [];

  return (
    <section
      aria-label="Financial World Model"
      className="space-y-1.5 rounded-[6px] border border-white/12 bg-[#0B0E11]/78 px-4 py-2.5 text-xs backdrop-blur-md"
    >
      <div className="flex flex-wrap items-center justify-between gap-2 font-mono-tabular text-[11px]">
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
          <span className="text-[var(--axiom-ink-secondary)]">WORLD MODEL</span>
          {snap && (
            <>
              <span className={tone(snap.freshness.overall)}>
                Freshness: {snap.freshness.overall.toUpperCase()}
              </span>
              <span className="text-white/80">
                Available:{" "}
                {avail === null || avail === undefined
                  ? "Unknown (no snapshot)"
                  : `${formatIntegerTokenUnits(BigInt(avail), 6, 2)} USDC`}
              </span>
              <span className={shortfall && BigInt(shortfall) > BigInt(0) ? "text-[var(--axiom-warn)]" : "text-[#AFDDFF]"}>
                Shortfall:{" "}
                {shortfall === null || shortfall === undefined
                  ? "Unknown"
                  : `${formatIntegerTokenUnits(BigInt(shortfall), 6, 2)} USDC`}
              </span>
              <span className={tone(fallbackRisk ? "conservative_scenario_fallback" : "empirical")}>
                Risk Model: {fallbackRisk ? "Conservative Fallback (insufficient samples)" : "Empirical"}
              </span>
              <span className="text-white/70">
                Valid Evidence: {validEv}
                {snap.evidence.conflictingClaimsDetected ? " · CONFLICT DETECTED" : ""}
              </span>
              {activeCals.length > 0 && (
                <span className="text-[#AFDDFF]">
                  Calibrations: {activeCals.length} (Q: {snap.adaptive.quarantinedObservationCount})
                </span>
              )}
            </>
          )}
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
          {!compact && (
            <>
              <button
                type="button"
                disabled={busy}
                onClick={() => void handleAction("snapshot")}
                className="rounded-[4px] border border-white/15 bg-black/60 px-2 py-0.5 text-[11px] text-[#AFDDFF] hover:border-[#AFDDFF]/50 disabled:opacity-50"
              >
                Persist Snapshot
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={() => void handleAction("calibrate")}
                className="rounded-[4px] border border-white/15 bg-black/60 px-2 py-0.5 text-[11px] text-white/80 hover:text-white disabled:opacity-50"
              >
                Calibrate History
              </button>
            </>
          )}
          <button
            type="button"
            onClick={() => setExpanded((v) => !v)}
            className="rounded-[4px] border border-white/15 bg-black/60 px-2 py-0.5 text-[11px] text-white/70 hover:text-white"
          >
            {expanded ? "Hide Details" : "World Model Details"}
          </button>
        </div>
      </div>

      {expanded && snap && (
        <div className="space-y-1.5 border-t border-white/10 pt-2 font-mono-tabular text-[11px] text-white/75">
          <div>
            Revision: <code>{snap.revisionHash.slice(0, 16)}…</code> · Policy v{snap.policyVersion} · Peak Projected Shortfall:{" "}
            {peakShortfall === null || peakShortfall === undefined
              ? "Unknown"
              : `${formatIntegerTokenUnits(BigInt(peakShortfall), 6, 2)} USDC`}
            {snap.temporal.potentialDeadlineViolation ? " · DEADLINE RISK" : ""}
            {" · In-Flight Excluded from Settlement: "}
            {formatIntegerTokenUnits(BigInt(snap.state.settlementTotals.inFlightIncomingExcluded), 6, 2)} USDC
          </div>
          {cands.length > 0 && (
            <div>
              Routes ({cands.length}):{" "}
              {cands
                .map(
                  (c) =>
                    `${c.category} [${c.primaryStatus}, execOut=${c.executableExpectedOut ?? "none"}, temp=${c.feasibility.temporally_feasible ? "ok" : "late/unsupported"}]`
                )
                .join(" · ")}
            </div>
          )}
          {assessments.length > 0 && (
            <div>
              Risk Scenarios:{" "}
              {assessments
                .map(
                  (a) =>
                    `${a.routeId.split(":")[0]} (n=${a.sampleSize}/${a.minRequiredSamples}, ${a.estimationMode}, regret=${a.minimaxWorstCaseRegretUsdc ?? "unbounded"})`
                )
                .join(" · ")}
            </div>
          )}
          {snap.limitations.length > 0 && (
            <div className="text-[var(--axiom-warn)]">
              Limitations: {snap.limitations.slice(0, 3).join(" · ")}
            </div>
          )}
        </div>
      )}
      {err && <p className="font-mono-tabular text-[11px] text-[var(--axiom-warn)]">{err}</p>}
    </section>
  );
}
