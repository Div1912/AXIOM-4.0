import { jsonBody, ok, readPagination, route } from "@/lib/server/api";
import { requireUser } from "@/lib/server/auth";
import {
  createCrossChainTransfer,
  quoteCrossChainFunding,
  workspaceCrossChainOverview,
} from "@/lib/server/cross-chain";
import { StoreError } from "@/lib/server/db";
import { uniswapService } from "@/lib/server/uniswap";

type Ctx = RouteContext<"/api/workspaces/[id]/cross-chain">;

const optStr = (v: unknown) => (typeof v === "string" && v.trim() ? v.trim() : undefined);

/** Cross-chain USDT0 OFT capabilities and workspace transfers. */
export const GET = route(async (req: Request, ctx: Ctx) => {
  const { db, userId } = await requireUser(req);
  const { id } = await ctx.params;
  const { limit, offset } = readPagination(req);
  const objectiveId = optStr(new URL(req.url).searchParams.get("objectiveId"));
  return ok(await workspaceCrossChainOverview(db, userId, id, { objectiveId, limit, offset }));
});

/** Quotes or creates a tracked cross-chain transfer (Unichain -> USDT0 OFT -> Hedera SaucerSwap V2). */
export const POST = route(async (req: Request, ctx: Ctx) => {
  const { db, userId } = await requireUser(req);
  const { id } = await ctx.params;
  const body = await jsonBody(req, 8192);
  const action = optStr(body.action);

  if (action === "quote") {
    return ok(
      await quoteCrossChainFunding(
        db,
        userId,
        id,
        {
          objectiveId: optStr(body.objectiveId) ?? "",
          amountUsdt0: optStr(body.amountUsdt0),
          slippageBps: typeof body.slippageBps === "number" ? body.slippageBps : undefined,
          recipientHederaAccount: optStr(body.recipientHederaAccount),
          sourceWalletId: optStr(body.sourceWalletId),
        },
        { uniswap: uniswapService }
      )
    );
  }

  if (action === "create") {
    const sourceToken =
      body.sourceToken === "USDT0" ? "USDT0" : body.sourceToken === "USDC" ? "USDC" : undefined;
    return ok(
      await createCrossChainTransfer(
        db,
        userId,
        id,
        {
          objectiveId: optStr(body.objectiveId) ?? "",
          amountUsdt0: optStr(body.amountUsdt0),
          slippageBps: typeof body.slippageBps === "number" ? body.slippageBps : undefined,
          recipientHederaAccount: optStr(body.recipientHederaAccount),
          sourceWalletId: optStr(body.sourceWalletId),
          sourceToken,
          sourceTxHash: optStr(body.sourceTxHash),
          executionId: optStr(body.executionId),
          operationId: optStr(body.operationId),
        },
        { uniswap: uniswapService }
      )
    );
  }

  throw new StoreError("invalid", "Cross-chain action must be 'quote' or 'create'.");
});
