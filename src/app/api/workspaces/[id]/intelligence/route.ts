import { jsonBody, ok, route } from "@/lib/server/api";
import { requireUser } from "@/lib/server/auth";
import { ALL_MEMBERS, StoreError, requireRole, requireUuid, transaction } from "@/lib/server/db";
import {
  buildPhase09BenchmarkSuite,
  evaluateObjectiveIntelligence,
  getFinancialDecision,
  listWorkspaceDecisions,
  runPhase07Demonstrations,
} from "@/lib/server/intelligence-engine";
import type { RecoveryTrigger } from "@/lib/server/intelligence-recovery";

type Ctx = RouteContext<"/api/workspaces/[id]/intelligence">;

const optStr = (v: unknown): string | undefined => (typeof v === "string" && v.trim() ? v.trim() : undefined);

/** Reads persisted FinancialDecisionRecords, single decision detail, controlled demos, or Phase 09 benchmarks. */
export const GET = route(async (req: Request, ctx: Ctx) => {
  const { db, userId } = await requireUser(req);
  const { id } = await ctx.params;
  const validWsId = requireUuid(id, "workspace");
  const sp = new URL(req.url).searchParams;

  const decisionId = optStr(sp.get("decisionId"));
  if (decisionId) {
    return ok(await getFinancialDecision(db, userId, validWsId, decisionId));
  }

  const mode = optStr(sp.get("mode"));
  if (mode === "demonstrations") {
    await transaction(db, userId, (tx) => requireRole(tx, userId, validWsId, ALL_MEMBERS));
    return ok(await runPhase07Demonstrations());
  }

  if (mode === "benchmark") {
    await transaction(db, userId, (tx) => requireRole(tx, userId, validWsId, ALL_MEMBERS));
    return ok(buildPhase09BenchmarkSuite());
  }

  const objectiveId = optStr(sp.get("objectiveId"));
  const limitRaw = sp.get("limit");
  const limit = limitRaw ? Number(limitRaw) : undefined;
  const decisions = await listWorkspaceDecisions(db, userId, validWsId, {
    objectiveId,
    limit: Number.isFinite(limit) ? limit : undefined,
  });

  return ok({ decisions, count: decisions.length });
});

/** Runs Core Intelligence Engine evaluation, objective recovery, controlled A-F demos, or benchmark export. */
export const POST = route(async (req: Request, ctx: Ctx) => {
  const { db, userId } = await requireUser(req);
  const { id } = await ctx.params;
  const validWsId = requireUuid(id, "workspace");
  const body = await jsonBody(req, 32_768);
  const action = optStr(body.action) ?? "evaluate";

  if (action === "evaluate" || action === "recover") {
    const objectiveId = optStr(body.objectiveId);
    if (!objectiveId) {
      throw new StoreError("invalid", "objectiveId is required for intelligence evaluation.");
    }
    const recoveryTriggers = Array.isArray(body.recoveryTriggers)
      ? (body.recoveryTriggers.filter((v): v is RecoveryTrigger => typeof v === "string") as RecoveryTrigger[])
      : undefined;

    const result = await evaluateObjectiveIntelligence(db, userId, validWsId, objectiveId, {
      persist: body.persist !== false,
      useLlm: body.useLlm !== false,
      acquireEvidence: body.acquireEvidence === true,
      hasSigningAuthority:
        typeof body.hasSigningAuthority === "boolean" ? body.hasSigningAuthority : undefined,
      includeRecovery: action === "recover" || body.includeRecovery === true,
      recoveryTriggers,
      maxRevisits: typeof body.maxRevisits === "number" ? body.maxRevisits : undefined,
    });

    return ok({
      decision: result.decision,
      horizon: result.horizon,
      persistedStrategyIds: result.persistedStrategyIds,
      executionPlan: result.compiledPlan?.plan ?? null,
    });
  }

  if (action === "demonstrations") {
    await transaction(db, userId, (tx) => requireRole(tx, userId, validWsId, ALL_MEMBERS));
    return ok(await runPhase07Demonstrations());
  }

  if (action === "benchmark") {
    await transaction(db, userId, (tx) => requireRole(tx, userId, validWsId, ALL_MEMBERS));
    return ok(buildPhase09BenchmarkSuite());
  }

  throw new StoreError("invalid", "Unsupported intelligence engine action.");
});
