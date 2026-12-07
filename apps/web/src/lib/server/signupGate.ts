// Email-and-password sign-ups only go through phaseo.app's sign-up form. The form passes a
// Cloudflare Turnstile token; once it checks out, the server issues a short-lived pass for the
// address (public.issue_signup_intent). Supabase Auth's before-user-created hook
// (public.hook_before_user_created) refuses an email sign-up without one, so a script calling
// the public Auth API directly can't create accounts.
import { createAdminClient } from "@/utils/supabase/admin";
import { getPhaseoEnv } from "@/lib/deployEnv";

const SITEVERIFY_URL = "https://challenges.cloudflare.com/turnstile/v0/siteverify";

export type TurnstileCheck = { ok: true; skipped: boolean } | { ok: false; reason: string };

type FetchLike = (input: string, init: RequestInit) => Promise<Response>;

/**
 * Checks a Turnstile token. Without TURNSTILE_SECRET_KEY the check is skipped only in local
 * development; a deployed Worker missing the secret refuses every sign-up instead of letting
 * scripts through (getPhaseoEnv treats an unset environment as production).
 */
export async function verifyTurnstileToken(
	token: string | null | undefined,
	remoteIp: string | null,
	options: { secret?: string; fetcher?: FetchLike; development?: boolean } = {},
): Promise<TurnstileCheck> {
	const secret = options.secret ?? process.env.TURNSTILE_SECRET_KEY;
	if (!secret) {
		const development = options.development ?? getPhaseoEnv() === "development";
		return development ? { ok: true, skipped: true } : { ok: false, reason: "turnstile-not-configured" };
	}
	const response = String(token ?? "").trim();
	if (!response || response.length > 2048) return { ok: false, reason: "missing-input-response" };

	const body = new URLSearchParams({ secret, response });
	if (remoteIp) body.set("remoteip", remoteIp);
	try {
		const result = await (options.fetcher ?? fetch)(SITEVERIFY_URL, {
			method: "POST",
			headers: { "Content-Type": "application/x-www-form-urlencoded" },
			body,
			signal: AbortSignal.timeout(8000),
		});
		const data = (await result.json().catch(() => null)) as { success?: unknown; "error-codes"?: unknown } | null;
		if (data?.success === true) return { ok: true, skipped: false };
		const codes = Array.isArray(data?.["error-codes"]) ? data["error-codes"].map(String).join(",") : `http-${result.status}`;
		return { ok: false, reason: codes || "rejected" };
	} catch (error) {
		return { ok: false, reason: error instanceof Error ? error.name : "siteverify-failed" };
	}
}

/** Records the pass the before-user-created hook needs for this address. */
export async function issueSignupIntent(email: string): Promise<void> {
	const { error } = await createAdminClient().rpc("issue_signup_intent", { p_email: email });
	if (error) throw new Error(`issue_signup_intent failed: ${error.message}`);
}
