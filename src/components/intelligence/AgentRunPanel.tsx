"use client";

import { useState } from "react";
import { CheckCircle2, ChevronDown, ChevronUp, Circle, Loader2, AlertTriangle, XCircle } from "lucide-react";
import { toApproachableModuleName, formatFriendlyErrorMessage } from "@/components/ui/TechnicalDisclosure";
import { INTELLIGENCE_MODULES } from "@/lib/axiom-data";
import { useAgentRun } from "@/lib/use-agent-run";
import type { AgentRunStatus, AgentTaskStatus } from "@/types/finance";

const OFFICIAL_TASK_NAMES: Record<string, string> = {
  validate_objective: "Objective Validation",
  load_treasury_context: "Treasury Context",
  ...Object.fromEntries(INTELLIGENCE_MODULES.map((m) => [m.id, `${m.number} ${m.name}`])),
};

const RUN_TONE: Record<AgentRunStatus, string> = {
  queued: "text-[#AFDDFF]",
  running: "text-[#AFDDFF]",
  waiting: "text-[var(--axiom-warn)]",
  blocked: "text-[var(--axiom-warn)]",
  completed: "text-[var(--axiom-success)]",
  failed: "text-[var(--axiom-danger)]",
  cancelled: "text-[var(--axiom-ink-secondary)]",
};

const RUN_LABEL: Record<AgentRunStatus, string> = {
  queued: "Queued",
  running: "Analyzing",
  waiting: "Waiting",
  blocked: "Blocked",
  completed: "Completed",
  failed: "Interrupted",
  cancelled: "Cancelled",
};

const TASK_TONE: Partial<Record<AgentTaskStatus, string>> = {
  completed: "text-[var(--axiom-success)]",
  running: "text-[#AFDDFF]",
  blocked: "text-[var(--axiom-warn)]",
  failed: "text-[var(--axiom-danger)]",
};

const BUTTON =
  "inline-flex min-h-[32px] items-center gap-1.5 rounded-[5px] border border-white/15 bg-black/50 px-3 py-1 font-manrope text-xs font-medium text-white transition-colors hover:border-[#AFDDFF]/60 hover:text-[#AFDDFF] disabled:opacity-50";

