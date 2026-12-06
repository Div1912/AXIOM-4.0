import { connection } from "next/server";
import { ok, route } from "@/lib/server/api";
import { readServerConfig } from "@/lib/server/config";

/**
 * Exposes public Supabase Auth config (URL + publishable key only; never secret keys) so client bundles built
 * before environment variables were populated can still initialize Supabase Auth cleanly or surface exact missing keys.
 */
export const GET = route(async () => {
  await connection();
  const cfg = readServerConfig();
  const url = cfg.auth.url ?? null;
  const rawKey = cfg.auth.publishableKey ?? null;
  const publishableKey = rawKey && !rawKey.startsWith("sb_secret_") ? rawKey : null;
  const missingVars: string[] = [];
  if (!url) missingVars.push("NEXT_PUBLIC_SUPABASE_URL");
  if (!publishableKey) missingVars.push("NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY");

  return ok({
    configured: Boolean(url && publishableKey),
    url,
    publishableKey,
    missingVars,
    databaseConfigured: Boolean(cfg.database.url),
    walletConnectConfigured: Boolean(process.env.NEXT_PUBLIC_WALLETCONNECT_PROJECT_ID?.trim()),
  });
});
