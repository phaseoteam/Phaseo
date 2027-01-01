// "Confirm it's you" from the browser: send and check an emailed code, or check an
// authenticator-app code, for a purchase the risk score asked about (lib/server/purchaseRisk) or
// for a sensitive action chosen in Security settings. Also the settings themselves, and the
// browser record for the device history the score reads.
import { reportSignInSignal } from "@/lib/server/signInSignal";
import { createServerFn } from "@tanstack/react-start";
import { serverAction, serverMutation, StepUpRequiredError } from "@/lib/serverFn/actionMiddleware";
import { createClient } from "@/utils/supabase/server";
import { createAdminClient } from "@/utils/supabase/admin";
import { getCurrentRequest } from "@/lib/start/request-context";
import { getWorkspaceIdFromCookie } from "@/utils/workspaceCookie";
import { emailConfirms, generateStepUpCode, sessionIdFromClaims, stepUpCodeHash, totpConfirms } from "@/lib/server/stepUp/stepUp";
import { authenticatorConfirms, isStepUpAction, normaliseStepUpActions, type StepUpAction, type StepUpRefusalAction } from "@/lib/stepUp/stepUpActions";
import { sendStepUpEmail } from "@/lib/server/stepUp/stepUpEmail";
import { hashDeviceId, readRequestRiskContext } from "@/lib/server/purchaseRisk/requestContext";
import { accountSessionsEnabled } from "@/lib/flags";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const CODE = /^[0-9]{6}$/;

export type StepUpSendResult = { status: "sent"; challengeId: string } | { status: "wait" | "rate_limited" | "unavailable" };
export type StepUpVerifyResult = { status: "ok" | "wrong" | "too_many" | "expired" | "unavailable" };

async function currentSession() {
	const supabase = await createClient();
	const { data: { user } } = await supabase.auth.getUser();
	if (!user?.id) throw new Error("Unauthorized");
	const { data } = await supabase.auth.getClaims();
	const sessionId = sessionIdFromClaims((data?.claims ?? null) as Record<string, unknown> | null);
	return { supabase, user, sessionId };
}

/** Emails a code for the purchase behind this assessment (same person, session, workspace and amount). */
export const sendPurchaseStepUpCode = createServerFn({ method: "POST" })
	.middleware([serverAction])
	.validator((input: { assessmentId: string; workspaceId: string; amountCents: number }) => input)
	.handler(async ({ data }): Promise<StepUpSendResult> => {
		if (!UUID.test(String(data.assessmentId)) || !UUID.test(String(data.workspaceId)) || !Number.isInteger(data.amountCents)) {
			return { status: "unavailable" };
		}
		const { user, sessionId } = await currentSession();
		if (!sessionId || !user.email) return { status: "unavailable" };
		const admin = createAdminClient();
		const { data: assessment } = await admin.rpc("purchase_risk_confirm", {
			p_assessment_id: data.assessmentId,
			p_user_id: user.id,
			p_session_id: sessionId,
			p_workspace_id: data.workspaceId,
			p_amount_cents: data.amountCents,
			p_method: null,
		});
		const row = assessment as { outcome?: string; methods?: string[] | null } | null;
		// Accounts with an authenticator app confirm with it, never by email.
		if (!row || row.outcome !== "step_up_required" || row.methods?.includes("totp")) return { status: "unavailable" };

		const code = generateStepUpCode();
		const { data: started, error } = await admin.rpc("step_up_email_start", {
			p_user_id: user.id,
			p_session_id: sessionId,
			p_purpose: "purchase",
			p_assessment_id: data.assessmentId,
			p_code_hash: await stepUpCodeHash(sessionId, code),
		});
		if (error || !started) return { status: "unavailable" };
		const result = started as { status: string; challenge_id?: string };
		if (result.status === "wait" || result.status === "rate_limited") return { status: result.status };
		if (result.status !== "ok" || !result.challenge_id) return { status: "unavailable" };
		const sent = await sendStepUpEmail({
			to: user.email,
			code,
			amountCents: data.amountCents,
			idempotencyKey: `step-up:${result.challenge_id}`,
		});
		return sent ? { status: "sent", challengeId: result.challenge_id } : { status: "unavailable" };
	});

export const verifyPurchaseStepUpCode = createServerFn({ method: "POST" })
	.middleware([serverAction])
	.validator((input: { challengeId: string; code: string }) => input)
	.handler(async ({ data }): Promise<StepUpVerifyResult> => {
		const code = String(data.code ?? "").trim();
		if (!UUID.test(String(data.challengeId)) || !CODE.test(code)) return { status: "wrong" };
		const { user, sessionId } = await currentSession();
		if (!sessionId) return { status: "unavailable" };
		const { data: status, error } = await createAdminClient().rpc("step_up_email_verify", {
			p_user_id: user.id,
			p_session_id: sessionId,
			p_challenge_id: data.challengeId,
			p_code_hash: await stepUpCodeHash(sessionId, code),
		});
		if (error) return { status: "unavailable" };
		return status === "ok" || status === "wrong" || status === "too_many" || status === "expired" ? { status } : { status: "unavailable" };
	});

