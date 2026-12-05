import { jsonBody, ok, route } from "@/lib/server/api";
import { requireUser } from "@/lib/server/auth";
import { StoreError } from "@/lib/server/db";
import { createPolicyVersion, listPolicyVersions } from "@/lib/server/store";
import type { FinancialPolicy } from "@/types/onboarding";

export const GET = route(async (req: Request, ctx: RouteContext<"/api/workspaces/[id]/policies">) => {
  const { db, userId } = await requireUser(req);
  const versions = await listPolicyVersions(db, userId, (await ctx.params).id);
  return ok({ active: versions[0] ?? null, versions });
});

export const POST = route(async (req: Request, ctx: RouteContext<"/api/workspaces/[id]/policies">) => {
  const { db, userId } = await requireUser(req);
  const body = await jsonBody(req);
  const policy = (body.policy ?? body) as FinancialPolicy;
  if (!policy || typeof policy !== "object" || Array.isArray(policy)) {
    throw new StoreError("invalid", "Financial policy payload is required.");
  }
  return ok(await createPolicyVersion(db, userId, (await ctx.params).id, policy, { recordEvent: true, validate: true }));
});
