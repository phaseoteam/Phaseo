import { Hono } from "hono";
import { requireUser } from "@/auth/requireUser";
import { platformAdminAccess } from "@/security/adminAccess";
import { refuseIfWorkspaceRestricted } from "@/auth/restrictedWorkspace";
import { authenticatorConfirms, hasVerifiedTotp, stepUpConfirmed } from "@/auth/stepUp";
import { getAuthenticatedDataClient, getDataClient } from "@/data/supabase";
import type { Env } from "@/env";
import { PRIVATE_NO_STORE_HEADERS } from "@/http/cache";
import { encryptNotificationTarget, isNotificationEventKind, isSpendReportCadence, isSignedNotificationDestinationType, issueNotificationSigningSecret, NOTIFICATION_DESTINATION_TYPES, parseIanaTimeZone, targetPreview, validateNotificationTarget, type NotificationDestinationType } from "@/lib/notification-destinations";

const EMPTY_TIER_SUMMARY = { lastMonthCents: 0, mtdCents: 0, teamTier: "basic" as const };
const AUTO_TOP_UP_MIN_NANOS = 5_000_000_000;
const AUTO_TOP_UP_MAX_NANOS = 1_000_000_000_000_000;

export function parseLowBalanceThresholdNanos(value: unknown): number | null {
	const thresholdUsd = Number(value);
	const thresholdNanos = Math.round(thresholdUsd * 1_000_000_000);
	const hasAtMostTwoDecimalPlaces = Math.abs(thresholdUsd * 100 - Math.round(thresholdUsd * 100)) < 1e-8;
	if (!Number.isFinite(thresholdUsd) || thresholdUsd < 0 || !hasAtMostTwoDecimalPlaces || !Number.isSafeInteger(thresholdNanos)) return null;
	return thresholdNanos;
}

function nanosToCredits(value: unknown): number | null {
	const nanos = Number(value ?? 0);
	return Number.isFinite(nanos) ? nanos / 1_000_000_000 : null;
}

function cookieValue(request: Request, name: string): string | null {
	const cookieHeader = request.headers.get("cookie") ?? "";
	for (const segment of cookieHeader.split(";")) {
		const separator = segment.indexOf("=");
		if (separator < 0) continue;
		const key = segment.slice(0, separator).trim();
		if (key !== name) continue;
		const value = segment.slice(separator + 1).trim();
		try {
			return decodeURIComponent(value) || null;
		} catch {
			return value || null;
		}
	}
	return null;
}

/**
 * The signed-in member's workspace for a credits route. refuseRestricted is for the actions restricted mode
 * refuses (money in, notification destinations): they throw for a restricted workspace, and fail closed when its
 * status can't be read. Every other credits route never looks the status up.
 */
async function requireWorkspace(c: { req: { raw: Request; query: (key: string) => string | undefined }; env: Env }, options: { refuseRestricted?: boolean } = {}) {
	const user = await requireUser(c.req.raw, c.env);
	const workspaceId = c.req.query("workspaceId")?.trim()
		?? cookieValue(c.req.raw, "activeWorkspaceId")?.trim();
	if (!user || !workspaceId) return null;
	const client = getDataClient(c.env);
	const userClient = getAuthenticatedDataClient(c.env, c.req.raw);
	if (!userClient) return null;
	const { data, error } = await client
		.from("workspace_members")
		.select("workspace_id")
		.eq("workspace_id", workspaceId)
		.eq("user_id", user.id)
		.maybeSingle();
	if (error || !data) return null;
	if (options.refuseRestricted) await refuseIfWorkspaceRestricted(client, workspaceId);
	return { client, user, userClient, workspaceId };
}

export const creditsRouter = new Hono<{ Bindings: Env }>();

creditsRouter.get("/redeem-initial", async (c) => {
	const user = await requireUser(c.req.raw, c.env);
	if (!user) return c.json({ activeWorkspaceId: null, invoiceTeamIds: [], signedIn: false, teamOptions: [] }, 200, PRIVATE_NO_STORE_HEADERS);
	const client = getDataClient(c.env);
	const result = await client.from("workspace_members").select("workspace_id,teams:workspaces(id,name,billing_mode)").eq("user_id", user.id);
	if (result.error) return c.json({ error: "redeem_unavailable" }, 503, PRIVATE_NO_STORE_HEADERS);
	const teamOptions: Array<{ id: string; name: string }> = [];
	const invoiceTeamIds: string[] = [];
	for (const row of result.data ?? []) {
		const team = Array.isArray(row.teams) ? row.teams[0] : row.teams;
		const id = String(team?.id ?? row.workspace_id ?? "").trim();
		if (!id || teamOptions.some((entry) => entry.id === id)) continue;
		teamOptions.push({ id, name: String(team?.name ?? "Team").trim() || "Team" });
		if (String(team?.billing_mode ?? "wallet").toLowerCase() === "invoice") invoiceTeamIds.push(id);
	}
	const requested = String(c.req.query("workspaceId") ?? "").trim();
	if (requested && !teamOptions.some((entry) => entry.id === requested)) teamOptions.unshift({ id: requested, name: "Current Team" });
	return c.json({ activeWorkspaceId: requested || null, invoiceTeamIds, signedIn: true, teamOptions }, 200, PRIVATE_NO_STORE_HEADERS);
});

