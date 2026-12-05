import { jsonBody, ok, route } from "@/lib/server/api";
import { requireUser } from "@/lib/server/auth";
import { MAX_PROVIDER_RESPONSE_BYTES } from "@/lib/server/contracts";
import { StoreError } from "@/lib/server/db";
import {
  getProviderWithEvidence,
  recordVerifiedProviderEvidence,
  refreshProviderEnsById,
  setProviderAuthorization,
  verifyProviderEvidencePreview,
  type SetProviderAuthorizationInput,
} from "@/lib/server/ens";
import type { SignedEvidenceEnvelope } from "@/types/finance";

type Ctx = RouteContext<"/api/workspaces/[id]/providers/[providerId]">;

const ALLOWED_STATUSES = ["authorized", "untrusted", "revoked", "restricted", "pending"] as const;

export const GET = route(async (req: Request, ctx: Ctx) => {
  const { db, userId } = await requireUser(req);
  const { id, providerId } = await ctx.params;
  return ok(await getProviderWithEvidence(db, userId, id, providerId));
});

export const PATCH = route(async (req: Request, ctx: Ctx) => {
  const { db, userId } = await requireUser(req);
  const { id, providerId } = await ctx.params;
  const body = await jsonBody(req);

  if (body.status !== undefined) {
    if (
      typeof body.status !== "string" ||
      !(ALLOWED_STATUSES as readonly string[]).includes(body.status)
    ) {
      throw new StoreError(
        "invalid",
        "status must be one of authorized, untrusted, revoked, restricted, or pending."
      );
    }
  }

  const shouldRefresh = body.refresh === true;
  const hasAuthPatch =
    body.status !== undefined ||
    body.maxPriceUsdc !== undefined ||
    body.authorizationScope !== undefined;

  if (!shouldRefresh && !hasAuthPatch) {
    throw new StoreError(
      "invalid",
      "Provide refresh: true or authorization/price fields to update."
    );
  }

  let refreshedProvider = null;
  if (shouldRefresh) {
    refreshedProvider = await refreshProviderEnsById(db, userId, id, providerId);
  }

  if (!hasAuthPatch && refreshedProvider) {
    return ok({ provider: refreshedProvider, invalidation: null });
  }

  const result = await setProviderAuthorization(db, userId, id, providerId, {
    status: body.status as SetProviderAuthorizationInput["status"],
    maxPriceUsdc:
      body.maxPriceUsdc !== undefined ? (body.maxPriceUsdc as string) : undefined,
    authorizationScope:
      typeof body.authorizationScope === "string"
        ? body.authorizationScope
        : undefined,
    reason: typeof body.reason === "string" ? body.reason : undefined,
  });

  return ok(result);
});

export const POST = route(async (req: Request, ctx: Ctx) => {
  const { db, userId } = await requireUser(req);
  const { id, providerId } = await ctx.params;
  const body = await jsonBody(req, MAX_PROVIDER_RESPONSE_BYTES);

  const rawEnvelope = body.envelope !== undefined ? body.envelope : body;
  if (!rawEnvelope || typeof rawEnvelope !== "object" || Array.isArray(rawEnvelope)) {
    throw new StoreError("invalid", "Signed evidence envelope object is required.");
  }

  const envelope = rawEnvelope as SignedEvidenceEnvelope;
  const persist = body.persist === true;

  if (persist) {
    const evidence = await recordVerifiedProviderEvidence(db, userId, id, {
      providerId,
      objectiveId: typeof body.objectiveId === "string" ? body.objectiveId : undefined,
      costUsdc: body.costUsdc !== undefined ? (body.costUsdc as string) : undefined,
      paymentRef: typeof body.paymentRef === "string" ? body.paymentRef : undefined,
      envelope,
    });
    return ok({ valid: true, persisted: true, evidence });
  }

  const verification = await verifyProviderEvidencePreview(
    db,
    userId,
    id,
    providerId,
    envelope
  );
  return ok({ ...verification, persisted: false });
});
