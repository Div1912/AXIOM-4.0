import { jsonBody, ok, route } from "@/lib/server/api";
import { requireUser } from "@/lib/server/auth";
import { StoreError } from "@/lib/server/db";
import { anchorAuditRecord, verifyAnchorAgainstMirror } from "@/lib/server/hcs";

type Ctx = RouteContext<"/api/workspaces/[id]/audit/anchor">;

export const GET = route(async (req: Request, ctx: Ctx) => {
  const { db, userId } = await requireUser(req);
  const auditRecordId = new URL(req.url).searchParams.get("auditRecordId")?.trim() ?? "";
  if (!auditRecordId) {
    throw new StoreError("invalid", "auditRecordId query parameter is required.");
  }
  return ok(await verifyAnchorAgainstMirror(db, userId, (await ctx.params).id, auditRecordId));
});

export const POST = route(async (req: Request, ctx: Ctx) => {
  const { db, userId } = await requireUser(req);
  const body = await jsonBody(req, 4096);
  const auditRecordId = typeof body.auditRecordId === "string" ? body.auditRecordId.trim() : "";
  if (!auditRecordId) {
    throw new StoreError("invalid", "auditRecordId is required.");
  }
  return ok(await anchorAuditRecord(db, userId, (await ctx.params).id, auditRecordId));
});

export const PATCH = route(async (req: Request, ctx: Ctx) => {
  const { db, userId } = await requireUser(req);
  const spId = new URL(req.url).searchParams.get("auditRecordId")?.trim();
  let auditRecordId = spId ?? "";
  if (!auditRecordId) {
    const body = await jsonBody(req, 4096);
    auditRecordId = typeof body.auditRecordId === "string" ? body.auditRecordId.trim() : "";
  }
  if (!auditRecordId) {
    throw new StoreError("invalid", "auditRecordId is required.");
  }
  return ok(await verifyAnchorAgainstMirror(db, userId, (await ctx.params).id, auditRecordId));
});
