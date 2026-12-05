import { jsonBody, ok, route } from "@/lib/server/api";
import { requireUser } from "@/lib/server/auth";
import { readServerConfig } from "@/lib/server/config";
import { StoreError } from "@/lib/server/db";
import { ensTrustService } from "@/lib/server/ens";
import {
  DEFAULT_X402_FACILITATOR_URL,
  listX402Payments,
  probeAndChallengeX402,
  queryFacilitatorSupported,
} from "@/lib/server/x402";

type Ctx = RouteContext<"/api/workspaces/[id]/x402">;

const optStr = (v: unknown): string | undefined => (typeof v === "string" && v.trim() ? v.trim() : undefined);

/** Lists x402 intelligence payments, remaining intelligence budget, and live facilitator `/supported` capabilities. */
export const GET = route(async (req: Request, ctx: Ctx) => {
  const { db, userId } = await requireUser(req);
  const { id } = await ctx.params;

  const listing = await listX402Payments(db, userId, id);
  const configuredFacilitator = readServerConfig().x402.facilitatorUrl ?? DEFAULT_X402_FACILITATOR_URL;

  let facilitator:
    | ({ status: "available" } & Awaited<ReturnType<typeof queryFacilitatorSupported>>)
    | { status: "unavailable"; facilitatorUrl: string; error: string };

  try {
    const supported = await queryFacilitatorSupported(configuredFacilitator, { timeoutMs: 5_000 });
    facilitator = { status: "available", ...supported };
  } catch (err) {
    facilitator = {
      status: "unavailable",
      facilitatorUrl: configuredFacilitator,
      error: err instanceof StoreError ? err.message : "Unable to reach x402 facilitator.",
    };
  }

  return ok({ ...listing, facilitator });
});

/** Probes an authorized, ENS-verified intelligence provider endpoint and creates an awaiting-approval x402 challenge. */
export const POST = route(async (req: Request, ctx: Ctx) => {
  const { db, userId } = await requireUser(req);
  const { id } = await ctx.params;
  const b = await jsonBody(req, 4_096);

  const providerId = optStr(b.providerId);
  if (!providerId) {
    throw new StoreError("invalid", "providerId is required.");
  }

  return ok(
    await probeAndChallengeX402(
      db,
      userId,
      id,
      {
        providerId,
        objectiveId: optStr(b.objectiveId),
        resourcePath: optStr(b.resourcePath),
        evsiExpectedValueUsdc: optStr(b.evsiExpectedValueUsdc),
      },
      { ensTrust: ensTrustService }
    )
  );
});