creditsRouter.get("/admin/grants", async (c) => {
	const user = await requireUser(c.req.raw, c.env);
	if (!user) return c.json({ error: "unauthorized" }, 401, PRIVATE_NO_STORE_HEADERS);
	const client = getDataClient(c.env);
	const role = await client.from("users").select("role").eq("user_id", user.id).maybeSingle();
	if (role.error) return c.json({ error: "admin_check_unavailable" }, 503, PRIVATE_NO_STORE_HEADERS);
	if (!(await platformAdminAccess(c.env, user, role.data?.role))) return c.json({ error: "forbidden" }, 403, PRIVATE_NO_STORE_HEADERS);
	const result = await client.from("credit_grants").select("id,code,amount_nanos,max_redemptions,redemptions_count,expires_at,is_active,created_at,disabled_at,note").order("created_at", { ascending: false }).limit(250);
	if (result.error) return c.json({ error: "credit_grants_unavailable" }, 503, PRIVATE_NO_STORE_HEADERS);
	return c.json({ grants: result.data ?? [] }, 200, PRIVATE_NO_STORE_HEADERS);
});

creditsRouter.post("/admin/grants", async (c) => {
	const user = await requireUser(c.req.raw, c.env);
	if (!user) return c.json({ error: "unauthorized" }, 401, PRIVATE_NO_STORE_HEADERS);
	const client = getDataClient(c.env);
	const role = await client.from("users").select("role").eq("user_id", user.id).maybeSingle();
	if (role.error) return c.json({ error: "admin_check_unavailable" }, 503, PRIVATE_NO_STORE_HEADERS);
	if (!(await platformAdminAccess(c.env, user, role.data?.role))) return c.json({ error: "forbidden" }, 403, PRIVATE_NO_STORE_HEADERS);
	const body: Record<string, unknown> = await c.req.json<Record<string, unknown>>().catch(() => ({}));
	const code = String(body.code ?? "").trim().toUpperCase();
	const amountNanos = Number(body.amount_nanos);
	const maxRedemptions = Math.trunc(Number(body.max_redemptions));
	if (!/^[A-Z0-9_-]{2,}$/.test(code) || !Number.isFinite(amountNanos) || amountNanos <= 0 || !Number.isFinite(maxRedemptions) || maxRedemptions <= 0) return c.json({ error: "invalid_grant" }, 400, PRIVATE_NO_STORE_HEADERS);
	const payload = { code, code_normalized: code, amount_nanos: Math.round(amountNanos), max_redemptions: maxRedemptions, expires_at: body.expires_at ?? null, is_active: true, created_by: user.id, note: body.note ?? null };
	const inserted = await client.from("credit_grants").insert(payload);
	if (!inserted.error) return c.json({ ok: true }, 200, PRIVATE_NO_STORE_HEADERS);
	if (String(inserted.error.code ?? "") !== "23505") return c.json({ error: "credit_grant_write_failed" }, 503, PRIVATE_NO_STORE_HEADERS);
	const existing = await client.from("credit_grants").select("id,is_active").eq("code_normalized", code).maybeSingle();
	if (existing.error || !existing.data) return c.json({ error: "credit_grant_exists" }, 409, PRIVATE_NO_STORE_HEADERS);
	if (existing.data.is_active) return c.json({ error: "credit_grant_active" }, 409, PRIVATE_NO_STORE_HEADERS);
	const history = await client.from("credit_grant_redemptions").select("id", { count: "exact", head: true }).eq("grant_id", existing.data.id);
	if (history.error) return c.json({ error: "credit_grant_write_failed" }, 503, PRIVATE_NO_STORE_HEADERS);
	if ((history.count ?? 0) > 0) return c.json({ error: "credit_grant_has_history" }, 409, PRIVATE_NO_STORE_HEADERS);
	const reactivated = await client.from("credit_grants").update({ ...payload, redemptions_count: 0, disabled_at: null }).eq("id", existing.data.id);
	if (reactivated.error) return c.json({ error: "credit_grant_write_failed" }, 503, PRIVATE_NO_STORE_HEADERS);
	return c.json({ ok: true }, 200, PRIVATE_NO_STORE_HEADERS);
});

