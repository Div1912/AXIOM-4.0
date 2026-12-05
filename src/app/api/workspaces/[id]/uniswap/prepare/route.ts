import { jsonBody, ok, route } from "@/lib/server/api";
import { requireUser } from "@/lib/server/auth";
import { StoreError, WRITERS, requireRole, transaction } from "@/lib/server/db";
import {
  assertUnichainEnvironment,
  prepareUniswapSwap,
  unichainEnvironmentFromWorkspace,
  verifyUniswapReceipt,
} from "@/lib/server/uniswap";

type Ctx = RouteContext<"/api/workspaces/[id]/uniswap/prepare">;
const str = (v: unknown) => (typeof v === "string" ? v : undefined);

/**
 * Workspace writer POST:
 * - action === "verify": verifies live Unichain txHash receipt & Transfer/Swap logs via verifyUniswapReceipt.
 * - default / action === "prepare": runs policy checks + fresh re-quote + bounded approval & SwapRouter02 calldata.
 */
export const POST = route(async (req: Request, ctx: Ctx) => {
  const { db, userId } = await requireUser(req);
  const { id } = await ctx.params;
  const body = await jsonBody(req, 8192);

  const ws = await transaction(db, userId, (tx) => requireRole(tx, userId, id, WRITERS));
  const rawEnv = str(body.environment);
  const env = rawEnv ? assertUnichainEnvironment(rawEnv) : unichainEnvironmentFromWorkspace(ws.environment);

  const action = str(body.action) ?? "prepare";
  if (action === "verify") {
    return ok(
      await verifyUniswapReceipt(db, userId, id, {
        preparedId: str(body.preparedId),
        txHash: str(body.txHash) ?? "",
        environment: env,
        expectedRecipient: str(body.expectedRecipient),
      })
    );
  }

  if (action !== "prepare") {
    throw new StoreError("invalid", "Unsupported action; expected 'prepare' or 'verify'.");
  }

  const approvalMode = str(body.approvalMode);
  if (approvalMode !== undefined && approvalMode !== "erc20" && approvalMode !== "permit2") {
    throw new StoreError("invalid", "approvalMode must be 'erc20' or 'permit2'.");
  }

  return ok(
    await prepareUniswapSwap(db, userId, id, {
      environment: env,
      tokenIn: str(body.tokenIn) ?? "",
      tokenOut: str(body.tokenOut) ?? "",
      amountIn: str(body.amountIn),
      amountOut: str(body.amountOut),
      slippageBps: typeof body.slippageBps === "number" ? body.slippageBps : -1,
      sender: str(body.sender) ?? "",
      recipient: str(body.recipient),
      objectiveId: str(body.objectiveId),
      walletId: str(body.walletId),
      approvalMode,
      deadlineSeconds: typeof body.deadlineSeconds === "number" ? body.deadlineSeconds : undefined,
    })
  );
});
