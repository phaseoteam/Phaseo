// "Confirm it's you" from the browser: send and check an emailed code, or check an
// authenticator-app code, for a purchase the risk score asked about (lib/server/purchaseRisk).
// Also records the browser for the device history the score reads.
import { createServerFn } from "@tanstack/react-start";
import { serverAction } from "@/lib/serverFn/actionMiddleware";
import { createClient } from "@/utils/supabase/server";
import { createAdminClient } from "@/utils/supabase/admin";
import { getCurrentRequest } from "@/lib/start/request-context";
import { generateStepUpCode, sessionIdFromClaims, stepUpCodeHash } from "@/lib/server/stepUp/stepUp";
import { sendStepUpEmail } from "@/lib/server/stepUp/stepUpEmail";
import { hashDeviceId, readRequestRiskContext } from "@/lib/server/purchaseRisk/requestContext";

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

/** Records this browser for the account's device history. The browser calls it at most once a day. */
export const recordDeviceSeen = createServerFn({ method: "POST" })
	.middleware([serverAction])
	.validator((input: { deviceId: string; timeZone?: string | null }) => input)
	.handler(async ({ data }) => {
		const supabase = await createClient();
		const { data: { user } } = await supabase.auth.getUser();
		if (!user?.id) return { ok: false };
		const context = readRequestRiskContext(getCurrentRequest() ?? null, { deviceId: data.deviceId, timeZone: data.timeZone });
		if (!context.deviceId) return { ok: false };
		const { error } = await createAdminClient().rpc("account_device_seen", {
			p_user_id: user.id,
			p_device_hash: await hashDeviceId(context.deviceId),
			p_ua_family: context.uaFamily,
			p_ip_country: context.ipCountry,
			p_time_zone: context.browserTimeZone,
		});
		return { ok: !error };
	});