creditsRouter.put("/admin/grants/:grantId", async (c) => {
	const user = await requireUser(c.req.raw, c.env);
	if (!user) return c.json({ error: "unauthorized" }, 401, PRIVATE_NO_STORE_HEADERS);
	const client = getDataClient(c.env);
	const role = await client.from("users").select("role").eq("user_id", user.id).maybeSingle();
	if (role.error || !(await platformAdminAccess(c.env, user, role.data?.role))) return c.json({ error: "forbidden" }, 403, PRIVATE_NO_STORE_HEADERS);
	const body: Record<string, unknown> = await c.req.json<Record<string, unknown>>().catch(() => ({}));
	const maxRedemptions = Math.max(1, Math.trunc(Number(body.max_redemptions) || 1));
	const redemptionsCount = Math.min(Math.max(0, Math.trunc(Number(body.redemptions_count) || 0)), maxRedemptions);
	const isActive = body.is_active === true;
	const result = await client.from("credit_grants").update({ max_redemptions: maxRedemptions, redemptions_count: redemptionsCount, expires_at: body.expires_at ?? null, note: body.note ?? null, is_active: isActive, disabled_at: isActive ? null : new Date().toISOString() }).eq("id", c.req.param("grantId"));
	if (result.error) return c.json({ error: "credit_grant_write_failed" }, 503, PRIVATE_NO_STORE_HEADERS);
	return c.json({ ok: true }, 200, PRIVATE_NO_STORE_HEADERS);
});

creditsRouter.post("/admin/grants/:grantId/disable", async (c) => {
	const user = await requireUser(c.req.raw, c.env);
	if (!user) return c.json({ error: "unauthorized" }, 401, PRIVATE_NO_STORE_HEADERS);
	const client = getDataClient(c.env);
	const role = await client.from("users").select("role").eq("user_id", user.id).maybeSingle();
	if (role.error || !(await platformAdminAccess(c.env, user, role.data?.role))) return c.json({ error: "forbidden" }, 403, PRIVATE_NO_STORE_HEADERS);
	const result = await client.from("credit_grants").update({ is_active: false, disabled_at: new Date().toISOString() }).eq("id", c.req.param("grantId"));
	if (result.error) return c.json({ error: "credit_grant_write_failed" }, 503, PRIVATE_NO_STORE_HEADERS);
	return c.json({ ok: true }, 200, PRIVATE_NO_STORE_HEADERS);
});

creditsRouter.delete("/admin/grants/:grantId", async (c) => {
	const user = await requireUser(c.req.raw, c.env);
	if (!user) return c.json({ error: "unauthorized" }, 401, PRIVATE_NO_STORE_HEADERS);
	const client = getDataClient(c.env);
	const role = await client.from("users").select("role").eq("user_id", user.id).maybeSingle();
	if (role.error || !(await platformAdminAccess(c.env, user, role.data?.role))) return c.json({ error: "forbidden" }, 403, PRIVATE_NO_STORE_HEADERS);
	const grantId = c.req.param("grantId");
	const history = await client.from("credit_grant_redemptions").select("id", { count: "exact", head: true }).eq("grant_id", grantId);
	if (history.error) return c.json({ error: "credit_grant_write_failed" }, 503, PRIVATE_NO_STORE_HEADERS);
	if ((history.count ?? 0) > 0) return c.json({ error: "credit_grant_has_history" }, 409, PRIVATE_NO_STORE_HEADERS);
	const result = await client.from("credit_grants").delete().eq("id", grantId);
	if (result.error) return c.json({ error: "credit_grant_write_failed" }, 503, PRIVATE_NO_STORE_HEADERS);
	return c.json({ ok: true }, 200, PRIVATE_NO_STORE_HEADERS);
});

creditsRouter.get("/balance", async (c) => {
	const context = await requireWorkspace(c);
	if (!context) return c.json({ error: "unauthorized" }, 401, PRIVATE_NO_STORE_HEADERS);
	try {
		const { data: wallet, error: walletError } = await context.client
			.from("wallets")
			.select("balance_nanos")
			.eq("workspace_id", context.workspaceId)
			.maybeSingle();
		if (!walletError && wallet) {
			return c.json({ initialBalance: nanosToCredits(wallet.balance_nanos) }, 200, PRIVATE_NO_STORE_HEADERS);
		}
		const { data: ledger } = await context.client
			.from("credit_ledger")
			.select("after_balance_nanos,event_time")
			.eq("workspace_id", context.workspaceId)
			.order("event_time", { ascending: false })
			.limit(1)
			.maybeSingle();
		return c.json({ initialBalance: nanosToCredits(ledger?.after_balance_nanos) }, 200, PRIVATE_NO_STORE_HEADERS);
	} catch (error) {
		console.error("[web-api/account] credits balance failed", { workspaceId: context.workspaceId, error });
		return c.json({ initialBalance: null }, 200, PRIVATE_NO_STORE_HEADERS);
	}
});

creditsRouter.get("/tier-summary", async (c) => {
	const context = await requireWorkspace(c);
	if (!context) return c.json({ error: "unauthorized" }, 401, PRIVATE_NO_STORE_HEADERS);
	try {
		const [prevResult, mtdResult, workspaceResult] = await Promise.all([
			context.userClient.rpc("monthly_spend_prev_cents", { p_workspace_id: context.workspaceId }),
			context.userClient.rpc("mtd_spend_cents", { p_workspace_id: context.workspaceId }),
			context.client.from("workspaces").select("tier").eq("id", context.workspaceId).maybeSingle(),
		]);
		return c.json({
			lastMonthCents: Number(prevResult.data ?? 0),
			mtdCents: Number(mtdResult.data ?? 0),
			teamTier: String(workspaceResult.data?.tier ?? "").toLowerCase() === "enterprise" ? "enterprise" : "basic",
		}, 200, PRIVATE_NO_STORE_HEADERS);
	} catch (error) {
		console.error("[web-api/account] credits tier summary failed", { workspaceId: context.workspaceId, error });
		return c.json(EMPTY_TIER_SUMMARY, 200, PRIVATE_NO_STORE_HEADERS);
	}
});