/**
 * Checks an authenticator-app code with Supabase Auth. Success refreshes the session cookies
 * with a token whose sign-in methods include this verification, which the retried purchase reads.
 */
export const verifyStepUpAuthenticatorCode = createServerFn({ method: "POST" })
	.middleware([serverAction])
	.validator((input: { code: string }) => input)
	.handler(async ({ data }): Promise<StepUpVerifyResult> => {
		const code = String(data.code ?? "").trim();
		if (!CODE.test(code)) return { status: "wrong" };
		const { supabase } = await currentSession();
		const { data: factors } = await supabase.auth.mfa.listFactors();
		const factor = factors?.totp?.find((candidate) => candidate.status === "verified");
		if (!factor) return { status: "unavailable" };
		const { data: challenge, error: challengeError } = await supabase.auth.mfa.challenge({ factorId: factor.id });
		if (challengeError || !challenge) {
			const status = (challengeError as { status?: number } | null)?.status;
			return { status: status === 429 ? "too_many" : "unavailable" };
		}
		const { error } = await supabase.auth.mfa.verify({ factorId: factor.id, challengeId: challenge.id, code });
		if (!error) return { status: "ok" };
		const status = (error as { status?: number }).status;
		if (status === 429) return { status: "too_many" };
		return { status: status && status < 500 ? "wrong" : "unavailable" };
	});

/** Cloudflare's city for the request IP, for the Sessions page (approximate, like the country). */
function requestCity(request: Request | null): string | null {
	const city = (request as (Request & { cf?: { city?: unknown } }) | null)?.cf?.city;
	return typeof city === "string" && city.trim() ? city.trim().slice(0, 80) : null;
}

/**
 * Records this browser for the account's device history and for the signed-in session it is using
 * (the Sessions page), and queues a "new sign-in" email for a browser the account has never used.
 * Without the Statsig gate account_sessions it only records the device history, as before. The
 * browser calls it every 10 minutes with the gate, and once a day without.
 */
export const recordDeviceSeen = createServerFn({ method: "POST" })
	.middleware([serverAction])
	.validator((input: { deviceId: string; timeZone?: string | null }) => input)
	.handler(async ({ data }) => {
		const supabase = await createClient();
		const { data: { user } } = await supabase.auth.getUser();
		if (!user?.id) return { ok: false };
		const request = getCurrentRequest() ?? null;
		const context = readRequestRiskContext(request, { deviceId: data.deviceId, timeZone: data.timeZone });
		if (!context.deviceId) return { ok: false };
		const deviceHash = await hashDeviceId(context.deviceId);
		const { data: claims } = await supabase.auth.getClaims();
		const sessionId = sessionIdFromClaims((claims?.claims ?? null) as Record<string, unknown> | null);
		const sessions = sessionId !== null && await accountSessionsEnabled();
		const admin = createAdminClient();
		const { data: result, error } = sessions
			? await admin.rpc("session_device_seen", {
				p_user_id: user.id,
				p_session_id: sessionId,
				p_device_hash: deviceHash,
				p_ua_family: context.uaFamily,
				p_ip_country: context.ipCountry,
				p_city: requestCity(request),
				p_time_zone: context.browserTimeZone,
			})
			: await admin.rpc("account_device_seen", {
				p_user_id: user.id,
				p_device_hash: deviceHash,
				p_ua_family: context.uaFamily,
				p_ip_country: context.ipCountry,
				p_time_zone: context.browserTimeZone,
			});
		if (sessions && !error && (result as { new_device?: boolean } | null)?.new_device === true) {
			await reportSignInSignal("device", user.id);
		}
		return { ok: !error };
	});

/** Confirms with the authenticator app (one set up, none added in the last day), not by email. */
async function hasVerifiedTotp(supabase: Awaited<ReturnType<typeof createClient>>): Promise<boolean> {
	const { data } = await supabase.auth.mfa.listFactors();
	return authenticatorConfirms(data?.totp);
}

/** Emails a code that lets this session do the sensitive actions in Security settings for 10 minutes. */
export const sendActionStepUpCode = createServerFn({ method: "POST" })
	.middleware([serverAction])
	.validator((input: { action: string }) => input)
	.handler(async ({ data }): Promise<StepUpSendResult> => {
		const action: StepUpRefusalAction = isStepUpAction(data.action) || data.action === "auto_top_up" ? data.action : "settings";
		const { supabase, user, sessionId } = await currentSession();
		if (!sessionId || !user.email) return { status: "unavailable" };
		// Accounts with an authenticator app confirm with it, never by email.
		if (await hasVerifiedTotp(supabase)) return { status: "unavailable" };
		const code = generateStepUpCode();
		const { data: started, error } = await createAdminClient().rpc("step_up_email_start", {
			p_user_id: user.id,
			p_session_id: sessionId,
			p_purpose: "action",
			p_assessment_id: null,
			p_code_hash: await stepUpCodeHash(sessionId, code),
		});
		if (error || !started) return { status: "unavailable" };
		const result = started as { status: string; challenge_id?: string };
		if (result.status === "wait" || result.status === "rate_limited") return { status: result.status };
		if (result.status !== "ok" || !result.challenge_id) return { status: "unavailable" };
		const sent = await sendStepUpEmail({
			to: user.email,
			code,
			amountCents: null,
			action,
			idempotencyKey: `step-up:${result.challenge_id}`,
		});
		return sent ? { status: "sent", challengeId: result.challenge_id } : { status: "unavailable" };
	});

