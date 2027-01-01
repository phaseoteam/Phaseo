// Runs before every credit purchase from phaseo.app (saved card and Checkout): scores it, logs
// the assessment, and says whether "Confirm it's you" is needed first. A purchase retried after
// confirming passes back the assessment id, so it is judged against the same assessment.
import { createAdminClient } from "@/utils/supabase/admin";
import type { createClient } from "@/utils/supabase/server";
import { confirmedStepUp, sessionIdFromClaims, type StepUpMethod, type StepUpRequirement } from "@/lib/server/stepUp/stepUp";
import { hashDeviceId, readRequestRiskContext, type ClientRiskSignals } from "./requestContext";
import { scorePurchaseRisk, type KnownDevice, type PurchaseRiskFeatures, type RiskBand } from "./score";

type SupabaseServerClient = Awaited<ReturnType<typeof createClient>>;

export type PurchaseFlow = "saved_card" | "checkout";

export type PurchaseStepUpRequired = {
	error: "step_up_required";
	assessment_id: string;
	methods: StepUpMethod[];
	/** "purchase": this purchase needs its own confirmation; "session": a recent one would have done. */
	scope: "purchase" | "session";
};

export type PurchaseHeld = { error: "purchase_held"; message: string };

export type PurchaseCheckUnavailable = { error: "purchase_check_unavailable"; message: string };

export type PurchaseAssessment =
	| { ok: true; assessmentId: string | null }
	| { ok: false; status: 403; body: PurchaseStepUpRequired | PurchaseHeld }
	| { ok: false; status: 503; body: PurchaseCheckUnavailable };

export const PURCHASE_CHECK_UNAVAILABLE_MESSAGE = "We couldn't check this purchase just now, so you haven't been charged. Try again in a moment.";

export const PURCHASE_HELD_MESSAGE =
	"We paused this purchase to keep your account safe, because your sign-in details changed recently. Contact support@phaseo.app and we'll help you finish it.";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

type RawFeatures = {
	account_created_at: string | null;
	email_change_requested_at: string | null;
	recovery_completed_at: string | null;
	has_totp: boolean;
	totp_created_at: string | null;
	session_created_at: string | null;
	access_added_at?: string | null;
	last_activity_before_session: string | null;
	paid_count: number;
	paid_max_cents: number | null;
	paid_median_cents: number | null;
	paid_at: string[];
	recent_24h_count: number;
	recent_24h_cents: number;
	display_time_zone: string | null;
	devices: Array<{ current: boolean; ua_family: string | null; ip_country: string | null; time_zone: string | null; first_seen_at: string; last_seen_at: string }>;
};

export function toFeatures(raw: RawFeatures): PurchaseRiskFeatures {
	return {
		accountCreatedAt: raw.account_created_at,
		emailChangeRequestedAt: raw.email_change_requested_at,
		recoveryCompletedAt: raw.recovery_completed_at,
		hasTotp: raw.has_totp === true,
		totpCreatedAt: raw.totp_created_at,
		sessionCreatedAt: raw.session_created_at,
		accessAddedAt: raw.access_added_at ?? null,
		lastActivityBeforeSession: raw.last_activity_before_session,
		paidCount: Number(raw.paid_count) || 0,
		paidMaxCents: raw.paid_max_cents === null ? null : Number(raw.paid_max_cents),
		paidMedianCents: raw.paid_median_cents === null ? null : Number(raw.paid_median_cents),
		paidAt: Array.isArray(raw.paid_at) ? raw.paid_at : [],
		recent24hCount: Number(raw.recent_24h_count) || 0,
		recent24hCents: Number(raw.recent_24h_cents) || 0,
		displayTimeZone: raw.display_time_zone,
		devices: (raw.devices ?? []).map((device): KnownDevice => ({
			current: device.current === true,
			uaFamily: device.ua_family,
			ipCountry: device.ip_country,
			timeZone: device.time_zone,
			firstSeenAt: device.first_seen_at,
			lastSeenAt: device.last_seen_at,
		})),
	};
}