creditsRouter.put("/auto-top-up", async (c) => {
	const body: Record<string, unknown> = await c.req.json<Record<string, unknown>>().catch(() => ({}));
	const workspaceId = String(body.workspaceId ?? "").trim();
	const context = await requireWorkspace({ req: { raw: c.req.raw, query: (key) => key === "workspaceId" ? workspaceId : undefined }, env: c.env }, { refuseRestricted: body.enabled !== false });
	if (!context) return c.json({ error: "unauthorized" }, 401, PRIVATE_NO_STORE_HEADERS);
	const membership = await context.client.from("workspace_members").select("role").eq("workspace_id", workspaceId).eq("user_id", context.user.id).maybeSingle();
	if (membership.error || !["owner", "admin"].includes(String(membership.data?.role ?? "").toLowerCase())) return c.json({ error: "forbidden" }, 403, PRIVATE_NO_STORE_HEADERS);
	const enabled = body.enabled !== false;
	const mfaEnabled = hasVerifiedTotp(context.user);
	// Auto Top-Up charges the card with no one there to confirm, so turning it on or changing it needs
	// two-factor sign-in and an authenticator code from the last 10 minutes (an emailed code while the
	// authenticator is under a day old, so one added from a stolen session can't). Turning it off never does.
	if (enabled && !mfaEnabled) return c.json({ error: "mfa_required", message: "Set up two-factor authentication before turning on Auto Top-Up" }, 400, PRIVATE_NO_STORE_HEADERS);
	if (enabled && !(await stepUpConfirmed(context.client, context.user))) {
		const byApp = authenticatorConfirms(context.user.factors);
		return c.json({
			error: "step_up_required",
			action: "auto_top_up",
			methods: [byApp ? "totp" : "email"],
			message: byApp ? "Enter a code from your authenticator app to change Auto Top-Up." : "Enter the code we email you to change Auto Top-Up. Your authenticator app can confirm once it's a day old.",
		}, 403, PRIVATE_NO_STORE_HEADERS);
	}
	const topUpAmount = Number(body.topUpAmount ?? 0);
	const balanceThreshold = Number(body.balanceThreshold ?? 0);
	// Same range the Stripe webhook credits ($5 to $1,000,000); wallets_auto_top_up_amount_check enforces it too.
	if (enabled && (!Number.isSafeInteger(topUpAmount) || topUpAmount < AUTO_TOP_UP_MIN_NANOS)) return c.json({ error: "minimum_top_up" }, 400, PRIVATE_NO_STORE_HEADERS);
	if (enabled && topUpAmount > AUTO_TOP_UP_MAX_NANOS) return c.json({ error: "maximum_top_up" }, 400, PRIVATE_NO_STORE_HEADERS);
	if (enabled && (!Number.isSafeInteger(balanceThreshold) || balanceThreshold < 0)) return c.json({ error: "invalid_threshold" }, 400, PRIVATE_NO_STORE_HEADERS);
	const result = await context.client.rpc("update_workspace_auto_top_up", {
		p_workspace_id: workspaceId,
		p_enabled: enabled,
		p_balance_threshold_nanos: enabled ? balanceThreshold : 0,
		p_amount_nanos: enabled ? topUpAmount : 0,
		p_payment_method_id: enabled ? (typeof body.paymentMethodId === "string" ? body.paymentMethodId.trim() || null : null) : null,
		p_mfa_enabled: mfaEnabled,
		// The "I accept the risk" bypass is gone; public.update_workspace_auto_top_up ignores these.
		p_mfa_bypass_acknowledged: false,
		p_mfa_bypass_phrase: null,
		p_actor_user_id: context.user.id,
		p_request_id: c.req.header("x-request-id") ?? null,
	});
	if (result.error) {
		if (result.error.message.includes("mfa_required")) return c.json({ error: "mfa_required", message: "Set up two-factor authentication before turning on Auto Top-Up" }, 400, PRIVATE_NO_STORE_HEADERS);
		return c.json({ error: "credits_update_failed" }, 503, PRIVATE_NO_STORE_HEADERS);
	}
	return c.json({ data: result.data ?? [] }, 200, PRIVATE_NO_STORE_HEADERS);
});

