import "server-only";
import { cookies } from "next/headers";
import { createServerClient } from "@supabase/ssr";
import { readServerConfig } from "@/lib/server/config";
import { StoreError, getDb } from "@/lib/server/db";
import { ensureUser } from "@/lib/server/store";
import { AUTH_COOKIE_OPTIONS } from "@/lib/supabase";

export async function serverSupabase() {
  const { url, publishableKey } = readServerConfig().auth;
  if (!url || !publishableKey) throw new StoreError("unavailable", "Authentication is not configured.");
  const store = await cookies();
  return createServerClient(url, publishableKey, {
    cookieOptions: AUTH_COOKIE_OPTIONS,
    cookies: {
      getAll: () => store.getAll(),
      setAll: (list) => {
        try {
          list.forEach(({ name, value, options }) => store.set(name, value, options));
        } catch {
          // Ignore cookie writes when running outside mutable header context
        }
      },
    },
  });
}

type Supabase = Awaited<ReturnType<typeof serverSupabase>>;
export interface Identity {
  id: string;
  email: string | null;
  provider: string | null;
}

export function identityFromUser(
  u: { id: string; email?: string | null; is_anonymous?: boolean; email_confirmed_at?: string | null; app_metadata?: Record<string, unknown> } | null | undefined
): Identity | null {
  if (!u || u.is_anonymous) return null;
  const provider = typeof u.app_metadata?.provider === "string" ? u.app_metadata.provider : null;
  if ((provider === "email" || (Boolean(u.email) && provider !== "web3")) && !u.email_confirmed_at) {
    return null;
  }
  return { id: u.id, email: u.email ?? null, provider };
}

/**
 * Validates the active session against the Supabase Auth server (getUser) for both reads and writes,
 * so signed-out or revoked sessions cannot access or modify records. getSession is never trusted.
 */
async function verifiedIdentity(supabase: Supabase): Promise<Identity | null> {
  try {
    const { data, error } = await supabase.auth.getUser();
    return error ? null : identityFromUser(data.user);
  } catch {
    throw new StoreError("unavailable", "Authentication service could not be reached; check NEXT_PUBLIC_SUPABASE_URL.");
  }
}

/** Every protected route starts here: identity comes only from the verified session, never from the request body. */
export async function requireUser(_req: Request) {
  void _req;
  const identity = await verifiedIdentity(await serverSupabase());
  if (!identity) throw new StoreError("unauthorized", "Sign in to continue.");
  const db = getDb();
  if (!db) throw new StoreError("unavailable", "Database is not configured.");
  return { db, identity, userId: await ensureUser(db, `supabase:${identity.id}`) };
}
