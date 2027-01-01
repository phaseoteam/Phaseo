// The Sessions page: the browsers signed in to this account (Supabase sessions, with the browser
// phaseo.app recorded for each in private.session_devices), and signing out of one or all others.
// CLI, desktop and app sign-ins are grants from Phaseo's OAuth server; they are counted here and
// managed under Connected Apps.
import { createServerFn } from "@tanstack/react-start";
import { serverAction } from "@/lib/serverFn/actionMiddleware";
import { createClient } from "@/utils/supabase/server";
import { createAdminClient } from "@/utils/supabase/admin";
import { sessionIdFromClaims } from "@/lib/server/stepUp/stepUp";
import { accountSessionsEnabled } from "@/lib/flags";

export type AccountSession = {
	id: string;
	current: boolean;
	createdAt: string;
	lastActiveAt: string | null;
	browser: string | null;
	os: string | null;
	country: string | null;
	city: string | null;
	twoFactor: boolean;
};

export type AccountSessions = { sessions: AccountSession[]; connectedApps: number };

type SessionRow = {
	id: string;
	created_at: string;
	last_active_at: string | null;
	aal: string | null;
	ua_family: string | null;
	country: string | null;
	city: string | null;
};

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** "Chrome/Windows" as recorded by userAgentFamily, split for display; "Other" is unknown. */
export function splitUaFamily(value: string | null): { browser: string | null; os: string | null } {
	const [browser, os] = String(value ?? "").split("/");
	const known = (part: string | undefined) => (part && part !== "Other" ? part : null);
	return { browser: known(browser), os: known(os) };
}

export function toAccountSessions(rows: SessionRow[], currentSessionId: string | null): AccountSession[] {
	const sessions = rows.map((row) => ({
		id: row.id,
		current: row.id === currentSessionId,
		createdAt: row.created_at,
		lastActiveAt: row.last_active_at,
		...splitUaFamily(row.ua_family),
		country: row.country,
		city: row.city,
		twoFactor: row.aal === "aal2",
	}));
	// This device first, then the most recently active.
	return sessions.sort((a, b) => Number(b.current) - Number(a.current));
}

async function signedInSession() {
	if (!(await accountSessionsEnabled())) throw new Error("Sessions aren't available yet");
	const supabase = await createClient();
	// getUser asks Supabase Auth, which also checks that this session still exists.
	const { data: { user } } = await supabase.auth.getUser();
	if (!user?.id) throw new Error("Not authenticated");
	const { data } = await supabase.auth.getClaims();
	const sessionId = sessionIdFromClaims((data?.claims ?? null) as Record<string, unknown> | null);
	if (!sessionId) throw new Error("Not authenticated");
	return { supabase, user, sessionId };
}

export const listAccountSessions = createServerFn({ method: "POST" })
	.middleware([serverAction])
	.handler(async (): Promise<AccountSessions> => {
		const { user, sessionId } = await signedInSession();
		const admin = createAdminClient();
		const [list, apps] = await Promise.all([
			admin.rpc("list_user_sessions", { p_user_id: user.id }),
			admin.from("oauth_authorizations").select("id", { count: "exact", head: true }).eq("user_id", user.id).is("revoked_at", null),
		]);
		if (list.error) throw new Error("Could not load your devices");
		return {
			sessions: toAccountSessions((Array.isArray(list.data) ? list.data : []) as SessionRow[], sessionId),
			connectedApps: apps.error ? 0 : (apps.count ?? 0),
		};
	});

/** Signs out of one other browser. The one in use signs out from the account menu instead. */
export const signOutAccountSession = createServerFn({ method: "POST" })
	.middleware([serverAction])
	.validator((input: { sessionId: string }) => input)
	.handler(async ({ data }) => {
		if (!UUID.test(String(data.sessionId ?? ""))) throw new Error("Unknown session");
		const { user, sessionId } = await signedInSession();
		if (data.sessionId === sessionId) throw new Error("Use Sign out to end this session");
		const { data: count, error } = await createAdminClient().rpc("revoke_user_sessions", {
			p_user_id: user.id,
			p_keep_session_id: sessionId,
			p_session_id: data.sessionId,
		});
		if (error) throw new Error("Could not sign out of that device");
		return { signedOut: Number(count ?? 0) };
	});

/** Signs out of every other browser. CLI, desktop and app sign-ins stay (Connected Apps). */
export const signOutOtherAccountSessions = createServerFn({ method: "POST" })
	.middleware([serverAction])
	.handler(async () => {
		const { user, sessionId } = await signedInSession();
		const { data: count, error } = await createAdminClient().rpc("revoke_user_sessions", {
			p_user_id: user.id,
			p_keep_session_id: sessionId,
		});
		if (error) throw new Error("Could not sign out of your other devices");
		return { signedOut: Number(count ?? 0) };
	});