creditsRouter.put("/low-balance-alert", async (c) => {
	const body: Record<string, unknown> = await c.req.json<Record<string, unknown>>().catch(() => ({}));
	const workspaceId = String(body.workspaceId ?? "").trim();
	const context = await requireWorkspace({ req: { raw: c.req.raw, query: (key) => key === "workspaceId" ? workspaceId : undefined }, env: c.env });
	if (!context) return c.json({ error: "unauthorized" }, 401, PRIVATE_NO_STORE_HEADERS);
	const membership = await context.client.from("workspace_members").select("role").eq("workspace_id", workspaceId).eq("user_id", context.user.id).maybeSingle();
	if (membership.error || !["owner", "admin"].includes(String(membership.data?.role ?? "").toLowerCase())) return c.json({ error: "forbidden" }, 403, PRIVATE_NO_STORE_HEADERS);
	const enabled = body.enabled === true;
	const thresholdNanos = parseLowBalanceThresholdNanos(body.thresholdUsd);
	if (enabled && thresholdNanos == null) return c.json({ error: "invalid_threshold" }, 400, PRIVATE_NO_STORE_HEADERS);
	const result = await context.client.from("workspace_settings").upsert({ workspace_id: workspaceId, low_balance_email_enabled: enabled, low_balance_email_threshold_nanos: enabled ? thresholdNanos : 0, updated_at: new Date().toISOString() }, { onConflict: "workspace_id" });
	if (result.error) return c.json({ error: "credits_update_failed" }, 503, PRIVATE_NO_STORE_HEADERS);
	return c.json({ ok: true }, 200, PRIVATE_NO_STORE_HEADERS);
});

creditsRouter.put("/notification-preferences", async (c) => {
	const body: Record<string, unknown> = await c.req.json<Record<string, unknown>>().catch(() => ({}));
	const workspaceId = String(body.workspaceId ?? "").trim();
	const context = await requireWorkspace({ req: { raw: c.req.raw, query: (key) => key === "workspaceId" ? workspaceId : undefined }, env: c.env });
	if (!context) return c.json({ error: "unauthorized" }, 401, PRIVATE_NO_STORE_HEADERS);
	const membership = await context.client.from("workspace_members").select("role").eq("workspace_id", workspaceId).eq("user_id", context.user.id).maybeSingle();
	if (membership.error || !["owner", "admin"].includes(String(membership.data?.role ?? "").toLowerCase())) return c.json({ error: "forbidden" }, 403, PRIVATE_NO_STORE_HEADERS);
	const update: Record<string, unknown> = { workspace_id: workspaceId, updated_at: new Date().toISOString() };
	if (typeof body.autoTopUpFailure === "boolean") update.auto_top_up_failure_email_enabled = body.autoTopUpFailure;
	if (typeof body.paymentMethodExpiring === "boolean") update.payment_method_expiring_email_enabled = body.paymentMethodExpiring;
	if (typeof body.modelDeprecationAlerts === "boolean") update.model_deprecation_alerts_enabled = body.modelDeprecationAlerts;
	if (typeof body.modelDeprecationAlertsIncludeAdmins === "boolean") update.model_deprecation_alerts_include_admins = body.modelDeprecationAlertsIncludeAdmins;
	if (body.departmentSpendAttribution !== undefined) {
		if (body.departmentSpendAttribution !== "all" && body.departmentSpendAttribution !== "primary") return c.json({ error: "invalid_preferences" }, 400, PRIVATE_NO_STORE_HEADERS);
		update.department_spend_attribution = body.departmentSpendAttribution;
	}
	if (body.billingTimeZone !== undefined) {
		const zone = parseIanaTimeZone(body.billingTimeZone);
		if (!zone) return c.json({ error: "invalid_time_zone" }, 400, PRIVATE_NO_STORE_HEADERS);
		update.billing_time_zone = zone;
	}
	// Spend report emails: how often (off, daily, weekly, monthly) and whether admins get them too.
	if (body.spendReportCadence !== undefined) {
		if (!isSpendReportCadence(body.spendReportCadence)) return c.json({ error: "invalid_preferences" }, 400, PRIVATE_NO_STORE_HEADERS);
		update.spend_report_cadence = body.spendReportCadence;
	}
	if (body.spendReportIncludeAdmins !== undefined) {
		if (typeof body.spendReportIncludeAdmins !== "boolean") return c.json({ error: "invalid_preferences" }, 400, PRIVATE_NO_STORE_HEADERS);
		update.spend_report_include_admins = body.spendReportIncludeAdmins;
	}
	if (!("auto_top_up_failure_email_enabled" in update) && !("payment_method_expiring_email_enabled" in update) && !("model_deprecation_alerts_enabled" in update) && !("model_deprecation_alerts_include_admins" in update) && !("department_spend_attribution" in update) && !("billing_time_zone" in update) && !("spend_report_cadence" in update) && !("spend_report_include_admins" in update)) return c.json({ error: "invalid_preferences" }, 400, PRIVATE_NO_STORE_HEADERS);
	const result = await context.client.from("workspace_settings").upsert(update, { onConflict: "workspace_id" });
	// The database re-checks the zone against pg_timezone_names (validate_billing_time_zone trigger).
	if (result.error) return result.error.message?.includes("invalid_time_zone") ? c.json({ error: "invalid_time_zone" }, 400, PRIVATE_NO_STORE_HEADERS) : c.json({ error: "credits_update_failed" }, 503, PRIVATE_NO_STORE_HEADERS);
	return c.json({ ok: true }, 200, PRIVATE_NO_STORE_HEADERS);
});

