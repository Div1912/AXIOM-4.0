import { timingSafeEqual } from "node:crypto";
import { fail, ok, route } from "@/lib/server/api";
import { readServerConfig } from "@/lib/server/config";
import { getDb } from "@/lib/server/db";
import { runSweep } from "@/lib/server/monitoring";

export const maxDuration = 60;

/** Internal background sweep, invoked by Supabase Cron (pg_net) with `Authorization: Bearer $CRON_SECRET`. */
export const POST = route(async (req: Request) => {
  const secret = readServerConfig().cron.secret;
  const given = Buffer.from(req.headers.get("authorization") ?? "");
  const expected = Buffer.from(`Bearer ${secret}`);
  if (!secret || given.length !== expected.length || !timingSafeEqual(given, expected)) return fail("unauthorized", "Unauthorized.");
  const db = getDb();
  if (!db) return fail("unavailable", "Database is not configured.");
  const body = (await req.json().catch(() => null)) as { dispatchId?: unknown } | null;
  const dispatchId = typeof body?.dispatchId === "string" && /^[0-9a-f-]{36}$/.test(body.dispatchId) ? body.dispatchId : null;
  return ok(await runSweep(db, dispatchId));
}, { sameOrigin: false });
