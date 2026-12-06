"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { useWallets } from "@/components/providers/WalletProvider";
import type { StoredFinancialObjective } from "@/lib/objectives";
import type { PolicyChangeRecord } from "@/lib/settings-model";
import { apiRequest } from "@/lib/supabase";
import type { StoredTreasuryObligation } from "@/lib/treasury-management";
import {
  fetchTreasurySummary,
  fetchWorkspaceActivity,
  policyRecordToPolicy,
  refreshTreasuryBalances,
  resolveServerWorkspaceId,
  toHederaInspectionFromSummary,
  toPolicyHistoryFromVersions,
  toStoredObjective,
  toStoredObligation,
  toUnichainInspectionFromSummary,
  toWorkspaceFromSummary,
  type WorkspaceActivityResponse,
} from "@/lib/workspace-api";
import type { FinancialPolicyRecord, TreasurySummary } from "@/types/finance";
import type { TreasuryWorkspace } from "@/types/onboarding";

const autoRefreshedIds = new Set<string>();

export interface ServerTreasuryState {
  isGenuine: boolean;
  status: "idle" | "loading" | "ready" | "unauthorized" | "error";
  isRefreshing: boolean;
  serverId: string | null;
  error: string | null;
  workspace: TreasuryWorkspace | null;
  summary: TreasurySummary | null;
  objectives: StoredFinancialObjective[];
  obligations: StoredTreasuryObligation[];
  policyVersions: FinancialPolicyRecord[];
  policyHistory: PolicyChangeRecord[];
  activity: WorkspaceActivityResponse | null;
  hederaInspection: ReturnType<typeof toHederaInspectionFromSummary>;
  unichainInspection: ReturnType<typeof toUnichainInspectionFromSummary>;
  refreshBalances: () => Promise<string | null>;
  reload: () => Promise<void>;
}

