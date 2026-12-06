import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import { fail, ok, route } from "@/lib/server/api";
import { readServerConfig } from "@/lib/server/config";
import { getDb, transaction } from "@/lib/server/db";
import { runSweep } from "@/lib/server/monitoring";

export const maxDuration = 60;

const EXPECTED_PATH = "/api/agent/process";
const MAX_CLOCK_SKEW_SECONDS = 120;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SIG_HEX_RE = /^[0-9a-f]{64}$/;
const recentDispatches = new Map<string, number>();

function pruneAndClaimInMemory(key: string, expiresAtMs: number, nowMs: number): boolean {
  for (const [k, exp] of recentDispatches) {
    if (exp <= nowMs) recentDispatches.delete(k);
  }
  if (recentDispatches.has(key)) return false;
  if (recentDispatches.size > 1000) recentDispatches.clear();
  recentDispatches.set(key, expiresAtMs);
  return true;
}

/**
 * Internal background sweep, invoked by Supabase Cron (pg_net) with a short-lived HMAC-SHA256 signed request
 * (`X-Axiom-Dispatch-Id`, `X-Axiom-Timestamp`, `X-Axiom-Path`, `X-Axiom-Signature`). Reusable Bearer secrets are rejected.
 */
export const POST = route(async (req: Request) => {
  const secret = readServerConfig().cron.secret;
  if (!secret || secret.length < 32) return fail("unauthorized", "Unauthorized.");
  // Reject static reusable bearer headers explicitly.
  if (req.headers.get("authorization")) return fail("unauthorized", "Static bearer authorization is forbidden.");

  const dispatchHeader = req.headers.get("x-axiom-dispatch-id")?.trim() ?? "";
  const tsHeader = req.headers.get("x-axiom-timestamp")?.trim() ?? "";
  const pathHeader = req.headers.get("x-axiom-path")?.trim() ?? "";
  const sigHeader = (req.headers.get("x-axiom-signature")?.trim() ?? "").toLowerCase();

  if (!UUID_RE.test(dispatchHeader) || !/^\d+$/.test(tsHeader) || pathHeader !== EXPECTED_PATH || !SIG_HEX_RE.test(sigHeader)) {
    return fail("unauthorized", "Missing or malformed signed scheduler headers.");
  }

  const tsSec = Number(tsHeader);
  const nowSec = Math.floor(Date.now() / 1000);
  if (!Number.isSafeInteger(tsSec) || Math.abs(nowSec - tsSec) > MAX_CLOCK_SKEW_SECONDS) {
    return fail("unauthorized", "Scheduler request timestamp expired or outside skew window.");
  }

  const canonical = `v1.${tsSec}.${dispatchHeader}.${EXPECTED_PATH}`;
  const expectedSig = createHmac("sha256", secret).update(canonical, "utf8").digest("hex");
  const givenBuf = Buffer.from(sigHeader, "utf8");
  const expectedBuf = Buffer.from(expectedSig, "utf8");
  if (givenBuf.length !== expectedBuf.length || !timingSafeEqual(givenBuf, expectedBuf)) {
    return fail("unauthorized", "Invalid scheduler signature.");
  }

  const body = (await req.json().catch(() => null)) as { dispatchId?: unknown } | null;
  if (body?.dispatchId !== undefined && body.dispatchId !== null && body.dispatchId !== dispatchHeader) {
    return fail("unauthorized", "Dispatch identifier mismatch.");
  }

  const sigHash = createHash("sha256").update(sigHeader, "utf8").digest("hex");
  const expiresAtIso = new Date((tsSec + MAX_CLOCK_SKEW_SECONDS) * 1000).toISOString();
  const db = getDb();
  if (!db) {
    if (!pruneAndClaimInMemory(`${dispatchHeader}:${sigHash}`, (tsSec + MAX_CLOCK_SKEW_SECONDS) * 1000, Date.now())) {
      return fail("unauthorized", "Scheduler request replay rejected.");
    }
    return fail("unavailable", "Database is not configured.");
  }

  const recorded = (
    await transaction(db, null, async (tx) => {
      await tx.query("select set_config('axiom.scheduler_auth', 'sweep', true)");
      return (
        await tx.query<{ ok: boolean }>(
          "select axiom_private.record_verified_scheduler_dispatch($1::uuid, $2, $3::timestamptz) as ok",
          [dispatchHeader, sigHash, expiresAtIso]
        )
      ).rows[0]?.ok;
    })
  );
  if (!recorded) return fail("unauthorized", "Scheduler request replay rejected.");

  return ok(await runSweep(db, dispatchHeader));
}, { sameOrigin: false });