function requirementFor(band: RiskBand, assessmentId: string, createdAt: Date): StepUpRequirement {
	return band === "confirm" ? { since: null, assessmentId: null } : { since: createdAt, assessmentId };
}

function stepUpRequired(assessmentId: string, band: RiskBand, methods: StepUpMethod[]): PurchaseAssessment {
	return {
		ok: false,
		status: 403,
		body: { error: "step_up_required", assessment_id: assessmentId, methods, scope: band === "confirm" ? "session" : "purchase" },
	};
}

async function confirmsEveryPurchase(admin: ReturnType<typeof createAdminClient>, userId: string, workspaceId: string): Promise<boolean> {
	const { data, error } = await admin.rpc("step_up_required", { p_user_id: userId, p_workspace_id: workspaceId, p_action: "purchases" });
	// Unreadable settings ask once rather than skip a check the person chose.
	if (error) {
		console.error("[purchase-risk] confirmation settings unavailable; asking", { message: error.message });
		return true;
	}
	return data === true;
}

export async function assessPurchase(args: {
	supabase: SupabaseServerClient;
	userId: string;
	workspaceId: string;
	flow: PurchaseFlow;
	amountCents: number;
	purchaseCountry: string | null;
	request: Request | null;
	clientSignals: ClientRiskSignals | null | undefined;
	cardCreatedAt: Date | null;
	/** The assessment a retried purchase was asked to confirm. */
	assessmentId?: unknown;
}): Promise<PurchaseAssessment> {
	const admin = createAdminClient();
	const { data: claimsData } = await args.supabase.auth.getClaims();
	const claims = (claimsData?.claims ?? null) as Record<string, unknown> | null;
	const sessionId = sessionIdFromClaims(claims);

	// A retry after "Confirm it's you": the same assessment decides, if it still matches.
	if (typeof args.assessmentId === "string" && UUID.test(args.assessmentId) && sessionId) {
		const { data: previous } = await admin.rpc("purchase_risk_confirm", {
			p_assessment_id: args.assessmentId,
			p_user_id: args.userId,
			p_session_id: sessionId,
			p_workspace_id: args.workspaceId,
			p_amount_cents: args.amountCents,
			p_method: null,
		});
		const row = previous as { id: string; created_at: string; band: RiskBand; outcome: string; methods: StepUpMethod[] | null } | null;
		// Only one still waiting: a confirmation pays for one purchase, so an id that already paid
		// for one is scored afresh (with the purchase count and daily spend it has added to).
		if (row && row.outcome === "step_up_required") {
			const methods = row.methods?.length ? row.methods : (["email"] as StepUpMethod[]);
			const confirmed = await confirmedStepUp({
				userId: args.userId,
				sessionId,
				claims,
				hasTotp: methods.includes("totp"),
				requirement: requirementFor(row.band, row.id, new Date(row.created_at)),
			});
			if (!confirmed) return stepUpRequired(row.id, row.band, methods);
			// Claimed once: two retries racing with the same id can't both go ahead on it.
			const { data: claimed } = await admin.rpc("purchase_risk_confirm", {
				p_assessment_id: row.id,
				p_user_id: args.userId,
				p_session_id: sessionId,
				p_workspace_id: args.workspaceId,
				p_amount_cents: args.amountCents,
				p_method: confirmed,
			});
			if (claimed) return { ok: true, assessmentId: row.id };
		}
		// Expired, already used, or not this purchase: assess it afresh.
	}

	const context = readRequestRiskContext(args.request, args.clientSignals);
	const deviceHash = context.deviceId ? await hashDeviceId(context.deviceId) : null;
	if (deviceHash) {
		const seen = await admin.rpc("account_device_seen", {
			p_user_id: args.userId,
			p_device_hash: deviceHash,
			p_ua_family: context.uaFamily,
			p_ip_country: context.ipCountry,
			p_time_zone: context.browserTimeZone,
		});
		if (seen.error) console.error("[purchase-risk] device record failed", { message: seen.error.message });
	}

	const { data: rawFeatures, error: featuresError } = await admin.rpc("purchase_risk_features", {
		p_user_id: args.userId,
		p_workspace_id: args.workspaceId,
		p_session_id: sessionId,
		p_device_hash: deviceHash,
	});
	if (featuresError || !rawFeatures) {
		// Fail closed: a purchase that can't be checked isn't charged. The person is asked to try again.
		console.error("[purchase-risk] features unavailable; purchase refused", { message: featuresError?.message });
		return { ok: false, status: 503, body: { error: "purchase_check_unavailable", message: PURCHASE_CHECK_UNAVAILABLE_MESSAGE } };
	}
	const features = toFeatures(rawFeatures as RawFeatures);
	const now = new Date();
	let result = scorePurchaseRisk(features, {
		amountCents: args.amountCents,
		now,
		purchaseCountry: args.purchaseCountry,
		ipCountry: context.ipCountry,
		ipTimeZone: context.ipTimeZone,
		browserTimeZone: context.browserTimeZone,
		uaFamily: context.uaFamily,
		automationHint: context.automationHint,
		dialogOpenMs: context.dialogOpenMs,
		cardCreatedAt: args.cardCreatedAt,
		browserSignalsMissing: !context.browserTimeZone || !context.deviceId,
	});
	if (result.band === "allow" && await confirmsEveryPurchase(admin, args.userId, args.workspaceId)) {
		// "Every purchase" in Security settings (theirs or the workspace's): at least a recent confirmation.
		result = { ...result, band: "confirm", signals: [...result.signals, { code: "confirm_every_purchase", points: 0 }] };
	}
	const methods: StepUpMethod[] = features.hasTotp ? ["totp"] : ["email"];
	const record = async (outcome: "allowed" | "step_up_required" | "held") => {
		const { data, error } = await admin.rpc("purchase_risk_record", {
			p_user_id: args.userId,
			p_workspace_id: args.workspaceId,
			p_session_id: sessionId,
			p_flow: args.flow,
			p_amount_cents: args.amountCents,
			p_score: result.score,
			p_band: result.band,
			p_signals: result.signals,
			p_context: {
				ip_country: context.ipCountry,
				ip_time_zone: context.ipTimeZone,
				browser_time_zone: context.browserTimeZone,
				ua_family: context.uaFamily,
				purchase_country: args.purchaseCountry,
				dialog_open_ms: context.dialogOpenMs,
				automation_hint: context.automationHint,
				known_device: deviceHash !== null && features.devices.some((device) => device.current),
				methods,
			},
			p_outcome: outcome,
		});
		if (error) console.error("[purchase-risk] logging the assessment failed", { message: error.message });
		return typeof data === "string" ? data : null;
	};

	if (result.band === "allow") return { ok: true, assessmentId: await record("allowed") };
	if (result.band === "hold") {
		await record("held");
		console.warn("[purchase-risk] purchase held", { workspaceId: args.workspaceId, score: result.score, signals: result.signals.map((signal) => signal.code) });
		return { ok: false, status: 403, body: { error: "purchase_held", message: PURCHASE_HELD_MESSAGE } };
	}

	const assessmentId = await record("step_up_required");
	if (!assessmentId || !sessionId) {
		// Nothing to tie a confirmation to, so it can't be confirmed: not charged; try again.
		console.error("[purchase-risk] step-up needed but no assessment or session id; refused", { hasSession: Boolean(sessionId) });
		return { ok: false, status: 503, body: { error: "purchase_check_unavailable", message: PURCHASE_CHECK_UNAVAILABLE_MESSAGE } };
	}
	// A purchase that only needs a recent confirmation goes ahead if there is one.
	if (result.band === "confirm") {
		const confirmed = await confirmedStepUp({
			userId: args.userId,
			sessionId,
			claims,
			hasTotp: features.hasTotp,
			requirement: { since: null, assessmentId: null },
		});
		if (confirmed) {
			await admin.rpc("purchase_risk_confirm", {
				p_assessment_id: assessmentId,
				p_user_id: args.userId,
				p_session_id: sessionId,
				p_workspace_id: args.workspaceId,
				p_amount_cents: args.amountCents,
				p_method: confirmed,
			});
			return { ok: true, assessmentId };
		}
	}
	return stepUpRequired(assessmentId, result.band, methods);
}