creditsRouter.post("/notification-destinations", async (c) => {
	const body: Record<string, unknown> = await c.req.json<Record<string, unknown>>().catch(() => ({}));
	const workspaceId = String(body.workspaceId ?? "").trim();
	const context = await requireWorkspace({ req: { raw: c.req.raw, query: (key) => key === "workspaceId" ? workspaceId : undefined }, env: c.env }, { refuseRestricted: true });
	if (!context) return c.json({ error: "unauthorized" }, 401, PRIVATE_NO_STORE_HEADERS);
	const membership = await context.client.from("workspace_members").select("role").eq("workspace_id", workspaceId).eq("user_id", context.user.id).maybeSingle();
	if (membership.error || !["owner", "admin"].includes(String(membership.data?.role ?? "").toLowerCase())) return c.json({ error: "forbidden" }, 403, PRIVATE_NO_STORE_HEADERS);
	const type = String(body.type ?? "") as NotificationDestinationType;
	const name = String(body.name ?? "").trim();
	if (!NOTIFICATION_DESTINATION_TYPES.includes(type) || !name || name.length > 100) return c.json({ error: "invalid_destination" }, 400, PRIVATE_NO_STORE_HEADERS);
	try {
		const target = validateNotificationTarget(type, body.target);
		const encrypted = await encryptNotificationTarget(c.env, target);
		const signing = isSignedNotificationDestinationType(type) ? await issueNotificationSigningSecret(c.env) : null;
		const result = await context.client.from("notification_destinations").insert({ workspace_id: workspaceId, name, type, status: "active", target_preview: targetPreview(type, target), ...encrypted, ...signing?.columns, created_by: context.user.id }).select("id,name,type,target_preview,status,created_at,signing_secret_rotated_at").single();
		if (result.error) throw result.error;
		// The signing secret is shown once, in this response only.
		return c.json({ destination: { id: String(result.data.id), name: result.data.name, type: result.data.type, targetPreview: result.data.target_preview, status: result.data.status, createdAt: result.data.created_at, hasSigningSecret: Boolean(signing), signingSecretRotatedAt: result.data.signing_secret_rotated_at ?? null }, ...(signing ? { signingSecret: signing.secret } : {}) }, 201, PRIVATE_NO_STORE_HEADERS);
	} catch (error) {
		return c.json({ error: error instanceof Error ? error.message : "notification_destination_write_failed" }, 409, PRIVATE_NO_STORE_HEADERS);
	}
});

creditsRouter.delete("/notification-destinations/:destinationId", async (c) => {
	const body: Record<string, unknown> = await c.req.json<Record<string, unknown>>().catch(() => ({}));
	const workspaceId = String(body.workspaceId ?? "").trim();
	const context = await requireWorkspace({ req: { raw: c.req.raw, query: (key) => key === "workspaceId" ? workspaceId : undefined }, env: c.env });
	if (!context) return c.json({ error: "unauthorized" }, 401, PRIVATE_NO_STORE_HEADERS);
	const membership = await context.client.from("workspace_members").select("role").eq("workspace_id", workspaceId).eq("user_id", context.user.id).maybeSingle();
	if (membership.error || !["owner", "admin"].includes(String(membership.data?.role ?? "").toLowerCase())) return c.json({ error: "forbidden" }, 403, PRIVATE_NO_STORE_HEADERS);
	const result = await context.client.from("notification_destinations").update({ status: "deleted", deleted_at: new Date().toISOString(), updated_at: new Date().toISOString() }).eq("id", c.req.param("destinationId")).eq("workspace_id", workspaceId).neq("status", "deleted");
	if (result.error) return c.json({ error: "notification_destination_delete_failed" }, 503, PRIVATE_NO_STORE_HEADERS);
	return c.json({ ok: true }, 200, PRIVATE_NO_STORE_HEADERS);
});

