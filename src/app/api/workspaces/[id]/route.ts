import { jsonBody, ok, route } from "@/lib/server/api";
import { requireUser } from "@/lib/server/auth";
import { getWorkspace, updateWorkspace } from "@/lib/server/store";
import type { DisplayCurrency, SettlementAsset } from "@/types/onboarding";

/** One workspace with the caller's role; 403 for non-members. */
export const GET = route(async (req: Request, ctx: RouteContext<"/api/workspaces/[id]">) => {
  const { db, userId } = await requireUser(req);
  return ok(await getWorkspace(db, userId, (await ctx.params).id));
});

/** Updates workspace name, default settlement asset, or display currency (owner only). */
export const PATCH = route(async (req: Request, ctx: RouteContext<"/api/workspaces/[id]">) => {
  const { db, userId } = await requireUser(req);
  const body = await jsonBody(req);
  return ok(
    await updateWorkspace(db, userId, (await ctx.params).id, {
      name: typeof body.name === "string" ? body.name : undefined,
      settlementAsset:
        body.settlementAsset === "USDC" || body.settlementAsset === "HBAR"
          ? (body.settlementAsset as SettlementAsset)
          : undefined,
      displayCurrency:
        body.displayCurrency === "USD" || body.displayCurrency === "EUR" || body.displayCurrency === "GBP"
          ? (body.displayCurrency as DisplayCurrency)
          : undefined,
    })
  );
});