/** Persisted orchestration run for one server objective with approachable progress and expandable module details. */
export function AgentRunPanel({
  workspaceId,
  objectiveId,
  compact = false,
}: {
  workspaceId: string;
  objectiveId: string;
  compact?: boolean;
}) {
  const { view, events, notice, live, busy, active, start, cancel, retry } =
    useAgentRun(workspaceId, objectiveId, { drive: !compact });
  const [showModules, setShowModules] = useState(false);

  const run = view?.run;
  const latest = events.at(-1)?.detail.message;
  const statusText = run ? RUN_LABEL[run.status] : "Not started";

  if (compact) {
    return (
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-[6px] border border-white/10 bg-black/40 px-3.5 py-2 text-xs">
        <div className="flex flex-wrap items-center gap-2">
          <span className="font-manrope font-medium text-[var(--axiom-ink-secondary)]">
            Analysis Run
          </span>
          <span className={run ? RUN_TONE[run.status] : "text-white/70"}>
            {statusText}
            {run?.stage ? ` · ${run.stage}` : ""}
          </span>
          {typeof latest === "string" && (
            <span className="text-[var(--axiom-ink-secondary)]">· {latest}</span>
          )}
        </div>
        {run?.status === "completed" && (
          <span className="text-[11px] text-[var(--axiom-ink-secondary)]">
            Analysis only — no funds moved
          </span>
        )}
      </div>
    );
  }

  const retryable =
    run && (run.status === "blocked" || (run.status === "failed" && run.failure?.retryable));

  return (
    <section
      aria-label="Agent analysis progress"
      className="space-y-3 rounded-[8px] border border-white/12 bg-[#0B0E11]/80 p-4 backdrop-blur-md"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2 text-xs">
          <span className="font-display text-sm font-semibold text-white">
            Orchestration Run
          </span>
          <span className={`font-medium ${run ? RUN_TONE[run.status] : "text-white/70"}`}>
            {statusText}
            {run?.stage ? ` · ${run.stage}` : ""}
          </span>
          {run && (
            <span className="text-[11px] text-[var(--axiom-ink-secondary)]">
              ({live ? "Live updates" : "Synced"})
            </span>
          )}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {(!run || !["queued", "running", "waiting", "blocked"].includes(run.status)) && (
            <button
              type="button"
              className={BUTTON}
              disabled={busy}
              onClick={() => void start()}
            >
              {busy ? "Starting..." : run ? "Re-run Analysis" : "Start Analysis"}
            </button>
          )}
          {retryable && (
            <button
              type="button"
              className={BUTTON}
              disabled={busy}
              onClick={() => void retry()}
            >
              Retry Analysis
            </button>
          )}
          {(active || run?.status === "blocked") && (
            <button
              type="button"
              className={BUTTON}
              disabled={busy}
              onClick={() => void cancel()}
            >
              Cancel
            </button>
          )}
          {view && view.tasks.length > 0 && (
            <button
              type="button"
              aria-expanded={showModules}
              onClick={() => setShowModules((v) => !v)}
              className="inline-flex items-center gap-1 font-manrope text-xs font-medium text-[#AFDDFF] hover:underline"
            >
              {showModules ? "Hide modules" : "Detailed modules"}
              {showModules ? (
                <ChevronUp className="h-3.5 w-3.5" />
              ) : (
                <ChevronDown className="h-3.5 w-3.5" />
              )}
            </button>
          )}
        </div>
      </div>

      {notice && (
        <p className="text-xs text-[var(--axiom-warn)]">
          {formatFriendlyErrorMessage(notice, "analysis")}
        </p>
      )}
      {run?.failure && (
        <p className="text-xs text-[var(--axiom-danger)]">
          {formatFriendlyErrorMessage(run.failure.message, "analysis")}
        </p>
      )}

      {showModules && view && (
        <ol className="grid gap-2 border-t border-white/10 pt-3 text-xs sm:grid-cols-2">
          {view.tasks.map((t) => (
            <li
              key={t.id}
              className="flex items-center justify-between gap-2 rounded-[5px] border border-white/8 bg-black/35 px-3 py-2"
            >
              <div className="flex min-w-0 items-center gap-2">
                {t.status === "completed" ? (
                  <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-[var(--axiom-success)]" />
                ) : t.status === "running" ? (
                  <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin text-[#AFDDFF]" />
                ) : t.status === "failed" ? (
                  <XCircle className="h-3.5 w-3.5 shrink-0 text-[var(--axiom-danger)]" />
                ) : t.status === "blocked" ? (
                  <AlertTriangle className="h-3.5 w-3.5 shrink-0 text-[var(--axiom-warn)]" />
                ) : (
                  <Circle className="h-3.5 w-3.5 shrink-0 text-white/30" />
                )}
                <div className="min-w-0">
                  <div className="truncate font-medium text-white">
                    {toApproachableModuleName(t.key)}
                  </div>
                  <div className="truncate text-[11px] text-[var(--axiom-ink-secondary)]">
                    {OFFICIAL_TASK_NAMES[t.key] ?? t.key}
                  </div>
                </div>
              </div>
              <span
                className={`shrink-0 font-manrope text-[11px] font-medium ${
                  TASK_TONE[t.status] ?? "text-[var(--axiom-ink-secondary)]"
                }`}
                title={typeof t.result?.message === "string" ? t.result.message : undefined}
              >
                {t.status === "blocked" ? "Unavailable" : t.status}
              </span>
            </li>
          ))}
        </ol>
      )}

      {run?.status === "completed" && (
        <p className="text-xs text-[var(--axiom-ink-secondary)]">
          Analysis complete. Reviewing strategies never signs or moves funds without your explicit approval.
        </p>
      )}
    </section>
  );
}
