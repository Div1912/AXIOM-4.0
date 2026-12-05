import { jsonBody, ok, route } from "@/lib/server/api";
import { requireUser } from "@/lib/server/auth";
import {
  advanceOrVerifyCrossChainTransfer,
  getCrossChainTransfer,
  type AdvanceCrossChainTransferInput,
} from "@/lib/server/cross-chain";
import { StoreError } from "@/lib/server/db";

type Ctx = RouteContext<"/api/workspaces/[id]/cross-chain/[transferId]">;

const optStr = (v: unknown) => (typeof v === "string" && v.trim() ? v.trim() : undefined);
const VALID_ACTIONS: NonNullable<AdvanceCrossChainTransferInput["action"]>[] = [
  "submit_source",
  "verify_bridge",
  "recover_destination_swap",
  "mark_uncertain",
  "cancel",
];

/** Fetches a single workspace cross-chain transfer record. */
export const GET = route(async (req: Request, ctx: Ctx) => {
  const { db, userId } = await requireUser(req);
  const { id, transferId } = await ctx.params;
  return ok(await getCrossChainTransfer(db, userId, id, transferId));
});

/** Advances, verifies, or recovers a cross-chain transfer through its deterministic state machine. */
export const PATCH = route(async (req: Request, ctx: Ctx) => {
  const { db, userId } = await requireUser(req);
  const { id, transferId } = await ctx.params;
  const body = await jsonBody(req, 8192);
  const rawAction = optStr(body.action);
  if (
    rawAction !== undefined &&
    !VALID_ACTIONS.includes(rawAction as NonNullable<AdvanceCrossChainTransferInput["action"]>)
  ) {
    throw new StoreError("invalid", "Unsupported cross-chain transfer action.");
  }

  return ok(
    await advanceOrVerifyCrossChainTransfer(db, userId, id, transferId, {
      action: rawAction as AdvanceCrossChainTransferInput["action"],
      sourceTxHash: optStr(body.sourceTxHash),
      bridgeGuid: optStr(body.bridgeGuid),
      destinationTxHash: optStr(body.destinationTxHash),
      reason: optStr(body.reason),
      arrivedAmount: optStr(body.arrivedAmount),
      destinationSwapFailed:
        typeof body.destinationSwapFailed === "boolean" ? body.destinationSwapFailed : undefined,
      destinationSwapError: optStr(body.destinationSwapError),
    })
  );
});
