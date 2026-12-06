"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { formatIntegerTokenUnits } from "@/lib/treasury-overview";
import {
  addWorkspaceWallet,
  fetchWorkspaceExecutionPlans,
  fetchWorkspaceWallets,
  triggerWorkspaceExecutionAction,
  type WorkspaceExecutionSummaryResponse,
} from "@/lib/workspace-api";
import type { ExecutionPlanStatus, PlanOperationStatus } from "@/types/execution";
import type { WalletRecord } from "@/types/finance";

export type ExecutionPanelFocus =
  | "execution"
  | "intelligence"
  | "strategies"
  | "treasury"
  | "activity"
  | "overview";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function planTone(status: ExecutionPlanStatus): string {
  switch (status) {
    case "completed":
      return "text-[var(--axiom-success)] border-[var(--axiom-success)]/35 bg-[var(--axiom-success)]/10";
    case "executing":
    case "authorized":
      return "text-[#AFDDFF] border-[#AFDDFF]/35 bg-[#AFDDFF]/10";
    case "paused":
    case "recovering":
    case "awaiting_authorization":
      return "text-[var(--axiom-warn)] border-[var(--axiom-warn)]/35 bg-[var(--axiom-warn-dim)]";
    case "abstained":
    case "failed":
    case "cancelled":
      return "text-[#FCA5A5] border-red-400/35 bg-red-500/10";
    default:
      return "text-white/75 border-white/15 bg-black/45";
  }
}

function opTone(status: PlanOperationStatus): string {
  if (status === "confirmed") return "text-[var(--axiom-success)]";
  if (status === "submitted" || status === "confirming" || status === "submitting") return "text-[#AFDDFF]";
  if (status === "reconciliation_required" || status === "blocked") return "text-[var(--axiom-warn)]";
  if (status === "failed" || status === "cancelled") return "text-[#FCA5A5]";
  return "text-white/70";
}

function fmtUsdc(units: string | null | undefined): string {
  if (units === null || units === undefined) return "Unavailable";
  if (!/^-?\d+$/.test(units)) return units;
  const neg = units.startsWith("-");
  const abs = BigInt(neg ? units.slice(1) : units);
  return `${neg ? "-" : ""}${formatIntegerTokenUnits(abs, 6, 2)} USDC`;
}

/**
 * Compact Phase 08 Execution & Recovery lifecycle surface.
 * Displays authorized strategy graphs, capital reservations, settlement progress,
 * recovery revisions, and operational pause/resume/reconcile/cancel controls.
 */
