import { jsonBody, ok, route } from "@/lib/server/api";
import { requireUser } from "@/lib/server/auth";
import { StoreError } from "@/lib/server/db";
import { ensTrustService } from "@/lib/server/ens";
import { executeApprovedX402Payment, getX402Payment } from "@/lib/server/x402";

type Ctx = RouteContext<"/api/workspaces/[id]/x402/[paymentId]">;

/** Retrieves a single x402 intelligence payment challenge or settled record with linked evidence. */
export const GET = route(async (req: Request, ctx: Ctx) => {
  const { db, userId } = await requireUser(req);
  const { id, paymentId } = await ctx.params;
  return ok(await getX402Payment(db, userId, id, paymentId));
});

/** Approves and settles, rejects, or reconciles an x402 payment challenge. */
export const PATCH = route(async (req: Request, ctx: Ctx) => {
  const { db, userId } = await requireUser(req);
  const { id, paymentId } = await ctx.params;
  const b = await jsonBody(req, 32_768);

  const action = b.action;
  if (action !== "approve_and_settle" && action !== "reject" && action !== "reconcile") {
    throw new StoreError("invalid", "action must be 'approve_and_settle', 'reject', or 'reconcile'.");
  }

  const signedPaymentHeader = typeof b.signedPaymentHeader === "string" ? b.signedPaymentHeader : undefined;

  return ok(
    await executeApprovedX402Payment(
      db,
      userId,
      id,
      paymentId,
      {
        action,
        signedPaymentHeader,
      },
      { ensTrust: ensTrustService }
    )
  );
});