// Generates a signing secret for a custom webhook destination, or replaces the current one.
// Destinations created before signing existed get their first secret here. Shown once.
creditsRouter.post("/notification-destinations/:destinationId/signing-secret", async (c) => {
	const body: Record<string, unknown> = await c.req.json<Record<string, unknown>>().catch(() => ({}));
	const workspaceId = String(body.workspaceId ?? "").trim();
	const context = await requireWorkspace({ req: { raw: c.req.raw, query: (key) => key === "workspaceId" ? workspaceId : undefined }, env: c.env });
	if (!context) return c.json({ error: "unauthorized" }, 401, PRIVATE_NO_STORE_HEADERS);
	const membership = await context.client.from("workspace_members").select("role").eq("workspace_id", workspaceId).eq("user_id", context.user.id).maybeSingle();
	if (membership.error || !["owner", "admin"].includes(String(membership.data?.role ?? "").toLowerCase())) return c.json({ error: "forbidden" }, 403, PRIVATE_NO_STORE_HEADERS);
	const destinationId = String(c.req.param("destinationId") ?? "");
	const existing = await context.client.from("notification_destinations").select("id,type").eq("id", destinationId).eq("workspace_id", workspaceId).eq("is_ephemeral", false).neq("status", "deleted").maybeSingle();
	if (existing.error) return c.json({ error: "notification_destination_write_failed" }, 503, PRIVATE_NO_STORE_HEADERS);
	if (!existing.data) return c.json({ error: "notification_destination_not_found" }, 404, PRIVATE_NO_STORE_HEADERS);
	if (!isSignedNotificationDestinationType(String(existing.data.type))) return c.json({ error: "notification_destination_not_signed" }, 400, PRIVATE_NO_STORE_HEADERS);
	let signing: Awaited<ReturnType<typeof issueNotificationSigningSecret>>;
	try { signing = await issueNotificationSigningSecret(c.env); } catch { return c.json({ error: "notification_destination_write_failed" }, 503, PRIVATE_NO_STORE_HEADERS); }
	const result = await context.client.from("notification_destinations").update({ ...signing.columns, updated_at: new Date().toISOString() }).eq("id", destinationId).eq("workspace_id", workspaceId).eq("type", "custom_webhook").neq("status", "deleted").select("id,signing_secret_rotated_at").maybeSingle();
	if (result.error) return c.json({ error: "notification_destination_write_failed" }, 503, PRIVATE_NO_STORE_HEADERS);
	if (!result.data) return c.json({ error: "notification_destination_not_found" }, 404, PRIVATE_NO_STORE_HEADERS);
	return c.json({ signingSecret: signing.secret, signingSecretRotatedAt: result.data.signing_secret_rotated_at ?? null }, 200, PRIVATE_NO_STORE_HEADERS);
});

creditsRouter.put("/notification-routes/:eventKind", async (c) => {
	const body: Record<string, unknown> = await c.req.json<Record<string, unknown>>().catch(() => ({}));
	const workspaceId = String(body.workspaceId ?? "").trim();
	const eventKind = String(c.req.param("eventKind") ?? "");
	const destinationIds = Array.isArray(body.destinationIds) ? [...new Set(body.destinationIds.map(String))] : [];
	const context = await requireWorkspace({ req: { raw: c.req.raw, query: (key) => key === "workspaceId" ? workspaceId : undefined }, env: c.env });
	if (!context) return c.json({ error: "unauthorized" }, 401, PRIVATE_NO_STORE_HEADERS);
	const membership = await context.client.from("workspace_members").select("role").eq("workspace_id", workspaceId).eq("user_id", context.user.id).maybeSingle();
	if (membership.error || !["owner", "admin"].includes(String(membership.data?.role ?? "").toLowerCase())) return c.json({ error: "forbidden" }, 403, PRIVATE_NO_STORE_HEADERS);
	if (!isNotificationEventKind(eventKind) || destinationIds.length > 50 || destinationIds.some((id) => !/^[0-9a-f-]{36}$/i.test(id))) return c.json({ error: "invalid_notification_route" }, 400, PRIVATE_NO_STORE_HEADERS);
	const result = await context.client.rpc("set_notification_event_destinations", { p_workspace_id: workspaceId, p_event_kind: eventKind, p_destination_ids: destinationIds });
	if (result.error) return c.json({ error: result.error.message.includes("notification_destination_not_found") ? "notification_destination_not_found" : "notification_route_update_failed" }, result.error.message.includes("notification_destination_not_found") ? 404 : 503, PRIVATE_NO_STORE_HEADERS);
	return c.json({ ok: true }, 200, PRIVATE_NO_STORE_HEADERS);
});

creditsRouter.post("/notification-destinations/test", async (c) => {
	const body: Record<string, unknown> = await c.req.json<Record<string, unknown>>().catch(() => ({}));
	const workspaceId = String(body.workspaceId ?? "").trim();
	const context = await requireWorkspace({ req: { raw: c.req.raw, query: (key) => key === "workspaceId" ? workspaceId : undefined }, env: c.env }, { refuseRestricted: true });
	if (!context) return c.json({ error: "unauthorized" }, 401, PRIVATE_NO_STORE_HEADERS);
	const membership = await context.client.from("workspace_members").select("role").eq("workspace_id", workspaceId).eq("user_id", context.user.id).maybeSingle();
	if (membership.error || !["owner", "admin"].includes(String(membership.data?.role ?? "").toLowerCase())) return c.json({ error: "forbidden" }, 403, PRIVATE_NO_STORE_HEADERS);
	const type = String(body.type ?? "") as NotificationDestinationType;
	if (!NOTIFICATION_DESTINATION_TYPES.includes(type)) return c.json({ error: "invalid_destination" }, 400, PRIVATE_NO_STORE_HEADERS);
	if (body.kind !== undefined && body.kind !== "notification_test" && body.kind !== "model_deprecation") return c.json({ error: "invalid_notification_test_kind" }, 400, PRIVATE_NO_STORE_HEADERS);
	const kind = body.kind ?? "notification_test";
	try {
		const target = validateNotificationTarget(type, body.target);
		const response = await fetch(`${String(c.env.GATEWAY_API_ORIGIN ?? "https://api.phaseo.app").replace(/\/$/, "")}/internal/notification-tests`, { method: "POST", headers: { authorization: `Bearer ${c.env.GATEWAY_INTERNAL_TEST_TOKEN ?? ""}`, "content-type": "application/json" }, body: JSON.stringify({ workspaceId, type, target, kind }), signal: AbortSignal.timeout(10_000) });
		const result: { error?: string; status?: number } = await response.json().catch(() => ({}));
		if (!response.ok) throw new Error(result.error ?? `destination_http_${response.status}`);
		return c.json({ ok: true, status: result.status }, 200, PRIVATE_NO_STORE_HEADERS);
	} catch (error) {
		const message = error instanceof Error ? error.message : "notification_test_failed";
		console.error("notification_configuration_test_failed", { workspaceId, type, error: message });
		return c.json({ error: message }, 502, PRIVATE_NO_STORE_HEADERS);
	}
});

