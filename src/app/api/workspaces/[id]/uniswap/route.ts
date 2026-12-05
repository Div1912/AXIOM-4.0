import { UNICHAIN_PROTOCOL_CONTRACTS } from "@/lib/networks";
import { jsonBody, ok, route } from "@/lib/server/api";
import { requireUser } from "@/lib/server/auth";
import { ALL_MEMBERS, StoreError, WRITERS, requireRole, transaction } from "@/lib/server/db";
import {
  assertUnichainEnvironment,
  getAllowlistedUnichainTokens,
  inspectUnichainTokenAccess,
  quoteUnichainSwap,
  unichainCapabilities,
  unichainEnvironmentFromWorkspace,
} from "@/lib/server/uniswap";

type Ctx = RouteContext<"/api/workspaces/[id]/uniswap">;
const str = (v: unknown) => (typeof v === "string" ? v : undefined);

/** Workspace member read: live Unichain capabilities and optional owner token/Permit2 allowance inspection. */
export const GET = route(async (req: Request, ctx: Ctx) => {
  const { db, userId } = await requireUser(req);
  const { id } = await ctx.params;
  const ws = await transaction(db, userId, (tx) => requireRole(tx, userId, id, ALL_MEMBERS));

  const sp = new URL(req.url).searchParams;
  const requestedEnv = sp.get("environment");
  const env = requestedEnv ? assertUnichainEnvironment(requestedEnv) : unichainEnvironmentFromWorkspace(ws.environment);
  if ((env === "unichain-mainnet") !== (ws.environment === "mainnet")) {
    throw new StoreError("invalid", `Unichain environment ${env} does not match workspace environment ${ws.environment}.`);
  }

  const owner = sp.get("owner")?.trim() || null;
  const token = sp.get("token")?.trim() || null;
  const capabilities = await unichainCapabilities(env);
  const contracts = UNICHAIN_PROTOCOL_CONTRACTS[env];

  if (!owner) {
    return ok({
      environment: env,
      chainId: contracts.chainId,
      contracts,
      allowlistedTokens: getAllowlistedUnichainTokens(env),
      capabilities,
    });
  }

  if (token) {
    const single = await inspectUnichainTokenAccess(env, owner, token);
    return ok({
      environment: env,
      chainId: contracts.chainId,
      contracts,
      allowlistedTokens: getAllowlistedUnichainTokens(env),
      capabilities,
      tokenAccess: single,
      tokenAccessList: [single],
    });
  }

  const allowlisted = getAllowlistedUnichainTokens(env);
  const list = await Promise.all(allowlisted.map((t) => inspectUnichainTokenAccess(env, owner, t.address)));
  return ok({
    environment: env,
    chainId: contracts.chainId,
    contracts,
    allowlistedTokens: allowlisted,
    capabilities,
    tokenAccess: list.find((item) => item.symbol === "USDC") ?? list[0] ?? null,
    tokenAccessList: list,
  });
});

/** Workspace writer quote: queries Uniswap Trading API (if configured) + live V3 QuoterV2 & V4 StateView on Unichain. */
export const POST = route(async (req: Request, ctx: Ctx) => {
  const { db, userId } = await requireUser(req);
  const { id } = await ctx.params;
  const body = await jsonBody(req, 4096);

  const ws = await transaction(db, userId, (tx) => requireRole(tx, userId, id, WRITERS));
  const rawEnv = str(body.environment);
  const env = rawEnv ? assertUnichainEnvironment(rawEnv) : unichainEnvironmentFromWorkspace(ws.environment);
  if ((env === "unichain-mainnet") !== (ws.environment === "mainnet")) {
    throw new StoreError("invalid", `Unichain environment ${env} does not match workspace environment ${ws.environment}.`);
  }

  const quote = await quoteUnichainSwap({
    environment: env,
    tokenIn: str(body.tokenIn) ?? "",
    tokenOut: str(body.tokenOut) ?? "",
    amountIn: str(body.amountIn),
    amountOut: str(body.amountOut),
    slippageBps: typeof body.slippageBps === "number" ? body.slippageBps : -1,
    sender: str(body.sender) ?? "",
    recipient: str(body.recipient),
  });

  return ok(quote);
});
