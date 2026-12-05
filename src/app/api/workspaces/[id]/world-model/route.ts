import { jsonBody, ok, route } from "@/lib/server/api";
import { requireUser } from "@/lib/server/auth";
import { StoreError } from "@/lib/server/db";
import { calibrateAdaptiveWorldModel, getAdaptiveModelSnapshot, getDecisionCalibrationLineage } from "@/lib/server/world-adaptive";
import { registerEvidenceDependency } from "@/lib/server/world-evidence";
import {
  buildUnifiedFinancialWorldModel,
  runFinancialScenarioDemonstration,
} from "@/lib/server/world-model";
import { buildFinancialStateSnapshot } from "@/lib/server/world-state";
import type { CalibrationMetricKind } from "@/types/world-model";

type Ctx = RouteContext<"/api/workspaces/[id]/world-model">;

const optStr = (v: unknown): string | undefined => (typeof v === "string" && v.trim() ? v.trim() : undefined);

/** Unified Financial World Model snapshot, calibration lineage, and scenario demonstration endpoint. */
export const GET = route(async (req: Request, ctx: Ctx) => {
  const { db, userId } = await requireUser(req);
  const { id } = await ctx.params;
  const sp = new URL(req.url).searchParams;

  const lineageSnapshotId = optStr(sp.get("snapshotId"));
  if (lineageSnapshotId) {
    return ok(await getDecisionCalibrationLineage(db, userId, id, lineageSnapshotId));
  }

  const demoScenario = sp.get("demoScenario") === "1";
  if (demoScenario) {
    return ok(await runFinancialScenarioDemonstration(db, userId, id));
  }

  const objectiveId = optStr(sp.get("objectiveId"));
  const includeLiquidity = sp.get("liquidity") !== "0";
  const persistSnapshot = sp.get("persist") === "1";
  const useCache = sp.get("cache") === "1";

  const { snapshot } = await buildUnifiedFinancialWorldModel(db, userId, id, {
    objectiveId,
    includeLiquidity,
    persistSnapshot,
    useCache,
  });

  return ok(snapshot);
});

/** Triggers explicit snapshot persistence, adaptive model calibration, dependency registration, or scenario demo. */
export const POST = route(async (req: Request, ctx: Ctx) => {
  const { db, userId } = await requireUser(req);
  const { id } = await ctx.params;
  const body = await jsonBody(req, 16_384);
  const action = optStr(body.action);

  if (action === "snapshot") {
    const { snapshot } = await buildUnifiedFinancialWorldModel(db, userId, id, {
      objectiveId: optStr(body.objectiveId),
      includeLiquidity: body.includeLiquidity !== false,
      persistSnapshot: true,
      syncEvidenceInvalidations: body.syncEvidenceInvalidations === true,
    });
    return ok(snapshot);
  }

  if (action === "state_only") {
    return ok(
      await buildFinancialStateSnapshot(db, userId, id, {
        objectiveId: optStr(body.objectiveId),
        persistSnapshot: body.persistSnapshot === true,
      })
    );
  }

  if (action === "calibrate") {
    const metricKinds = Array.isArray(body.metricKinds)
      ? (body.metricKinds.filter((v): v is CalibrationMetricKind => typeof v === "string") as CalibrationMetricKind[])
      : undefined;
    return ok(
      await calibrateAdaptiveWorldModel(db, userId, id, {
        metricKinds,
        minRequiredSamples: typeof body.minRequiredSamples === "number" ? body.minRequiredSamples : undefined,
        recencyHalfLifeHours: typeof body.recencyHalfLifeHours === "number" ? body.recencyHalfLifeHours : undefined,
      })
    );
  }

  if (action === "adaptive_status") {
    return ok(await getAdaptiveModelSnapshot(db, userId, id));
  }

  if (action === "register_dependency") {
    const evidenceId = optStr(body.evidenceId);
    const dependentId = optStr(body.dependentId);
    const dependentType = body.dependentType;
    if (
      !evidenceId ||
      !dependentId ||
      (dependentType !== "objective" &&
        dependentType !== "strategy" &&
        dependentType !== "agent_run" &&
        dependentType !== "world_snapshot")
    ) {
      throw new StoreError("invalid", "evidenceId, dependentId, and valid dependentType are required.");
    }
    return ok(await registerEvidenceDependency(db, userId, id, { evidenceId, dependentType, dependentId }));
  }

  if (action === "demonstrate") {
    return ok(
      await runFinancialScenarioDemonstration(db, userId, id, {
        liveNetworkProbes: body.liveNetworkProbes !== false,
        deadlineHorizonSeconds:
          typeof body.deadlineHorizonSeconds === "number" && body.deadlineHorizonSeconds > 0
            ? body.deadlineHorizonSeconds
            : undefined,
      })
    );
  }

  throw new StoreError(
    "invalid",
    "World model action must be 'snapshot', 'state_only', 'calibrate', 'adaptive_status', 'register_dependency', or 'demonstrate'."
  );
});