export function ExecutionLifecyclePanel({
  workspaceId,
  objectiveId,
  decisionId,
  refreshToken = 0,
  focus = "execution",
  compact = false,
  onUpdated,
}: {
  workspaceId: string;
  objectiveId?: string;
  decisionId?: string;
  refreshToken?: number;
  focus?: ExecutionPanelFocus;
  compact?: boolean;
  onUpdated?: () => void;
}) {
  const validObjectiveId = objectiveId && UUID_RE.test(objectiveId) ? objectiveId : undefined;
  const [data, setData] = useState<WorkspaceExecutionSummaryResponse | null>(null);
  const [userWallets, setUserWallets] = useState<WalletRecord[]>([]);
  const [expanded, setExpanded] = useState(!compact);
  const [busy, setBusy] = useState(false);
  const [loading, setLoading] = useState(true);
  const [err, setErr] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const completedNotifiedRef = useRef<string | null>(null);

  const loadSummary = useCallback(async () => {
    setLoading(true);
    const [res, wRes] = await Promise.all([
      fetchWorkspaceExecutionPlans(workspaceId, {
        objectiveId: validObjectiveId,
        includeHistorical: focus === "execution" || focus === "activity",
      }),
      fetchWorkspaceWallets(workspaceId),
    ]);
    setLoading(false);
    if ("data" in wRes) {
      setUserWallets(wRes.data);
    }
    if ("data" in res) {
      setData(res.data);
      setErr(null);
      const p = res.data.selectedOverview?.plan;
      if (p && p.status === "completed" && completedNotifiedRef.current !== p.id) {
        completedNotifiedRef.current = p.id;
        onUpdated?.();
      }
    } else {
      setErr(res.error.message);
    }
  }, [workspaceId, validObjectiveId, focus, onUpdated]);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      const [res, wRes] = await Promise.all([
        fetchWorkspaceExecutionPlans(workspaceId, {
          objectiveId: validObjectiveId,
          includeHistorical: focus === "execution" || focus === "activity",
        }),
        fetchWorkspaceWallets(workspaceId),
      ]);
      if (cancelled) return;
      setLoading(false);
      if ("data" in wRes) {
        setUserWallets(wRes.data);
      }
      if ("data" in res) {
        setData(res.data);
        setErr(null);
      } else {
        setErr(res.error.message);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [workspaceId, validObjectiveId, focus, refreshToken]);

  const runAction = async (
    body: Parameters<typeof triggerWorkspaceExecutionAction>[1],
    label: string
  ) => {
    setBusy(true);
    setErr(null);
    setNotice(null);
    const res = await triggerWorkspaceExecutionAction(workspaceId, body);
    setBusy(false);
    if ("data" in res) {
      setNotice(`${label} updated.`);
      await loadSummary();
      onUpdated?.();
    } else {
      setErr(res.error.message);
    }
  };

  const approveAndExecuteWithAgent = async () => {
    if (!plan || !data?.signerConfigured) return;
    setBusy(true);
    setErr(null);
    setNotice(null);
    try {
      let agentWalletId: string | undefined;
      if (data.signerAccountId) {
        const walletsRes = await fetchWorkspaceWallets(workspaceId);
        if ("data" in walletsRes) {
          const existing = walletsRes.data.find(
            (w) =>
              w.network === "hedera-testnet" &&
              w.address === data.signerAccountId &&
              !w.disabledAt
          );
          if (existing) {
            agentWalletId = existing.id;
          } else {
            const added = await addWorkspaceWallet(workspaceId, {
              network: "hedera-testnet",
              address: data.signerAccountId,
              role: "funding",
              label: "Dedicated Testnet Execution Agent",
            });
            if ("error" in added) {
              setErr(added.error.message);
              return;
            }
            agentWalletId = added.data.id;
          }
        }
      }

      const authRes = await triggerWorkspaceExecutionAction(workspaceId, {
        action: "authorize",
        planId: plan.id,
        mode: "agent",
        signerAccount: data.signerAccountId ?? undefined,
        walletId: agentWalletId,
      });
      if ("error" in authRes) {
        setErr(authRes.error.message);
        return;
      }

      const startRes = await triggerWorkspaceExecutionAction(workspaceId, {
        action: "start",
        planId: plan.id,
      });
      if ("error" in startRes) {
        setErr(startRes.error.message);
        return;
      }

      const stepRes = await triggerWorkspaceExecutionAction(workspaceId, {
        action: "step",
        planId: plan.id,
        maxSteps: Math.max(2, ops.length + 1),
      });
      if ("error" in stepRes) {
        setErr(stepRes.error.message);
        await loadSummary();
        return;
      }

      setNotice("Approved and submitted via dedicated testnet agent; balances updated.");
      await loadSummary();
      onUpdated?.();
    } finally {
      setBusy(false);
    }
  };

  const approveWithUserWallet = async () => {
    const eligibleWallet = userWallets.find(
      (w) =>
        !w.disabledAt &&
        w.role !== "read_only" &&
        w.address !== data?.signerAccountId &&
        (!w.network.startsWith("hedera-") || Boolean(w.ownershipVerifiedAt))
    );
    if (!plan || !eligibleWallet) return;
    setBusy(true);
    setErr(null);
    setNotice(null);
    try {
      const authRes = await triggerWorkspaceExecutionAction(workspaceId, {
        action: "authorize",
        planId: plan.id,
        mode: "wallet",
        signerAccount: eligibleWallet.address,
        walletId: eligibleWallet.id,
      });
      if ("error" in authRes) {
        setErr(authRes.error.message);
        return;
      }
      const startRes = await triggerWorkspaceExecutionAction(workspaceId, {
        action: "start",
        planId: plan.id,
      });
      if ("error" in startRes) {
        setErr(startRes.error.message);
        return;
      }
      setNotice(`Authorized user-wallet-funded execution (${eligibleWallet.address}); signature required before broadcast.`);
      await loadSummary();
      onUpdated?.();
    } finally {
      setBusy(false);
    }
  };

  const overview = data?.selectedOverview ?? null;
  const plan = overview?.plan ?? null;
  const ops = overview?.operations ?? [];
  const activeOp =
    ops.find((o) => o.status === "reconciliation_required" || o.status === "submitting" || o.status === "submitted" || o.status === "confirming") ??
    ops.find((o) => o.status === "ready" || o.status === "authorized" || o.status === "reserved") ??
    ops[0] ??
    null;

  const cap = overview?.capitalSummary;
  const settlement = overview?.objectiveSettlement ?? null;
  const historical = data?.historicalHederaSwap ?? null;
  const fundingWallet = userWallets.find(
    (w) =>
      !w.disabledAt &&
      w.role !== "read_only" &&
      w.address !== data?.signerAccountId &&
      (!w.network.startsWith("hedera-") || Boolean(w.ownershipVerifiedAt))
  );
  const canPause = plan && (plan.status === "authorized" || plan.status === "executing" || plan.status === "recovering");
  const canApproveAgent =
    plan &&
    data?.signerConfigured &&
    (plan.status === "planned" || plan.status === "awaiting_authorization");
  const canApproveWallet =
    plan &&
    Boolean(fundingWallet) &&
    (plan.status === "planned" || plan.status === "awaiting_authorization");
  const canStart = plan && plan.status === "authorized";
  const canResume = plan && plan.status === "paused";
  const canStep = plan && (plan.status === "executing" || plan.status === "recovering");
  const planPayload = (plan?.payload ?? {}) as Record<string, unknown>;
  const authModeLabel =
    planPayload.authorizationMode === "agent"
      ? "Agent-Funded (Testnet Bounded)"
      : planPayload.authorizationMode === "wallet"
        ? "User-Wallet-Funded (Non-Custodial)"
        : null;

  return (
    <section
      aria-label="Execution lifecycle engine"
      className="rounded-[6px] border border-white/12 bg-[#0B0E11]/82 p-3.5 backdrop-blur-md"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2 font-mono-tabular text-[11px]">
          <span className="text-[var(--axiom-ink-secondary)]">EXECUTION ENGINE</span>
          {plan ? (
            <>
              <span className={`rounded-[3px] border px-1.5 py-0.5 text-[10px] uppercase ${planTone(plan.status)}`}>
                {plan.status}
              </span>
              {authModeLabel && (
                <span className="rounded-[3px] border border-white/15 bg-black/50 px-1.5 py-0.5 text-[10px] text-[#AFDDFF]">
                  {authModeLabel}
                </span>
              )}
              {planPayload.hcsAnchored === true && (
                <span className="rounded-[3px] border border-[var(--axiom-success)]/35 bg-[var(--axiom-success)]/10 px-1.5 py-0.5 text-[10px] text-[var(--axiom-success)]">
                  HCS {String(planPayload.hcsTopicId ?? "0.0.11756615")} #{String(planPayload.hcsSequenceNumber ?? "")}
                </span>
              )}
              <span className="text-white/85">
                r{plan.recoveryRevision} · {fmtUsdc(settlement?.confirmedSettled ?? plan.confirmedSettled)} settled ·{" "}
                {fmtUsdc(settlement?.remainingShortfall ?? plan.remainingShortfall)} shortfall
              </span>
            </>
          ) : loading ? (
            <span className="text-white/55">Loading plans...</span>
          ) : (
            <span className="text-white/60">No compiled execution plan yet.</span>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-1.5 font-manrope text-[11px]">
          {!plan && !loading && decisionId && (
            <button
              type="button"
              disabled={busy}
              onClick={() => void runAction({ action: "compile", decisionId }, "Execution plan")}
              className="rounded-[4px] bg-[#AFDDFF] px-3 py-1 font-medium text-black hover:bg-[#c8e8ff] disabled:opacity-45"
            >
              {busy ? "Compiling…" : "Compile Execution Plan"}
            </button>
          )}
          {canApproveAgent && (
            <button
              type="button"
              disabled={busy}
              onClick={() => void approveAndExecuteWithAgent()}
              className="rounded-[4px] bg-[#AFDDFF] px-3 py-1 font-medium text-black hover:bg-[#c8e8ff] disabled:opacity-45"
            >
              {busy
                ? "Executing…"
                : data?.signerAccountId
                  ? `Agent-Funded (${data.signerAccountId})`
                  : "Approve & Execute via Agent"}
            </button>
          )}
          {canApproveWallet && fundingWallet && (
            <button
              type="button"
              disabled={busy}
              onClick={() => void approveWithUserWallet()}
              className="rounded-[4px] border border-[#AFDDFF]/45 bg-[#AFDDFF]/10 px-3 py-1 font-medium text-[#AFDDFF] hover:bg-[#AFDDFF]/20 disabled:opacity-45"
            >
              {`User-Wallet-Funded (${fundingWallet.address.slice(0, 8)}…)`}
            </button>
          )}
          {canStart && (
            <button
              type="button"
              disabled={busy}
              onClick={() => void runAction({ action: "start", planId: plan.id }, "Start")}
              className="rounded-[4px] border border-[#AFDDFF]/45 bg-[#AFDDFF]/10 px-2.5 py-1 text-[#AFDDFF] hover:bg-[#AFDDFF]/20 disabled:opacity-45"
            >
              Start
            </button>
          )}
          {canResume && (
            <button
              type="button"
              disabled={busy}
              onClick={() => void runAction({ action: "resume", planId: plan.id }, "Resume")}
              className="rounded-[4px] border border-[#AFDDFF]/45 bg-[#AFDDFF]/10 px-2.5 py-1 text-[#AFDDFF] hover:bg-[#AFDDFF]/20 disabled:opacity-45"
            >
              Resume
            </button>
          )}
          {canPause && (
            <button
              type="button"
              disabled={busy}
              onClick={() => void runAction({ action: "pause", planId: plan.id, reason: "Operator pause" }, "Pause")}
              className="rounded-[4px] border border-[var(--axiom-warn)]/45 bg-[var(--axiom-warn-dim)] px-2.5 py-1 text-[var(--axiom-warn)] disabled:opacity-45"
            >
              Pause
            </button>
          )}
          {canStep && (
            <button
              type="button"
              disabled={busy}
              onClick={() => void runAction({ action: "step", planId: plan.id, maxSteps: 2 }, "Step")}
              className="rounded-[4px] border border-white/15 bg-black/50 px-2.5 py-1 text-white/85 hover:border-[#AFDDFF]/55 disabled:opacity-45"
            >
              Advance
            </button>
          )}
          {activeOp && ["submitted", "confirming", "reconciliation_required"].includes(activeOp.status) && (
            <button
              type="button"
              disabled={busy}
              onClick={() =>
                void runAction(
                  { action: "reconcile", operationId: activeOp.id, txReference: activeOp.txReference ?? undefined },
                  "Reconciliation"
                )
              }
              className="rounded-[4px] border border-white/15 bg-black/50 px-2.5 py-1 text-white/85 hover:border-[#AFDDFF]/55 disabled:opacity-45"
            >
              Reconcile
            </button>
          )}
          {plan && (plan.status === "executing" || plan.status === "paused" || plan.status === "recovering") && (
            <button
              type="button"
              disabled={busy}
              onClick={() =>
                void runAction(
                  { action: "cancel_unsubmitted", planId: plan.id, reason: "Operator cancelled remaining steps" },
                  "Unsubmitted cancellation"
                )
              }
              className="rounded-[4px] border border-white/15 bg-black/50 px-2.5 py-1 text-white/75 hover:border-red-400/50 disabled:opacity-45"
            >
              Cancel Pending
            </button>
          )}
          <button
            type="button"
            onClick={() => setExpanded((v) => !v)}
            className="rounded-[4px] border border-white/12 bg-black/45 px-2 py-1 font-mono-tabular text-[10px] text-white/70 hover:text-white"
          >
            {expanded ? "Hide" : "Inspect"}
          </button>
        </div>
      </div>

      {err && <p className="mt-2 font-mono-tabular text-[11px] text-[#FCA5A5]">{err}</p>}
      {notice && <p className="mt-2 font-mono-tabular text-[11px] text-[var(--axiom-success)]">{notice}</p>}

      {expanded && plan && overview && (
        <div className="mt-3 space-y-2.5 border-t border-white/10 pt-2.5 font-mono-tabular text-[11px]">
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-5">
            <div>
              <div className="text-[10px] uppercase text-[var(--axiom-ink-secondary)]">Reserved</div>
              <div className="text-white/90">{fmtUsdc(cap?.reserved)}</div>
            </div>
            <div>
              <div className="text-[10px] uppercase text-[var(--axiom-ink-secondary)]">In-Flight</div>
              <div className="text-[#AFDDFF]">{fmtUsdc(cap?.inFlight)}</div>
            </div>
            <div>
              <div className="text-[10px] uppercase text-[var(--axiom-ink-secondary)]">Finalized</div>
              <div className="text-[var(--axiom-success)]">{fmtUsdc(cap?.finalized)}</div>
            </div>
            <div>
              <div className="text-[10px] uppercase text-[var(--axiom-ink-secondary)]">Released</div>
              <div className="text-white/75">{fmtUsdc(cap?.released)}</div>
            </div>
            <div>
              <div className="text-[10px] uppercase text-[var(--axiom-ink-secondary)]">Fees / Recovery Cap</div>
              <div className="text-white/85">
                {fmtUsdc(plan.actualFeesUsdc)} / {fmtUsdc(plan.recoveryBudgetRemainingUsdc)}
              </div>
            </div>
          </div>

          {ops.length > 0 && (
            <div className="space-y-1">
              <div className="text-[10px] uppercase text-[var(--axiom-ink-secondary)]">
                Operations ({ops.length}) · Agent Signer: {data?.signerConfigured ? "Ready" : "Unconfigured"}
              </div>
              <div className="space-y-1">
                {ops.map((op) => (
                  <div
                    key={op.id}
                    className="flex flex-wrap items-center justify-between gap-2 rounded-[4px] border border-white/10 bg-black/45 px-2.5 py-1.5"
                  >
                    <span className="text-white/85">
                      #{op.sequenceOrder} {op.kind} · {op.network} · {op.protocol}
                    </span>
                    <div className="flex flex-wrap items-center gap-2">
                      <span className={opTone(op.status)}>{op.status}</span>
                      <span className="text-white/55">sub:{op.submissionCount}</span>
                      {op.txReference && (
                        op.explorerUrl ? (
                          <a
                            href={op.explorerUrl}
                            target="_blank"
                            rel="noreferrer"
                            className="text-[#AFDDFF] underline decoration-[#AFDDFF]/40"
                          >
                            {op.txReference.slice(0, 18)}
                          </a>
                        ) : (
                          <span className="text-white/75">{op.txReference.slice(0, 18)}</span>
                        )
                      )}
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}

          {overview.recoveryRevisions.length > 0 && (
            <div className="space-y-1">
              <div className="text-[10px] uppercase text-[var(--axiom-ink-secondary)]">
                Recovery Revisions ({overview.recoveryRevisions.length})
              </div>
              {overview.recoveryRevisions.slice(0, 3).map((rev) => (
                <div
                  key={rev.id}
                  className="flex flex-wrap items-center justify-between gap-2 rounded-[4px] border border-white/10 bg-black/35 px-2.5 py-1 text-[10px]"
                >
                  <span className="text-white/80">
                    r{rev.fromRevision}→r{rev.toRevision} · {rev.trigger} ({rev.status})
                  </span>
                  <span className="text-white/60">shortfall {fmtUsdc(rev.remainingShortfall)}</span>
                </div>
              ))}
            </div>
          )}

          {historical && (
            <div className="text-[10px] text-[var(--axiom-ink-secondary)]">
              Retained Swap Proof ({historical.verified ? "Verified" : "Unverified"}):{" "}
              <a
                href={historical.evidence?.explorerUrl ?? "https://hashscan.io/testnet"}
                target="_blank"
                rel="noreferrer"
                className="text-[#AFDDFF] underline decoration-[#AFDDFF]/40"
              >
                0.0.11746090@1796478490.550733161
              </a>
            </div>
          )}
        </div>
      )}
    </section>
  );
}
