"use client";

import { INTELLIGENCE_MODULES } from "@/lib/axiom-data";
import { useAgentRun } from "@/lib/use-agent-run";
import type { AgentRunStatus, AgentTaskStatus } from "@/types/finance";

const TASK_NAMES: Record<string, string> = {
  validate_objective: "Objective validation",
  load_treasury_context: "Treasury context",
  ...Object.fromEntries(INTELLIGENCE_MODULES.map((m) => [m.id, m.name])),
};
const RUN_TONE: Record<AgentRunStatus, string> = {
  queued: "text-[#AFDDFF]", running: "text-[#AFDDFF]", waiting: "text-[var(--axiom-warn)]", blocked: "text-[var(--axiom-warn)]",
  completed: "text-[var(--axiom-accent)]", failed: "text-[var(--axiom-danger)]", cancelled: "text-[var(--axiom-ink-secondary)]",
};
const TASK_TONE: Partial<Record<AgentTaskStatus, string>> = {
  completed: "text-[var(--axiom-accent)]", running: "text-[#AFDDFF]", blocked: "text-[var(--axiom-warn)]", failed: "text-[var(--axiom-danger)]",
};
const BUTTON = "rounded-[4px] border border-white/15 bg-black/50 px-3 py-1.5 font-manrope text-xs text-white hover:border-[#AFDDFF]/60 hover:text-[#AFDDFF] disabled:opacity-50";

/** Persisted orchestration run for one server objective. `compact` renders a read-only status line for other views. */
export function AgentRunPanel({ workspaceId, objectiveId, compact = false }: { workspaceId: string; objectiveId: string; compact?: boolean }) {
  const { view, events, notice, live, busy, active, start, cancel, retry } = useAgentRun(workspaceId, objectiveId, { drive: !compact });
  const run = view?.run;
  const latest = events.at(-1)?.detail.message;
  const line = run ? `${run.status.toUpperCase()} · ${run.stage}${typeof latest === "string" ? ` · ${latest}` : ""}` : "No agent run yet.";

  if (compact) {
    return (
      <div className="flex flex-wrap items-center gap-2 rounded-[4px] border border-white/10 bg-black/40 px-3 py-2 font-mono-tabular text-[11px]">
        <span className="text-[var(--axiom-ink-secondary)]">AGENT RUN</span>
        <span className={run ? RUN_TONE[run.status] : "text-white/70"}>{line}</span>
        {run?.status === "completed" && <span className="text-[var(--axiom-ink-secondary)]">Analysis only; no funds moved.</span>}
      </div>
    );
  }

  const retryable = run && (run.status === "blocked" || (run.status === "failed" && run.failure?.retryable));
  return (
    <section aria-label="Agent orchestration run" className="space-y-3 rounded-[6px] border border-white/12 bg-[#0B0E11]/80 p-4 backdrop-blur-md">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="font-mono-tabular text-[11px]">
          <span className="text-[var(--axiom-ink-secondary)]">AGENT RUN </span>
          <span className={run ? RUN_TONE[run.status] : "text-white/70"}>{line}</span>
          {run && <span className="ml-2 text-[10px] text-[var(--axiom-ink-secondary)]">{live ? "LIVE" : "SYNCED"}</span>}
        </div>
        <div className="flex gap-2">
          {(!run || !["queued", "running", "waiting", "blocked"].includes(run.status)) && (
            <button type="button" className={BUTTON} disabled={busy} onClick={() => void start()}>Start run</button>
          )}
          {retryable && <button type="button" className={BUTTON} disabled={busy} onClick={() => void retry()}>Retry</button>}
          {(active || run?.status === "blocked") && (
            <button type="button" className={BUTTON} disabled={busy} onClick={() => void cancel()}>Cancel</button>
          )}
        </div>
      </div>
      {notice && <p className="font-mono-tabular text-[11px] text-[var(--axiom-warn)]">{notice}</p>}
      {run?.failure && <p className="font-mono-tabular text-[11px] text-[var(--axiom-danger)]">{run.failure.message}</p>}
      {view && (
        <ol className="grid gap-1 border-t border-white/10 pt-3 font-mono-tabular text-[11px] sm:grid-cols-2">
          {view.tasks.map((t) => (
            <li key={t.id} className="flex justify-between gap-2">
              <span className="text-white/80">{TASK_NAMES[t.key] ?? t.key}</span>
              <span className={TASK_TONE[t.status] ?? "text-[var(--axiom-ink-secondary)]"} title={typeof t.result?.message === "string" ? t.result.message : undefined}>
                {t.status === "blocked" ? "unavailable" : t.status}
              </span>
            </li>
          ))}
        </ol>
      )}
      {run?.status === "completed" && (
        <p className="text-[11px] text-[var(--axiom-ink-secondary)]">Analysis complete. Orchestration never signs or moves funds.</p>
      )}
    </section>
  );
}