/** Checks an emailed code (for a purchase or an action: the code knows which). */
export const verifyStepUpEmailCode = verifyPurchaseStepUpCode;

export type StepUpSettings = {
	/** The person's own choices. */
	personal: StepUpAction[];
	/** The workspace owner's policy: on for every member, whatever their own choices. */
	workspace: StepUpAction[];
	isOwner: boolean;
	hasTotp: boolean;
	/** The workspace the policy belongs to (the active one). */
	workspaceId: string | null;
};

async function activeWorkspaceId(): Promise<string | null> {
	const value = await getWorkspaceIdFromCookie().catch(() => null);
	return UUID.test(String(value ?? "")) ? String(value) : null;
}

export const getStepUpSettings = createServerFn({ method: "POST" })
	.middleware([serverAction])
	.handler(async (): Promise<StepUpSettings> => {
		const { supabase, user } = await currentSession();
		const workspaceId = await activeWorkspaceId();
		const [{ data: settings, error }, hasTotp] = await Promise.all([
			createAdminClient().rpc("step_up_settings_get", { p_user_id: user.id, p_workspace_id: workspaceId }),
			hasVerifiedTotp(supabase),
		]);
		if (error) throw new Error("step_up_settings_unavailable");
		const value = (settings ?? {}) as { personal?: unknown; workspace?: unknown; is_owner?: unknown };
		return {
			personal: normaliseStepUpActions(value.personal),
			workspace: normaliseStepUpActions(value.workspace),
			isOwner: value.is_owner === true,
			hasTotp,
			workspaceId,
		};
	});

/**
 * Turning a protection off is itself protected: someone else in the session could otherwise
 * switch it off first. Asks for a confirmation from the last 10 minutes when anything is removed.
 */
async function requireConfirmationToRemove(removed: StepUpAction[]) {
	if (!removed.length) return;
	const { supabase, user, sessionId } = await currentSession();
	const { data } = await supabase.auth.getClaims();
	const claims = (data?.claims ?? null) as Record<string, unknown> | null;
	const hasTotp = await hasVerifiedTotp(supabase);
	if (hasTotp && totpConfirms(claims, { since: null, assessmentId: null })) return;
	if (!hasTotp && sessionId && await emailConfirms({ userId: user.id, sessionId, assessmentId: null, purpose: "action" })) return;
	throw new StepUpRequiredError({ action: "settings", methods: [hasTotp ? "totp" : "email"] });
}

export const saveStepUpSettings = createServerFn({ method: "POST" })
	.middleware([serverMutation])
	.validator((input: { actions: string[] }) => input)
	.handler(async ({ data }) => {
		const { user } = await currentSession();
		const actions = normaliseStepUpActions(data.actions);
		const admin = createAdminClient();
		const { data: current } = await admin.rpc("step_up_settings_get", { p_user_id: user.id, p_workspace_id: null });
		const before = normaliseStepUpActions((current as { personal?: unknown } | null)?.personal);
		await requireConfirmationToRemove(before.filter((action) => !actions.includes(action)));
		const { error } = await admin.rpc("step_up_settings_set", { p_user_id: user.id, p_actions: actions });
		if (error) throw new Error("step_up_settings_save_failed");
		return { personal: actions };
	});

export const saveWorkspaceStepUpPolicy = createServerFn({ method: "POST" })
	.middleware([serverMutation])
	.validator((input: { actions: string[] }) => input)
	.handler(async ({ data }) => {
		const workspaceId = await activeWorkspaceId();
		if (!workspaceId) throw new Error("Missing workspace id");
		const { user } = await currentSession();
		const actions = normaliseStepUpActions(data.actions);
		const admin = createAdminClient();
		const { data: current } = await admin.rpc("step_up_settings_get", { p_user_id: user.id, p_workspace_id: workspaceId });
		const value = (current ?? {}) as { workspace?: unknown; is_owner?: unknown };
		if (value.is_owner !== true) throw new Error("Only the workspace owner can change this");
		const before = normaliseStepUpActions(value.workspace);
		await requireConfirmationToRemove(before.filter((action) => !actions.includes(action)));
		const { error } = await admin.rpc("step_up_policy_set", { p_user_id: user.id, p_workspace_id: workspaceId, p_actions: actions });
		if (error) throw new Error("step_up_policy_save_failed");
		return { workspace: actions };
	});
