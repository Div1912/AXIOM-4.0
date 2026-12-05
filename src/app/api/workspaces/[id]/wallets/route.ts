import { jsonBody, ok, route } from "@/lib/server/api";
import { requireUser } from "@/lib/server/auth";
import { addWorkspaceWallet, listWorkspaceWallets, updateWorkspaceWallet } from "@/lib/server/store";
import type { NetworkId, WalletRecord } from "@/types/finance";

export const GET = route(async (req: Request, ctx: RouteContext<"/api/workspaces/[id]/wallets">) => {
  const { db, userId } = await requireUser(req);
  return ok(await listWorkspaceWallets(db, userId, (await ctx.params).id));
});

export const POST = route(async (req: Request, ctx: RouteContext<"/api/workspaces/[id]/wallets">) => {
  const { db, userId } = await requireUser(req);
  const body = await jsonBody(req);
  return ok(
    await addWorkspaceWallet(db, userId, (await ctx.params).id, {
      network: String(body.network ?? "") as NetworkId,
      address: String(body.address ?? ""),
      role: String(body.role ?? "") as WalletRecord["role"],
      label: typeof body.label === "string" ? body.label : undefined,
    })
  );
});

export const PATCH = route(async (req: Request, ctx: RouteContext<"/api/workspaces/[id]/wallets">) => {
  const { db, userId } = await requireUser(req);
  const body = await jsonBody(req);
  return ok(
    await updateWorkspaceWallet(db, userId, (await ctx.params).id, String(body.walletId ?? ""), {
      role: typeof body.role === "string" ? (body.role as WalletRecord["role"]) : undefined,
      label: body.label === null || typeof body.label === "string" ? (body.label as string | null) : undefined,
      disabled: typeof body.disabled === "boolean" ? body.disabled : undefined,
    })
  );
});
