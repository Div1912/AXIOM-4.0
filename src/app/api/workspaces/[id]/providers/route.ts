import { jsonBody, ok, route } from "@/lib/server/api";
import { requireUser } from "@/lib/server/auth";
import { StoreError } from "@/lib/server/db";
import {
  ENS_STANDARDS_NOTE,
  listProviders,
  registerOrRefreshProvider,
  resolveProviderEns,
} from "@/lib/server/ens";

type Ctx = RouteContext<"/api/workspaces/[id]/providers">;

export const GET = route(async (req: Request, ctx: Ctx) => {
  const { db, userId } = await requireUser(req);
  const { id } = await ctx.params;
  const providers = await listProviders(db, userId, id);
  return ok({ providers, standardsNote: ENS_STANDARDS_NOTE });
});

export const POST = route(async (req: Request, ctx: Ctx) => {
  const { db, userId } = await requireUser(req);
  const { id } = await ctx.params;
  const body = await jsonBody(req);

  const ensName = typeof body.ensName === "string" ? body.ensName : "";
  if (!ensName.trim()) {
    throw new StoreError("invalid", "ensName is required.");
  }

  if (body.previewOnly === true) {
    const resolution = await resolveProviderEns(ensName);
    return ok({ preview: true, resolution });
  }

  const endpointRaw =
    typeof body.endpoint === "string"
      ? body.endpoint
      : typeof body.supportedEndpoint === "string"
        ? body.supportedEndpoint
        : undefined;

  const probeLive =
    body.refresh === true ? true : body.probeLive === false ? false : true;

  return ok(
    await registerOrRefreshProvider(db, userId, id, {
      ensName,
      serviceCategory:
        typeof body.serviceCategory === "string" ? body.serviceCategory : undefined,
      endpoint: endpointRaw,
      authorizationScope:
        typeof body.authorizationScope === "string"
          ? body.authorizationScope
          : undefined,
      maxPriceUsdc:
        body.maxPriceUsdc !== undefined ? (body.maxPriceUsdc as string) : undefined,
      paymentNetwork:
        body.paymentNetwork === null || typeof body.paymentNetwork === "string"
          ? (body.paymentNetwork as string | null)
          : undefined,
      probeLive,
    })
  );
});
