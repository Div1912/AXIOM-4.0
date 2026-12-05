import { timingSafeEqual } from "node:crypto";
import { fail, ok, route } from "@/lib/server/api";
import { processDueTasks } from "@/lib/server/agent";
import { readServerConfig } from "@/lib/server/config";
import { getDb } from "@/lib/server/db";

/** Internal sweep for a scheduler (Vercel Cron sends `Authorization: Bearer $CRON_SECRET`). Never callable by browsers. */
export const GET = route(async (req: Request) => {
  const secret = readServerConfig().cron.secret;
  const given = Buffer.from(req.headers.get("authorization") ?? "");
  const expected = Buffer.from(`Bearer ${secret}`);
  if (!secret || given.length !== expected.length || !timingSafeEqual(given, expected)) return fail("unauthorized", "Unauthorized.");
  const db = getDb();
  if (!db) return fail("unavailable", "Database is not configured.");
  return ok(await processDueTasks(db));
});
