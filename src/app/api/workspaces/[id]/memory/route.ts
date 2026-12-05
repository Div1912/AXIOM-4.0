import { ok, route } from "@/lib/server/api";
import { requireUser } from "@/lib/server/auth";
import { StoreError } from "@/lib/server/db";
import { moduleMemory, queryFinancialMemory, type MemoryQuery } from "@/lib/server/memory";

export const GET = route(async (req: Request, ctx: RouteContext<"/api/workspaces/[id]/memory">) => {
  const { db, userId } = await requireUser(req);
  const sp = new URL(req.url).searchParams;
  const list = (name: string) => sp.get(name)?.split(",").filter(Boolean);
  let match: Record<string, unknown> | undefined;
  try {
    match = sp.get("match") ? JSON.parse(sp.get("match") as string) : undefined;
  } catch {
    match = [] as never;
  }
  if (match !== undefined && (match === null || typeof match !== "object" || Array.isArray(match))) {
    throw new StoreError("invalid", "match must be a JSON object.");
  }
  const q = {
    kinds: list("kind"), classifications: list("classification"), environment: sp.get("environment") ?? undefined,
    network: sp.get("network") ?? undefined, assetId: sp.get("asset") ?? undefined, objectiveId: sp.get("objective") ?? undefined,
    from: sp.get("from") ?? undefined, to: sp.get("to") ?? undefined, match, limit: Number(sp.get("limit")) || undefined,
    cursor: sp.get("cursor") ?? undefined,
  } as MemoryQuery;
  const id = (await ctx.params).id;
  const moduleId = sp.get("module");
  return ok(await (moduleId ? moduleMemory(db, userId, id, moduleId, q) : queryFinancialMemory(db, userId, id, q)));
});