creditsRouter.post("/notification-destinations/:destinationId/test", async (c) => {
	const body: Record<string, unknown> = await c.req.json<Record<string, unknown>>().catch(() => ({}));
	const workspaceId = String(body.workspaceId ?? "").trim();
	const context = await requireWorkspace({ req: { raw: c.req.raw, query: (key) => key === "workspaceId" ? workspaceId : undefined }, env: c.env }, { refuseRestricted: true });
	if (!context) return c.json({ error: "unauthorized" }, 401, PRIVATE_NO_STORE_HEADERS);
	const membership = await context.client.from("workspace_members").select("role").eq("workspace_id", workspaceId).eq("user_id", context.user.id).maybeSingle();
	if (membership.error || !["owner", "admin"].includes(String(membership.data?.role ?? "").toLowerCase())) return c.json({ error: "forbidden" }, 403, PRIVATE_NO_STORE_HEADERS);
	const destination = await context.client.from("notification_destinations").select("id").eq("id", c.req.param("destinationId")).eq("workspace_id", workspaceId).eq("status", "active").maybeSingle();
	if (destination.error || !destination.data) return c.json({ error: "notification_destination_not_found" }, 404, PRIVATE_NO_STORE_HEADERS);
	if (body.kind !== undefined && body.kind !== "notification_test" && body.kind !== "model_deprecation") return c.json({ error: "invalid_notification_test_kind" }, 400, PRIVATE_NO_STORE_HEADERS);
	const kind = body.kind ?? "notification_test";
	console.log("notification_saved_destination_test_kind", { kind });
	try {
		const response = await fetch(`${String(c.env.GATEWAY_API_ORIGIN ?? "https://api.phaseo.app").replace(/\/$/, "")}/internal/notification-tests`, { method: "POST", headers: { authorization: `Bearer ${c.env.GATEWAY_INTERNAL_TEST_TOKEN ?? ""}`, "content-type": "application/json" }, body: JSON.stringify({ workspaceId, destinationId: destination.data.id, kind }), signal: AbortSignal.timeout(10_000) });
		const result: { error?: string; status?: number } = await response.json().catch(() => ({}));
		if (!response.ok) throw new Error(result.error ?? `destination_http_${response.status}`);
		return c.json({ ok: true, status: result.status }, 200, PRIVATE_NO_STORE_HEADERS);
	} catch (error) {
		const message = error instanceof Error ? error.message : "notification_test_failed";
		console.error("notification_saved_destination_test_failed", { workspaceId, destinationId: destination.data.id, error: message });
		return c.json({ error: message }, 502, PRIVATE_NO_STORE_HEADERS);
	}
});

creditsRouter.post("/redeem", async (c) => {
	const body: Record<string, unknown> = await c.req.json<Record<string, unknown>>().catch(() => ({}));
	const workspaceId = String(body.workspaceId ?? "").trim();
	const code = String(body.code ?? "").trim().toUpperCase();
	if (!/^[A-Z0-9_-]{2,}$/.test(code)) return c.json({ status: "invalid_code_format", message: "Credit code format is invalid." }, 400, PRIVATE_NO_STORE_HEADERS);
	const context = await requireWorkspace({ req: { raw: c.req.raw, query: (key) => key === "workspaceId" ? workspaceId : undefined }, env: c.env }, { refuseRestricted: true });
	if (!context) return c.json({ error: "forbidden" }, 403, PRIVATE_NO_STORE_HEADERS);
	const result = await context.userClient.rpc("redeem_credit_code", { p_code: code, p_workspace_id: workspaceId });
	if (result.error) return c.json({ status: "error", message: "We could not redeem that credit code right now." }, 503, PRIVATE_NO_STORE_HEADERS);
	const row = Array.isArray(result.data) ? result.data[0] : result.data;
	return c.json({ result: row ?? null }, 200, PRIVATE_NO_STORE_HEADERS);
});
