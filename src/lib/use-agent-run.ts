"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type { RealtimeChannel } from "@supabase/supabase-js";
import { apiRequest, getSupabase } from "@/lib/supabase";
import type { AgentEventRecord, AgentRunRecord, AgentTaskRecord } from "@/types/finance";

export type AgentRunView = { run: AgentRunRecord; tasks: AgentTaskRecord[] };
const ACTIVE = ["queued", "running", "waiting"];

/**
 * Latest orchestration run for an objective. Database events are the source of truth: private Broadcast messages are
 * only wake-up signals, every fetch is authenticated and cursor-based, so missed or duplicate signals are harmless.
 * With `drive`, the hook also advances an active run through bounded server invocations.
 */
export function useAgentRun(workspaceId: string | null, objectiveId: string | null, { drive = false } = {}) {
  const [view, setView] = useState<AgentRunView | null>(null);
  const [log, setLog] = useState<{ runId: string | null; events: AgentEventRecord[] }>({ runId: null, events: [] });
  const [notice, setNotice] = useState<string | null>(null);
  const [live, setLive] = useState(false);
  const [busy, setBusy] = useState(false);
  const cursor = useRef({ runId: "", seq: 0 });
  const base = workspaceId ? `/api/workspaces/${workspaceId}` : null;
  const runId = view?.run.id ?? null;
  const active = Boolean(view && ACTIVE.includes(view.run.status));

  const load = useCallback(async (id: string) => {
    const res = await apiRequest<AgentRunView>(`${base}/runs/${id}`);
    if ("data" in res) setView(res.data);
    else setNotice(res.error.message);
  }, [base]);

  const sync = useCallback(async () => {
    if (!base || !runId) return;
    if (cursor.current.runId !== runId) cursor.current = { runId, seq: 0 };
    for (let page = 0; page < 10; page++) {
      const res = await apiRequest<{ events: AgentEventRecord[]; latestSeq: number }>(`${base}/runs/${runId}/events?after=${cursor.current.seq}`);
      if ("error" in res) return setNotice(res.error.message);
      const fresh = res.data.events.filter((e) => (e.runSeq ?? 0) > cursor.current.seq);
      if (!fresh.length) return;
      cursor.current.seq = fresh.at(-1)?.runSeq ?? cursor.current.seq;
      setLog((prev) => ({ runId, events: [...(prev.runId === runId ? prev.events : []), ...fresh].slice(-40) }));
      if (res.data.latestSeq <= cursor.current.seq) return load(runId);
    }
  }, [base, runId, load]);

  useEffect(() => {
    if (!base || !objectiveId) return;
    let current = true;
    apiRequest<AgentRunRecord[]>(`${base}/objectives/${objectiveId}/runs?limit=1`).then((res) => {
      if (!current) return;
      if ("error" in res) setNotice(res.error.message);
      else if (res.data[0]) void load(res.data[0].id);
      else setView(null);
    });
    return () => {
      current = false;
    };
  }, [base, objectiveId, load]);

  // Private, workspace-authorized channel; supabase-js re-sends refreshed tokens. Reconnects replay from the cursor.
  useEffect(() => {
    const supabase = getSupabase();
    if (!runId) return;
    let channel: RealtimeChannel | null = null;
    let closed = false;
    let lost = false;
    void sync();
    if (supabase) {
      supabase.realtime.setAuth().then(() => {
        if (closed) return;
        channel = supabase
          .channel(`run:${runId}`, { config: { private: true } })
          .on("broadcast", { event: "agent_event" }, ({ payload }) => {
            if (Number(payload?.seq) > cursor.current.seq) void sync();
          })
          .subscribe((status) => {
            if (status === "SUBSCRIBED") {
              setLive(true);
              if (lost) {
                lost = false;
                setNotice("Connection restored.");
                void sync();
              }
            } else {
              lost = true;
              setLive(false);
            }
          });
      }, () => setLive(false));
    }
    return () => {
      closed = true;
      if (channel) void supabase?.removeChannel(channel);
    };
  }, [runId, sync]);

  // Bounded processing invocations while the run is active; without Realtime this also serves as the polling fallback.
  useEffect(() => {
    if (!base || !runId || !active) return;
    let stopped = false;
    let timer: ReturnType<typeof setTimeout>;
    const tick = async () => {
      const res = drive ? await apiRequest<AgentRunView & { processed: number }>(`${base}/runs/${runId}/process`, {}) : null;
      if (stopped) return;
      if (res && "error" in res) setNotice(res.error.message);
      await sync();
      if (!stopped) timer = setTimeout(tick, res && "data" in res && res.data.processed > 0 ? 1000 : 5000);
    };
    timer = setTimeout(tick, 0);
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
  }, [base, runId, active, drive, sync]);

  const act = async (path: string, runOf: (data: AgentRunRecord & { run?: AgentRunRecord }) => string) => {
    setBusy(true);
    const res = await apiRequest<AgentRunRecord & { run?: AgentRunRecord }>(path, {});
    setBusy(false);
    if ("error" in res) return setNotice(res.error.message);
    setNotice(null);
    await load(runOf(res.data));
  };

  return {
    view,
    events: log.runId === runId ? log.events : [],
    notice,
    live,
    busy,
    active,
    start: () => act(`${base}/objectives/${objectiveId}/runs`, (d) => d.run?.id ?? d.id),
    cancel: () => act(`${base}/runs/${runId}/cancel`, (d) => d.id),
    retry: () => act(`${base}/runs/${runId}/retry`, (d) => d.id),
  };
}
