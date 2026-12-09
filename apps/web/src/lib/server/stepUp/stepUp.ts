// "Confirm it's you": proof, a few minutes old at most, that the person at the keyboard owns the
// account. Accounts with two-factor sign-in confirm with their authenticator app: the browser
// verifies a code with Supabase Auth, which adds a fresh "totp" entry to the session token's
// sign-in methods (amr), read here. Other accounts confirm with a 6-digit code emailed to them,
// checked by public.step_up_email_verify, which grants the session 10 minutes.
import { createAdminClient } from "@/utils/supabase/admin";

export type StepUpMethod = "totp" | "email";

/** How long a confirmation lets the session go on without asking again. */
export const STEP_UP_GRACE_SECONDS = 10 * 60;

export type StepUpRequirement = {
	/** Only a confirmation made after this moment counts (a purchase-specific confirmation). */
	since: Date | null;
	/** For an email confirmation that must belong to this purchase. */
	assessmentId: string | null;
};

type Claims = Record<string, unknown> | null | undefined;

/** The Supabase Auth session id from the access token's claims. */
export function sessionIdFromClaims(claims: Claims): string | null {
	const value = claims?.session_id;
	return typeof value === "string" && /^[0-9a-f-]{36}$/i.test(value) ? value : null;
}

/** The latest authenticator-app verification in this session, in epoch seconds. */
export function latestTotpVerification(claims: Claims): number | null {
	const amr = claims?.amr;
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

/** Did the authenticator app confirm recently enough (and, for one purchase, after it was asked)? */
export function totpConfirms(claims: Claims, requirement: StepUpRequirement, now = Date.now()): boolean {
	const latest = latestTotpVerification(claims);
	if (latest === null) return false;
	const ageSeconds = now / 1000 - latest;
	if (ageSeconds < -60 || ageSeconds > STEP_UP_GRACE_SECONDS) return false;
	// Token timestamps are whole seconds; allow for the second the requirement was made in.
	return requirement.since === null || latest >= Math.floor(requirement.since.getTime() / 1000) - 1;
}

export async function emailConfirms(args: {
	userId: string;
	sessionId: string;
	assessmentId: string | null;
	/** "purchase" (default) or "action": the sensitive actions chosen in Security settings. */
	purpose?: "purchase" | "action";
}): Promise<boolean> {
	const { data, error } = await createAdminClient().rpc("step_up_grant_active", {
		p_user_id: args.userId,
		p_session_id: args.sessionId,
		p_purpose: args.purpose ?? "purchase",
		p_assessment_id: args.assessmentId,
	});
	if (error) {
		console.error("[step-up] grant check failed", { message: error.message });
		return false;
	}
	return data === true;
}

/** Which confirmation, if any, covers this requirement. */
export async function confirmedStepUp(args: {
	userId: string;
	sessionId: string;
	claims: Claims;
	hasTotp: boolean;
	requirement: StepUpRequirement;
}): Promise<StepUpMethod | null> {
	if (totpConfirms(args.claims, args.requirement)) return "totp";
	// Accounts with an authenticator confirm with it; an emailed code would be the weaker factor.
	if (args.hasTotp) return null;
	if (await emailConfirms({ userId: args.userId, sessionId: args.sessionId, assessmentId: args.requirement.assessmentId })) return "email";
	return null;
}

export function generateStepUpCode(): string {
	const values = new Uint32Array(1);
	crypto.getRandomValues(values);
	// 4294967296 is not a multiple of 10^6; the bias (under 0.03%) doesn't matter with 5 tries.
	return String(values[0] % 1_000_000).padStart(6, "0");
}

export async function stepUpCodeHash(sessionId: string, code: string): Promise<string> {
	const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(`phaseo-step-up:${sessionId}:${code}`));
	return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
}