export function useServerTreasury(
  workspace: TreasuryWorkspace | null | undefined,
  options?: { includeActivity?: boolean; includePolicies?: boolean }
): ServerTreasuryState {
  const { auth } = useWallets();
  const isGenuine = Boolean(workspace && workspace.mode === "wallet");
  const userId = auth.session?.user.userId ?? null;
  const includeActivity = Boolean(options?.includeActivity);
  const includePolicies = Boolean(options?.includePolicies);

  const fetchKey =
    isGenuine && workspace && userId
      ? `${workspace.id}:${userId}:${includeActivity ? 1 : 0}:${includePolicies ? 1 : 0}`
      : null;

  const [loaded, setLoaded] = useState<{
    key: string;
    serverId: string | null;
    summary: TreasurySummary | null;
    policyVersions: FinancialPolicyRecord[];
    activity: WorkspaceActivityResponse | null;
    error: string | null;
    unauthorized?: boolean;
  } | null>(null);
  const [isRefreshing, setIsRefreshing] = useState(false);

  const loadForKey = useCallback(
    async (
      ws: TreasuryWorkspace,
      uid: string,
      key: string,
      triggerRefreshIfEmpty: boolean
    ) => {
      const serverId = await resolveServerWorkspaceId(ws, uid);
      if (!serverId) {
        setLoaded({
          key,
          serverId: null,
          summary: null,
          policyVersions: [],
          activity: null,
          error: "Workspace must be imported to your signed-in account.",
          unauthorized: true,
        });
        return;
      }

      const [sumRes, polRes, actRes] = await Promise.all([
        fetchTreasurySummary(serverId),
        includePolicies
          ? apiRequest<{ active: FinancialPolicyRecord | null; versions: FinancialPolicyRecord[] }>(
              `/api/workspaces/${serverId}/policies`
            )
          : Promise.resolve(null),
        includeActivity ? fetchWorkspaceActivity(serverId) : Promise.resolve(null),
      ]);

      if ("error" in sumRes) {
        setLoaded({
          key,
          serverId,
          summary: null,
          policyVersions: [],
          activity: null,
          error: sumRes.error.message,
          unauthorized: sumRes.error.code === "unauthorized" || sumRes.error.code === "forbidden",
        });
        return;
      }

      let finalSummary = sumRes.data;
      if (
        triggerRefreshIfEmpty &&
        finalSummary.calculationInputs.observationStatus === "unavailable" &&
        !autoRefreshedIds.has(serverId)
      ) {
        autoRefreshedIds.add(serverId);
        const refRes = await refreshTreasuryBalances(serverId);
        if ("data" in refRes) {
          finalSummary = refRes.data.summary;
        }
      }

      setLoaded({
        key,
        serverId,
        summary: finalSummary,
        policyVersions: polRes && "data" in polRes ? polRes.data.versions : [finalSummary.policy],
        activity: actRes && "data" in actRes ? actRes.data : null,
        error: null,
      });
    },
    [includeActivity, includePolicies]
  );

  useEffect(() => {
    if (!workspace || workspace.mode !== "wallet" || !userId || !fetchKey) return;
    let cancelled = false;
    void (async () => {
      const serverId = await resolveServerWorkspaceId(workspace, userId);
      if (cancelled) return;
      if (!serverId) {
        setLoaded({
          key: fetchKey,
          serverId: null,
          summary: null,
          policyVersions: [],
          activity: null,
          error: "Workspace must be imported to your signed-in account.",
          unauthorized: true,
        });
        return;
      }

      const [sumRes, polRes, actRes] = await Promise.all([
        fetchTreasurySummary(serverId),
        includePolicies
          ? apiRequest<{ active: FinancialPolicyRecord | null; versions: FinancialPolicyRecord[] }>(
              `/api/workspaces/${serverId}/policies`
            )
          : Promise.resolve(null),
        includeActivity ? fetchWorkspaceActivity(serverId) : Promise.resolve(null),
      ]);
      if (cancelled) return;

      if ("error" in sumRes) {
        setLoaded({
          key: fetchKey,
          serverId,
          summary: null,
          policyVersions: [],
          activity: null,
          error: sumRes.error.message,
          unauthorized: sumRes.error.code === "unauthorized" || sumRes.error.code === "forbidden",
        });
        return;
      }

      let finalSummary = sumRes.data;
      if (
        finalSummary.calculationInputs.observationStatus === "unavailable" &&
        !autoRefreshedIds.has(serverId)
      ) {
        autoRefreshedIds.add(serverId);
        const refRes = await refreshTreasuryBalances(serverId);
        if (!cancelled && "data" in refRes) {
          finalSummary = refRes.data.summary;
        }
      }
      if (cancelled) return;

      setLoaded({
        key: fetchKey,
        serverId,
        summary: finalSummary,
        policyVersions: polRes && "data" in polRes ? polRes.data.versions : [finalSummary.policy],
        activity: actRes && "data" in actRes ? actRes.data : null,
        error: null,
      });
    })();

    return () => {
      cancelled = true;
    };
  }, [fetchKey, includeActivity, includePolicies, userId, workspace]);

  const activeLoaded = fetchKey && loaded?.key === fetchKey ? loaded : null;

  const reload = useCallback(async () => {
    if (!workspace || workspace.mode !== "wallet" || !userId || !fetchKey) return;
    await loadForKey(workspace, userId, fetchKey, false);
  }, [fetchKey, loadForKey, userId, workspace]);

  const refreshBalances = useCallback(async (): Promise<string | null> => {
    if (!workspace || workspace.mode !== "wallet" || !userId || !fetchKey) return null;
    const serverId = activeLoaded?.serverId ?? (await resolveServerWorkspaceId(workspace, userId));
    if (!serverId) return "Workspace not authorized for authenticated user.";
    setIsRefreshing(true);
    try {
      const res = await refreshTreasuryBalances(serverId);
      if ("error" in res) return res.error.message;
      setLoaded((prev) => ({
        key: fetchKey,
        serverId,
        summary: res.data.summary,
        policyVersions: prev?.key === fetchKey ? prev.policyVersions : [res.data.summary.policy],
        activity: prev?.key === fetchKey ? prev.activity : null,
        error: null,
      }));
      if (includeActivity || includePolicies) {
        await loadForKey(workspace, userId, fetchKey, false);
      }
      if (res.data.snapshotsRecorded === 0 && res.data.observationErrors.length > 0) {
        return res.data.observationErrors[0];
      }
      return null;
    } finally {
      setIsRefreshing(false);
    }
  }, [activeLoaded?.serverId, fetchKey, includeActivity, includePolicies, loadForKey, userId, workspace]);

  return useMemo(() => {
    if (!isGenuine || !workspace) {
      return {
        isGenuine: false,
        status: "idle",
        isRefreshing: false,
        serverId: null,
        error: null,
        workspace: workspace ?? null,
        summary: null,
        objectives: [],
        obligations: [],
        policyVersions: [],
        policyHistory: [],
        activity: null,
        hederaInspection: null,
        unichainInspection: null,
        refreshBalances,
        reload,
      };
    }

    if (auth.status === "loading") {
      return {
        isGenuine: true,
        status: "loading",
        isRefreshing: false,
        serverId: null,
        error: null,
        workspace,
        summary: null,
        objectives: [],
        obligations: [],
        policyVersions: [],
        policyHistory: [],
        activity: null,
        hederaInspection: null,
        unichainInspection: null,
        refreshBalances,
        reload,
      };
    }

    if (!userId) {
      return {
        isGenuine: true,
        status: "unauthorized",
        isRefreshing: false,
        serverId: null,
        error: auth.message ?? "Sign in required to load persisted workspace data.",
        workspace,
        summary: null,
        objectives: [],
        obligations: [],
        policyVersions: [],
        policyHistory: [],
        activity: null,
        hederaInspection: null,
        unichainInspection: null,
        refreshBalances,
        reload,
      };
    }

    if (!activeLoaded) {
      return {
        isGenuine: true,
        status: "loading",
        isRefreshing,
        serverId: null,
        error: null,
        workspace,
        summary: null,
        objectives: [],
        obligations: [],
        policyVersions: [],
        policyHistory: [],
        activity: null,
        hederaInspection: null,
        unichainInspection: null,
        refreshBalances,
        reload,
      };
    }

    if (!activeLoaded.summary) {
      return {
        isGenuine: true,
        status: activeLoaded.unauthorized ? "unauthorized" : "error",
        isRefreshing,
        serverId: activeLoaded.serverId,
        error: activeLoaded.error ?? "Unable to load persisted treasury state.",
        workspace,
        summary: null,
        objectives: [],
        obligations: [],
        policyVersions: [],
        policyHistory: [],
        activity: null,
        hederaInspection: null,
        unichainInspection: null,
        refreshBalances,
        reload,
      };
    }

    const sum = activeLoaded.summary;
    const syncedWorkspace = toWorkspaceFromSummary(workspace, sum);
    const policyVersions = activeLoaded.policyVersions.length
      ? activeLoaded.policyVersions
      : [sum.policy];

    return {
      isGenuine: true,
      status: "ready",
      isRefreshing,
      serverId: activeLoaded.serverId,
      error: null,
      workspace: {
        ...syncedWorkspace,
        policy: policyRecordToPolicy(policyVersions[0]),
      },
      summary: sum,
      objectives: sum.objectives.map((o) => toStoredObjective(syncedWorkspace, o)),
      obligations: sum.obligations.map((o) => toStoredObligation(syncedWorkspace, o)),
      policyVersions,
      policyHistory: toPolicyHistoryFromVersions(syncedWorkspace, policyVersions),
      activity: activeLoaded.activity,
      hederaInspection: toHederaInspectionFromSummary(sum),
      unichainInspection: toUnichainInspectionFromSummary(sum),
      refreshBalances,
      reload,
    };
  }, [
    activeLoaded,
    auth.message,
    auth.status,
    isGenuine,
    isRefreshing,
    refreshBalances,
    reload,
    userId,
    workspace,
  ]);
}
