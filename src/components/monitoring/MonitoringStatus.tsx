"use client";

import { useCallback, useEffect, useState } from "react";
import type { RealtimeChannel } from "@supabase/supabase-js";
import { apiRequest, getSupabase } from "@/lib/supabase";
import type { MonitoringConditionRecord, SchedulerStatus, WorkspaceMonitoringRecord } from "@/types/finance";

type Monitoring = { settings: WorkspaceMonitoringRecord; conditions: MonitoringConditionRecord[]; scheduler: { status: SchedulerStatus } };

const ago = (iso: string | null) => {
  if (!iso) return null;
  const minutes = Math.round((Date.now() - Date.parse(iso)) / 60_000);
  return minutes < 1 ? "just now" : minutes < 60 ? `${minutes} minute${minutes === 1 ? "" : "s"} ago` : `${Math.round(minutes / 60)} h ago`;
};

/** Persisted monitoring state; refreshes when the private workspace channel signals a new event. */
function useMonitoring(workspaceId: string) {
  const [data, setData] = useState<Monitoring | null>(null);
  const [error, setError] = useState<string | null>(null);
  const path = `/api/workspaces/${workspaceId}/monitoring`;
  const load = useCallback(() => apiRequest<Monitoring>(path).then((res) => ("data" in res ? setData(res.data) : setError(res.error.message))), [path]);

  useEffect(() => {
    const supabase = getSupabase();
    let channel: RealtimeChannel | null = null;
    let closed = false;
    void load();
    supabase?.realtime.setAuth().then(() => {
      if (closed) return;
      channel = supabase.channel(`workspace:${workspaceId}`, { config: { private: true } })
        .on("broadcast", { event: "agent_event" }, ({ payload }) => String(payload?.eventType).startsWith("condition_") && void load())
        .subscribe();
    }, () => undefined);
    return () => {
      closed = true;
      if (channel) void supabase?.removeChannel(channel);
    };
  }, [workspaceId, load]);

  const update = async (patch: Partial<Pick<WorkspaceMonitoringRecord, "enabled" | "intervalMinutes">>) => {
    const res = await apiRequest<WorkspaceMonitoringRecord>(path, patch, "PATCH");
    if ("error" in res) return setError(res.error.message);
    setError(null);
    await load();
  };
  return { data, error, update };
}

const summaryLine = ({ settings, scheduler }: Monitoring) =>
  !settings.enabled
    ? "Monitoring disabled."
    : scheduler.status !== "operational"
      ? "Monitoring active · Scheduler unavailable."
      : `Monitoring active · ${settings.lastCheckedAt ? `Last checked ${ago(settings.lastCheckedAt)}` : "Awaiting first check"}.`;

/** Compact read-only line: monitoring state plus open conditions. */
export function MonitoringStatus({ workspaceId }: { workspaceId: string }) {
  const { data } = useMonitoring(workspaceId);
  if (!data) return null;
  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-1 rounded-[4px] border border-white/10 bg-black/40 px-3 py-2 font-mono-tabular text-[11px]">
      <span className="text-[var(--axiom-ink-secondary)]">MONITORING</span>
      <span className={data.settings.enabled ? "text-[#AFDDFF]" : "text-white/70"}>{summaryLine(data)}</span>
      {data.conditions.slice(0, 3).map((c) => (
        <span key={c.id} className="text-[var(--axiom-warn)]">{String(c.detail.message)}</span>
      ))}
    </div>
  );
}

/** Settings control: writers enable or disable monitoring and choose an approved interval. */
export function MonitoringControls({ workspaceId }: { workspaceId: string }) {
  const { data, error, update } = useMonitoring(workspaceId);
  const s = data?.settings;
  return (
    <section aria-label="Treasury monitoring" className="space-y-2 rounded-[6px] border border-white/12 bg-[#0B0E11]/78 p-4 text-xs backdrop-blur-md">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="font-display text-sm font-semibold text-white">Treasury Monitoring</h2>
        {s && (
          <div className="flex items-center gap-2">
            <select aria-label="Monitoring interval" value={s.intervalMinutes} onChange={(e) => void update({ intervalMinutes: Number(e.target.value) as 5 })}
              className="rounded-[4px] border border-white/15 bg-black/60 px-2 py-1 font-manrope text-xs text-white">
              {[5, 15, 30, 60].map((m) => <option key={m} value={m}>Every {m} min</option>)}
            </select>
            <label className="flex cursor-pointer items-center gap-1.5 text-white">
              <input type="checkbox" checked={s.enabled} onChange={(e) => void update({ enabled: e.target.checked })} />
              Enabled
            </label>
          </div>
        )}
      </div>
      {data && <p className="font-mono-tabular text-[11px] text-[#AFDDFF]">{summaryLine(data)}</p>}
      {s?.enabled && s.nextCheckAt && (
        <p className="text-[10px] text-[var(--axiom-ink-secondary)]">Next check due {new Date(s.nextCheckAt).toLocaleTimeString()}. Threshold checks only; no forecasting.</p>
      )}
      {(error ?? s?.lastError) && <p className="font-mono-tabular text-[11px] text-[var(--axiom-warn)]">{error ?? s?.lastError}</p>}
    </section>
  );
}
