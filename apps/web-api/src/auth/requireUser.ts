import { createClient } from "@supabase/supabase-js";
import { meteredSupabaseFetch } from "@/data/supabase";
import type { Env } from "@/env";

export type AuthenticatedUser = {
  id: string;
  email: string | null;
  createdAt: string;
  appMetadata: Record<string, unknown>;
  factors: Array<{
    id: string;
    factor_type: string;
    status: string;
    created_at?: string | null;
  }>;
  userMetadata: Record<string, unknown>;
  /** The Supabase Auth session the token belongs to (verified token claim). */
  sessionId?: string | null;
  assuranceLevel?: string | null;
  /** When this session last verified an authenticator-app code, in epoch seconds (amr claim). */
  latestTotpAt?: number | null;
};

function bearerToken(request: Request): string | null {
  const value = request.headers.get("authorization")?.trim();
  if (!value?.startsWith("Bearer ")) return null;
  const token = value.slice("Bearer ".length).trim();
  return token || null;
}

// Phaseo's own OAuth clients, as in the gateway's lib/oauth/clientIds.ts: the CLI (current and legacy IDs) and
// the desktop app.
const FIRST_PARTY_OAUTH_CLIENT_IDS = new Set(["phaseo_cli", "aistats_cli", "phaseo_desktop"]);

function tokenClaims(token: string): Record<string, unknown> | null {
  const payload = token.split(".")[1];
  if (!payload) return null;
  try {
    const base64 = payload.replace(/-/g, "+").replace(/_/g, "/").padEnd(Math.ceil(payload.length / 4) * 4, "=");
    const claims = JSON.parse(atob(base64)) as unknown;
    return claims && typeof claims === "object" ? claims as Record<string, unknown> : null;
  } catch {
    return null;
  }
}

/** The token's session id, when it is a uuid. */
export function tokenSessionId(token: string): string | null {
  const value = tokenClaims(token)?.session_id;
  return typeof value === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value) ? value : null;
}

/** The latest authenticator-app (totp) verification in the token's sign-in methods, in epoch seconds. */
export function tokenLatestTotpAt(token: string): number | null {
  const amr = tokenClaims(token)?.amr;
  if (!Array.isArray(amr)) return null;
  let latest: number | null = null;
  for (const entry of amr) {
    if (typeof entry !== "object" || entry === null) continue;
    const method = String((entry as { method?: unknown }).method ?? "").toLowerCase();
    const timestamp = (entry as { timestamp?: unknown }).timestamp;
    if (method !== "totp" || typeof timestamp !== "number" || !Number.isFinite(timestamp)) continue;
    if (latest === null || timestamp > latest) latest = timestamp;
  }
  return latest;
}

/** The session's authenticator assurance level from the access token, which getUser has already verified. */
export function tokenAssuranceLevel(token: string): string | null {
  const aal = tokenClaims(token)?.aal;
  return typeof aal === "string" ? aal : null;
}

/**
 * Whether the auth provider issued the access token to a third-party app (its OAuth server puts the app's
 * client_id in the token). Such a token is the app acting for the person, not the person signed in to
 * Phaseo. A client_id that isn't Phaseo's own app's, even an empty one, counts.
 */
export function isThirdPartyAppToken(token: string): boolean {
  const clientId = tokenClaims(token)?.client_id;
  if (clientId === undefined || clientId === null) return false;
  return !FIRST_PARTY_OAUTH_CLIENT_IDS.has(String(clientId).trim());
}

/**
 * Whether the request's bearer token was issued to an OAuth client at all, Phaseo's own CLI and desktop app
 * included: their client IDs are public, so anyone can start their sign-in. The person's own session has no
 * client_id. Read before requireUser verifies the token; a token can only use this to refuse itself.
 */
export function hasOAuthClientToken(request: Request): boolean {
  const token = bearerToken(request);
  const clientId = token ? tokenClaims(token)?.client_id : undefined;
  return clientId !== undefined && clientId !== null;
}

export async function requireUser(request: Request, env: Env): Promise<AuthenticatedUser | null> {
  const token = bearerToken(request);
  const url = (env.SUPABASE_URL ?? env.NEXT_PUBLIC_SUPABASE_URL)?.trim();
  const anonKey = (env.SUPABASE_ANON_KEY ?? env.NEXT_PUBLIC_SUPABASE_ANON_KEY)?.trim();
  if (!token || !url || !anonKey) return null;

  const supabase = createClient(url, anonKey, {
    auth: { persistSession: false, autoRefreshToken: false },
    global: { fetch: meteredSupabaseFetch },
  });
  const { data, error } = await supabase.auth.getUser(token);
  if (error || !data.user) return null;

  // Account routes act as the person, so an app that signs in with Phaseo can't use them with its token,
  // whatever it was granted. Phaseo's own apps (CLI, desktop) keep working.
  if (isThirdPartyAppToken(token)) return null;

  // An account with a verified second factor must have used it in this session. The
  // website enforces this by redirecting pages to /auth/verify-mfa, which doesn't cover
  // direct API calls, so a password-only (aal1) session is treated as signed out here.
  const hasVerifiedFactor = (data.user.factors ?? []).some((factor) => factor.status === "verified");
  if (hasVerifiedFactor && tokenAssuranceLevel(token) !== "aal2") return null;

  return {
    id: data.user.id,
    email: data.user.email ?? null,
    createdAt: data.user.created_at,
    appMetadata:
      data.user.app_metadata && typeof data.user.app_metadata === "object"
        ? data.user.app_metadata
        : {},
    factors: (data.user.factors ?? []).map((factor) => ({
      id: factor.id,
      factor_type: factor.factor_type,
      status: factor.status,
      created_at: factor.created_at ?? null,
    })),
    userMetadata:
      data.user.user_metadata && typeof data.user.user_metadata === "object"
        ? data.user.user_metadata
        : {},
    // getUser has verified the token, so its claims can be read.
    sessionId: tokenSessionId(token),
    assuranceLevel: tokenAssuranceLevel(token),
    latestTotpAt: tokenLatestTotpAt(token),
  };
}
