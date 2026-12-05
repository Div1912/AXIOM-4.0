import { jsonBody, ok, route } from "@/lib/server/api";
import { requireUser } from "@/lib/server/auth";
import {
  inspectErc8004Registries,
  listAgentIdentities,
  registerOrVerifyAgentIdentity,
  rotateOrRevokeAgentIdentity,
} from "@/lib/server/agent-identity";
import { StoreError } from "@/lib/server/db";
import { hcsAuditService } from "@/lib/server/hcs";
import type { FinancialEnvironment } from "@/types/finance";

type Ctx = RouteContext<"/api/workspaces/[id]/agent-identity">;

export const GET = route(async (req: Request, ctx: Ctx) => {
  const { db, userId } = await requireUser(req);
  const workspaceId = (await ctx.params).id;
  const sp = new URL(req.url).searchParams;
  const rawNetwork = sp.get("network");
  const rawTokenId = sp.get("tokenId");

  const listView = await listAgentIdentities(db, userId, workspaceId);

  let ercNetwork: "mainnet" | "sepolia";
  if (rawNetwork === null || rawNetwork.trim() === "") {
    ercNetwork = listView.environment === "mainnet" ? "mainnet" : "sepolia";
  } else if (rawNetwork === "mainnet" || rawNetwork === "sepolia") {
    ercNetwork = rawNetwork;
  } else {
    throw new StoreError("invalid", "ERC-8004 network query parameter must be 'mainnet' or 'sepolia'.");
  }

  const erc8004 = await inspectErc8004Registries({
    network: ercNetwork,
    agentTokenId: rawTokenId && rawTokenId.trim() !== "" ? rawTokenId.trim() : undefined,
  });

  return ok({
    ...listView,
    erc8004,
  });
});

export const POST = route(async (req: Request, ctx: Ctx) => {
  const { db, userId } = await requireUser(req);
  const workspaceId = (await ctx.params).id;
  const body = await jsonBody(req);

  let environment: FinancialEnvironment | undefined;
  if (body.environment !== undefined) {
    if (body.environment !== "demo" && body.environment !== "testnet" && body.environment !== "mainnet") {
      throw new StoreError("invalid", "environment must be 'demo', 'testnet', or 'mainnet'.");
    }
    environment = body.environment;
  }

  let erc8004Network: "mainnet" | "sepolia" | undefined;
  if (body.erc8004Network !== undefined) {
    if (body.erc8004Network !== "mainnet" && body.erc8004Network !== "sepolia") {
      throw new StoreError("invalid", "erc8004Network must be 'mainnet' or 'sepolia'.");
    }
    erc8004Network = body.erc8004Network;
  }

  return ok(
    await registerOrVerifyAgentIdentity(db, userId, workspaceId, {
      publicKeyCommitment: typeof body.publicKeyCommitment === "string" ? body.publicKeyCommitment : "",
      profileLabel: typeof body.profileLabel === "string" ? body.profileLabel : undefined,
      environment,
      erc8004TokenId:
        typeof body.erc8004TokenId === "string" || typeof body.erc8004TokenId === "number"
          ? body.erc8004TokenId
          : undefined,
      erc8004Network,
      hcsTopicId: typeof body.hcsTopicId === "string" ? body.hcsTopicId : undefined,
      hcsService: hcsAuditService,
    })
  );
});

export const PATCH = route(async (req: Request, ctx: Ctx) => {
  const { db, userId } = await requireUser(req);
  const workspaceId = (await ctx.params).id;
  const body = await jsonBody(req);

  const identityId = typeof body.identityId === "string" ? body.identityId : "";
  if (body.action !== "rotate" && body.action !== "revoke") {
    throw new StoreError("invalid", "action must be 'rotate' or 'revoke'.");
  }

  return ok(
    await rotateOrRevokeAgentIdentity(db, userId, workspaceId, identityId, {
      action: body.action,
      newPublicKeyCommitment:
        typeof body.newPublicKeyCommitment === "string" ? body.newPublicKeyCommitment : undefined,
      reason: typeof body.reason === "string" ? body.reason : undefined,
    })
  );
});
