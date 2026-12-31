import { Hono } from "hono";
import { notifyAccountDeleted } from "@/auth/accountLifecycleDiscord";
import { deleteResendContact } from "@/auth/resendContacts";
import { requireUser } from "@/auth/requireUser";
import { platformAdminAccess } from "@/security/adminAccess";
import { getAuthenticatedDataClient, getDataClient } from "@/data/supabase";
import type { Env } from "@/env";
import { PRIVATE_NO_STORE_HEADERS } from "@/http/cache";
import { SLACK_AGENT_MANAGED_KEY_NAME } from "@/lib/managed-keys";
import { requireAccountWorkspace } from "./context";
import { readIoLogContentsAccess } from "@/usage/ioLogContentsAccess";
import { isProviderAccount } from "./provider-account";
import { accountSettingsPolicyRouter } from "./settings-policy";
import { accountChatPrivacyReviewRouter } from "./settings-chat-privacy-review";
import { accountSettingsUsageRouter } from "./settings-usage";
import { accountSettingsUsageActionsRouter } from "./settings-usage-actions";
import { accountSettingsTeamsRouter } from "./settings-teams";
import { accountSettingsProfileRouter } from "./settings-profile";
import { accountSettingsProfileAvatarRouter, ownedProfileAvatarKey } from "./settings-profile-avatar";
import { accountSettingsKeysRouter } from "./settings-keys";
import { accountSettingsKeyRequestsRouter } from "./settings-key-requests";
import { accountSettingsKeySecurityRouter } from "./settings-key-security";
import { accountSettingsWorkspaceUsersRouter } from "./settings-workspace-users";
import { accountSettingsAuditRouter } from "./settings-audit";
import { accountSettingsOAuthRouter } from "./settings-oauth";
import { accountSettingsByokRouter } from "./settings-byok";
import { accountSettingsGuardrailsRouter } from "./settings-guardrails";
import { accountSettingsClassifiersRouter } from "./settings-classifiers";
import { accountSettingsRateLimitsRouter } from "./settings-rate-limits";
import { accountSettingsWorkloadIdentityRouter } from "./settings-workload-identity";
import { accountSettingsBudgetsRouter } from "./settings-budgets";
import { accountSettingsSlackRouter } from "./settings-slack";
import { accountSettingsConnectRouter } from "./settings-connect";
import { accountSettingsSlackMemoryRouter } from "./settings-slack-memory";
import { accountSettingsSlackPagesRouter } from "./settings-slack-pages";
import { accountSettingsSlackSchedulesRouter } from "./settings-slack-schedules";
import { accountSettingsSpendRulesRouter } from "./settings-spend-rules";
import { accountSettingsBroadcastRouter } from "./settings-broadcast";
import { accountSettingsWebhooksRouter } from "./settings-webhooks";
import { accountSettingsDataContributionRouter } from "./settings-data-contribution";
import { callDataContributionGateway } from "./settings-data-contribution";
import { accountSettingsDynamicRoutesRouter } from "./settings-dynamic-routes";
import { accountSettingsScimRouter } from "./settings-scim";
import { accountSettingsProviderOnboardingRouter } from "./settings-provider-onboarding";
import { accountSettingsProviderCatalogRouter } from "./settings-provider-catalog";
import { accountSettingsMobileNotificationsRouter } from "./settings-mobile-notifications";
import { accountSettingsMobileWeekRouter } from "./settings-mobile-week";
import { creditSpendWindowStart, recentCreditSpend } from "./creditSpend";
import { purgeWorkerCacheTags } from "@/http/invalidation";
import { isSpendReportCadence } from "@/lib/notification-destinations";
import { keyDisplayData } from "./settings-key-display";
import {
	DISPLAY_PREFERENCE_SELECT,
	displayPreferencesFromRow,
	displayPreferencesToRow,
	parseDisplayPreferences,
} from "@/lib/displayPreferences";

// Mirrors the first-party CLI allowlist enforced by the gateway OAuth service.
const PHASEO_CLI_SCOPES = [
	"openid", "profile", "email", "me:read", "models:read", "providers:read",
	"pricing:read", "credits:read", "activity:read", "analytics:read", "generations:read",
	"workspaces:read", "workspaces:write", "workspaces:delete", "keys:read", "keys:write",
	"keys:delete", "presets:read", "presets:write", "presets:delete", "settings:read",
	"settings:write", "provider_credentials:read", "provider_credentials:write", "provider_credentials:delete", "private_models:read", "private_models:write", "private_models:delete",
	"guardrails:read", "guardrails:write", "guardrails:delete",
	"management_keys:read", "management_keys:write", "management_keys:delete",
	"oauth_clients:read", "oauth_clients:write", "oauth_clients:delete",
] as const;
const PHASEO_CLI_SCOPE_SET = new Set<string>(PHASEO_CLI_SCOPES);

function normalizeBetaFeatures(value: unknown): Record<string, boolean> {
	if (!value || typeof value !== "object" || Array.isArray(value)) return {};
	return Object.fromEntries(
		Object.entries(value).filter((entry): entry is [string, boolean] =>
			typeof entry[1] === "boolean",
		),
	);
}

function hasTrailingOfferLabel(providerName: string, offerLabel: string): boolean {
	const normalizedProviderName = providerName.trim().toLowerCase();
	const normalizedOfferLabel = offerLabel.trim().toLowerCase();
	if (!normalizedProviderName || !normalizedOfferLabel) return false;

	return normalizedProviderName.endsWith(`(${normalizedOfferLabel})`)
		|| normalizedProviderName.endsWith(` ${normalizedOfferLabel}`)
		|| normalizedProviderName.endsWith(`-${normalizedOfferLabel}`);
}

function providerDisplayName(provider: Record<string, unknown>): string {
	const providerId = String(provider.api_provider_id ?? "").trim();
	let name = String(provider.api_provider_name ?? providerId).trim();
	if (["anthropic-aws", "anthropic-aws-us"].includes(providerId)) {
		name = "Anthropic on AWS";
	}
	const label = String(provider.offer_label ?? "").trim();
	const scope = String(provider.offer_scope ?? "").trim();
	if (!label || scope === "global" || ["anthropic-aws", "anthropic-aws-us"].includes(providerId)) {
		return name;
	}
	if (scope === "regional") {
		const providerWords = new Set(name.toLowerCase().split(/\s+/));
		const regional = label.split(/\s+/).filter((word) =>
			!providerWords.has(word.toLowerCase()),
		).join(" ").trim() || label;
		if (hasTrailingOfferLabel(name, regional)) return name;
		return `${name} (${regional})`;
	}
	if (hasTrailingOfferLabel(name, label)) return name;
	return `${name} ${label}`;
}

const APP_CATEGORIES = new Set([
	"chat", "developer-tools", "research", "productivity", "education",
	"commerce", "media", "finance", "other",
]);
const OBSERVABILITY_DESTINATIONS = new Set([
	"otel_collector", "webhook",
]);
const BYOK_MONTHLY_FREE_REQUESTS = 250_000;

function normalizeAppCategories(value: unknown): string | null {
	if (typeof value !== "string") return null;
	const categories = Array.from(new Set(value.split(",")
		.map((item) => item.trim().toLowerCase())
		.filter((item) => APP_CATEGORIES.has(item))))
		.slice(0, 3);
	return categories.length ? categories.join(",") : null;
}

function isInternalApp(titleValue: unknown, keyValue: unknown): boolean {
	const title = String(titleValue ?? "").trim().toLowerCase();
	if (["phaseo chat", "phaseo playground", "ai stats chat", "ai stats playground"].includes(title)) {
		return true;
	}
	const key = String(keyValue ?? "").trim().toLowerCase();
	return ["phaseo-chat", "phaseo-playground", "ai-stats-chat", "aistats-chat", "ai-stats-playground", "aistats-playground"]
		.some((prefix) => key.startsWith(prefix));
}

function isPhaseoChatApp(titleValue: unknown, keyValue: unknown): boolean {
	const title = String(titleValue ?? "").trim().toLowerCase();
	const key = String(keyValue ?? "").trim().toLowerCase();
	return title === "phaseo chat" || key === "phaseo-chat";
}

export const accountSettingsRouter = new Hono<{ Bindings: Env }>();
accountSettingsRouter.route("/", accountSettingsPolicyRouter);
accountSettingsRouter.route("/", accountChatPrivacyReviewRouter);
accountSettingsRouter.route("/", accountSettingsUsageRouter);
accountSettingsRouter.route("/", accountSettingsUsageActionsRouter);
accountSettingsRouter.route("/", accountSettingsTeamsRouter);
accountSettingsRouter.route("/", accountSettingsProfileRouter);
accountSettingsRouter.route("/", accountSettingsProfileAvatarRouter);
accountSettingsRouter.route("/", accountSettingsKeysRouter);
accountSettingsRouter.route("/", accountSettingsKeyRequestsRouter);
accountSettingsRouter.route("/", accountSettingsKeySecurityRouter);
accountSettingsRouter.route("/", accountSettingsWorkspaceUsersRouter);
accountSettingsRouter.route("/", accountSettingsAuditRouter);
accountSettingsRouter.route("/", accountSettingsOAuthRouter);
accountSettingsRouter.route("/", accountSettingsByokRouter);
accountSettingsRouter.route("/", accountSettingsGuardrailsRouter);
accountSettingsRouter.route("/", accountSettingsClassifiersRouter);
accountSettingsRouter.route("/", accountSettingsRateLimitsRouter);
accountSettingsRouter.route("/", accountSettingsWorkloadIdentityRouter);
accountSettingsRouter.route("/", accountSettingsBudgetsRouter);
accountSettingsRouter.route("/", accountSettingsSlackRouter);
accountSettingsRouter.route("/", accountSettingsConnectRouter);
accountSettingsRouter.route("/", accountSettingsSlackMemoryRouter);
accountSettingsRouter.route("/", accountSettingsSlackPagesRouter);
accountSettingsRouter.route("/", accountSettingsSlackSchedulesRouter);
accountSettingsRouter.route("/", accountSettingsSpendRulesRouter);
accountSettingsRouter.route("/", accountSettingsBroadcastRouter);
accountSettingsRouter.route("/", accountSettingsWebhooksRouter);
accountSettingsRouter.route("/", accountSettingsDataContributionRouter);
accountSettingsRouter.route("/", accountSettingsDynamicRoutesRouter);
accountSettingsRouter.route("/", accountSettingsScimRouter);
accountSettingsRouter.route("/", accountSettingsProviderOnboardingRouter);
accountSettingsRouter.route("/", accountSettingsProviderCatalogRouter);
accountSettingsRouter.route("/", accountSettingsMobileNotificationsRouter);
accountSettingsRouter.route("/", accountSettingsMobileWeekRouter);

accountSettingsRouter.get("/layout", async (c) => {
	const user = await requireUser(c.req.raw, c.env);
	if (!user) {
		return c.json({
			isEnterpriseInvoiceMode: false,
			showBroadcast: false,
			signedIn: false,
			workspaceId: null,
			workspaceName: null,
			accountContext: null,
		}, 200, PRIVATE_NO_STORE_HEADERS);
	}
	const dataClient = getDataClient(c.env);
	const [platformUserResult, membershipsResult, ownedWorkspacesResult] = await Promise.all([
		dataClient.from("users").select("role").eq("user_id", user.id).maybeSingle(),
		dataClient.from("workspace_members").select("workspace_id").eq("user_id", user.id),
		dataClient.from("workspaces").select("id").eq("owner_user_id", user.id),
	]);
	if (platformUserResult.error || membershipsResult.error || ownedWorkspacesResult.error) return c.json({ error: "settings_unavailable" }, 503, PRIVATE_NO_STORE_HEADERS);
	const accessibleWorkspaceIds = [...new Set([...(membershipsResult.data ?? []).map((row) => String(row.workspace_id)), ...(ownedWorkspacesResult.data ?? []).map((row) => String(row.id))])];
	const providerLinksResult = await dataClient.from("provider_account_links").select("provider_slug,workspace_id,role,status,linked_by").in("workspace_id", accessibleWorkspaceIds.length ? accessibleWorkspaceIds : ["00000000-0000-0000-0000-000000000000"]).in("status", ["pending", "active"]);
	if (providerLinksResult.error) return c.json({ error: "settings_unavailable" }, 503, PRIVATE_NO_STORE_HEADERS);
	const role = String(platformUserResult.data?.role ?? "user").toLowerCase();
	const platformRole = role === "admin" && !(await platformAdminAccess(c.env, user, role, "layout")) ? "user" : role;
	const providerSlugs = (providerLinksResult.data ?? []).map((link) => String(link.provider_slug));
	const baseAccountContext = {
		providerMode: isProviderAccount(user.id, platformRole, providerLinksResult.data ?? []),
		platformRole,
		isInternalAdmin: platformRole === "admin",
		isProvider: providerSlugs.length > 0,
		providerSlugs,
	};
	const workspaceId = c.req.query("workspaceId")?.trim();
	if (!workspaceId) {
		return c.json({
			isEnterpriseInvoiceMode: false,
			showBroadcast: false,
			signedIn: true,
			workspaceId: null,
			workspaceName: null,
			accountContext: { ...baseAccountContext, workspaceRole: null, workspaceKind: null, workspaceExperience: null, experiences: ["self_serve", ...(providerSlugs.length ? ["provider"] : []), ...(platformRole === "admin" ? ["internal"] : [])] },
		}, 200, PRIVATE_NO_STORE_HEADERS);
	}
	const context = await requireAccountWorkspace({
		request: c.req.raw,
		env: c.env,
		workspaceId,
	});
	if (!context) return c.json({ error: "forbidden" }, 403, PRIVATE_NO_STORE_HEADERS);
	const { data, error } = await context.client
		.from("workspaces")
		.select("name,tier,billing_mode,workspace_kind")
		.eq("id", context.workspaceId)
		.maybeSingle();
	if (error) return c.json({ error: "settings_unavailable" }, 503, PRIVATE_NO_STORE_HEADERS);
	return c.json({
		isEnterpriseInvoiceMode:
			String(data?.tier ?? "").toLowerCase() === "enterprise" &&
			String(data?.billing_mode ?? "wallet").toLowerCase() === "invoice",
		showBroadcast: context.role.toLowerCase() === "admin",
		signedIn: true,
		workspaceId: context.workspaceId,
		workspaceName: data?.name ?? null,
		accountContext: {
			...baseAccountContext,
			workspaceRole: context.role,
			workspaceKind: data?.workspace_kind ?? "personal",
			workspaceExperience: data?.workspace_kind === "provider" ? "provider" : String(data?.tier ?? "basic").toLowerCase() === "enterprise" ? "enterprise" : "self_serve",
			experiences: [data?.workspace_kind === "provider" ? "provider" : String(data?.tier ?? "basic").toLowerCase() === "enterprise" ? "enterprise" : "self_serve", ...(providerSlugs.length && data?.workspace_kind !== "provider" ? ["provider"] : []), ...(platformRole === "admin" ? ["internal"] : [])],
		},
	}, 200, PRIVATE_NO_STORE_HEADERS);
});

accountSettingsRouter.get("/contact-personalization", async (c) => {
	const user = await requireUser(c.req.raw, c.env);
	if (!user) return c.json({ defaultInternalId: "", isAuthenticated: false, tierLabel: "", userEmail: null }, 200, PRIVATE_NO_STORE_HEADERS);
	const workspaceId = c.req.query("workspaceId")?.trim();
	const base = { defaultInternalId: "", isAuthenticated: true, tierLabel: "", userEmail: user.email ?? null };
	if (!workspaceId) return c.json(base, 200, PRIVATE_NO_STORE_HEADERS);
	const context = await requireAccountWorkspace({ request: c.req.raw, env: c.env, workspaceId });
	if (!context) return c.json({ error: "forbidden" }, 403, PRIVATE_NO_STORE_HEADERS);
	const [spendResult, workspaceResult] = await Promise.all([
		context.userClient.rpc("monthly_spend_prev_cents", { p_workspace_id: workspaceId }),
		context.client.from("workspaces").select("slug").eq("id", workspaceId).maybeSingle(),
	]);
	if (spendResult.error || workspaceResult.error) return c.json(base, 200, PRIVATE_NO_STORE_HEADERS);
	const lastMonthUsd = Number(spendResult.data ?? 0) / 100;
	return c.json({ ...base, defaultInternalId: workspaceResult.data?.slug ?? workspaceId, tierLabel: lastMonthUsd >= 10_000 ? "Enterprise" : "Basic" }, 200, PRIVATE_NO_STORE_HEADERS);
});

accountSettingsRouter.get("/beta", async (c) => {
	const user = await requireUser(c.req.raw, c.env);
	if (!user) {
		return c.json({
			isAdmin: false,
			profile: { betaOptIn: false, betaFeatures: {} },
			signedIn: false,
		}, 200, PRIVATE_NO_STORE_HEADERS);
	}
	const { data, error } = await getDataClient(c.env)
		.from("users")
		.select("beta_opt_in,beta_features,role")
		.eq("user_id", user.id)
		.maybeSingle();
	if (error) return c.json({ error: "settings_unavailable" }, 503, PRIVATE_NO_STORE_HEADERS);
	const isAdmin = String(data?.role ?? "").toLowerCase() === "admin";
	const betaFeatures = normalizeBetaFeatures(data?.beta_features);
	if (isAdmin) betaFeatures.chat_realtime_voice = true;
	else delete betaFeatures.chat_realtime_voice;
	return c.json({
		profile: {
			betaOptIn: Boolean(data?.beta_opt_in) || isAdmin,
			betaFeatures,
		},
		isAdmin,
		signedIn: true,
	}, 200, PRIVATE_NO_STORE_HEADERS);
});

accountSettingsRouter.put("/beta", async (c) => {
	const user = await requireUser(c.req.raw, c.env);
	if (!user) return c.json({ error: "unauthorized" }, 401, PRIVATE_NO_STORE_HEADERS);
	const client = getDataClient(c.env);
	const roleResult = await client.from("users").select("role").eq("user_id", user.id).maybeSingle();
	if (roleResult.error) return c.json({ error: "settings_unavailable" }, 503, PRIVATE_NO_STORE_HEADERS);
	const body: { beta_features?: unknown } = await c.req.json<{ beta_features?: unknown }>().catch(() => ({}));
	const requested = normalizeBetaFeatures(body.beta_features);
	const isAdmin = String(roleResult.data?.role ?? "").toLowerCase() === "admin";
	const betaFeatures: Record<string, boolean> = isAdmin && requested.models_catalogue_v2 === true ? { models_catalogue_v2: true } : {};
	if (isAdmin) betaFeatures.chat_realtime_voice = true;
	const profile = { betaOptIn: Object.keys(betaFeatures).length > 0, betaFeatures };
	const result = await client.from("users").upsert({ user_id: user.id, beta_opt_in: profile.betaOptIn, beta_features: profile.betaFeatures }, { onConflict: "user_id" });
	if (result.error) return c.json({ error: "settings_unavailable" }, 503, PRIVATE_NO_STORE_HEADERS);
	return c.json({ ok: true, profile }, 200, PRIVATE_NO_STORE_HEADERS);
});

accountSettingsRouter.get("/preferences", async (c) => {
	const user = await requireUser(c.req.raw, c.env);
	if (!user) {
		return c.json({
			preferences: displayPreferencesFromRow(null),
			signedIn: false,
		}, 200, PRIVATE_NO_STORE_HEADERS);
	}
	const { data, error } = await getDataClient(c.env)
		.from("users")
		.select(DISPLAY_PREFERENCE_SELECT)
		.eq("user_id", user.id)
		.maybeSingle();
	if (error) return c.json({ error: "settings_unavailable" }, 503, PRIVATE_NO_STORE_HEADERS);
	return c.json({
		preferences: displayPreferencesFromRow(data),
		signedIn: true,
	}, 200, PRIVATE_NO_STORE_HEADERS);
});

accountSettingsRouter.put("/preferences", async (c) => {
	const user = await requireUser(c.req.raw, c.env);
	if (!user) return c.json({ error: "unauthorized" }, 401, PRIVATE_NO_STORE_HEADERS);
	const preferences = parseDisplayPreferences(await c.req.json().catch(() => null));
	if (!preferences) {
		return c.json({ error: "invalid_display_preferences" }, 400, PRIVATE_NO_STORE_HEADERS);
	}
	const result = await getDataClient(c.env)
		.from("users")
		.upsert({
			user_id: user.id,
			...displayPreferencesToRow(preferences),
			updated_at: new Date().toISOString(),
		}, { onConflict: "user_id" });
	if (result.error) return c.json({ error: "settings_unavailable" }, 503, PRIVATE_NO_STORE_HEADERS);
	return c.json({ ok: true, preferences }, 200, PRIVATE_NO_STORE_HEADERS);
});

const WORKSPACE_BASELINE_COLUMNS = "id,privacy_enable_paid_may_train,privacy_enable_free_may_train,privacy_enable_free_may_publish_prompts,privacy_enable_input_output_logging,privacy_zdr_only,privacy_enable_safety_retention,privacy_zdr_allow_safety_retention,provider_restriction_mode,provider_restriction_provider_ids,provider_restriction_enforce_allowed,model_restriction_mode,allowed_api_model_ids";

/** The workspace's baseline guardrail (the Settings, Privacy rules), or null data when it has none yet. */
async function readWorkspaceBaseline(client: ReturnType<typeof getDataClient>, workspaceId: string): Promise<{ data: Record<string, any> | null; error: unknown }> {
	const result = await client.from("workspace_guardrails").select(WORKSPACE_BASELINE_COLUMNS)
		.eq("workspace_id", workspaceId).eq("is_workspace_baseline", true).maybeSingle();
	return { data: (result.data ?? null) as Record<string, any> | null, error: result.error };
}

/** The baseline's rules under their workspace_settings names (its model list is allowed_api_model_ids). */
export function workspaceSettingsFromBaseline(baseline: Record<string, any>): Record<string, unknown> {
	const { id: _id, allowed_api_model_ids: modelIds, ...rules } = baseline;
	return { ...rules, model_restriction_model_ids: modelIds ?? [] };
}

accountSettingsRouter.get("/privacy", async (c) => {
	const workspaceId = c.req.query("workspaceId")?.trim();
	if (!workspaceId) {
		return c.json({
			canManage: false, activeProviderModels: [], initialGlobal: null, providers: [],
			accountPolicy: null,
			policy: {
				privacyEnablePaidMayTrain: true, privacyEnableFreeMayTrain: true,
				privacyEnableInputOutputLogging: true, privacyZdrOnly: false,
				privacyEnableSafetyRetention: true, privacyZdrAllowSafetyRetention: false,
				providerRestrictionMode: "none", providerRestrictionProviderIds: [],
				modelRestrictionMode: "none", modelRestrictionModelIds: [],
			},
			models: [],
			teamName: null, workspaceId: null,
			dataContribution: {
				available: false,
				enabled: false, policyVersion: "2026-07-26-v2", consentedAt: null,
				sampleRateBps: 10000, classifierSampleRateBps: 1000, discountBps: 100, contributions30d: 0,
				discountNanos30d: 0, classifiers: [], analytics: [],
			},
		}, 200, PRIVATE_NO_STORE_HEADERS);
	}
	const context = await requireAccountWorkspace({
		request: c.req.raw,
		env: c.env,
		workspaceId,
	});
	if (!context) return c.json({ error: "forbidden" }, 403, PRIVATE_NO_STORE_HEADERS);
	let [teamResult, settingsResult, providersResult, modelsResult, contributionGatewayResult, ioLogContentsAccess, baselineResult] = await Promise.all([
		context.client.from("workspaces").select("id,name").eq("id", workspaceId).maybeSingle(),
		context.client.from("workspace_settings").select("privacy_enable_paid_may_train,privacy_enable_free_may_train,privacy_enable_free_may_publish_prompts,privacy_enable_input_output_logging,privacy_zdr_only,privacy_enable_safety_retention,privacy_zdr_allow_safety_retention,io_logging_enabled,io_logging_retention_days,io_logging_include_provider_payloads,provider_restriction_mode,provider_restriction_provider_ids,provider_restriction_enforce_allowed,model_restriction_mode,model_restriction_model_ids,response_healing_enabled,response_healing_locked,response_healing_mode").eq("workspace_id", workspaceId).maybeSingle(),
		context.client.from("v2_providers").select("api_provider_id:provider_slug,api_provider_name:name,provider_family_id:provider_family_slug,offer_label,offer_scope,routable,routing_enabled,status").eq("routable", true).eq("routing_enabled", true).in("status", ["active", "degraded"]).order("name", { ascending: true }),
		context.client.from("v2_model_provider_routes").select("provider_id:provider_slug,api_model_id:model_slug,internal_model_id:model_slug,is_active_gateway:routing_enabled").eq("routing_enabled", true).in("status", ["active", "degraded"]),
		callDataContributionGateway({ env: c.env, request: c.req.raw, workspaceId: context.workspaceId }),
		readIoLogContentsAccess(context.client, workspaceId),
		readWorkspaceBaseline(context.client, workspaceId),
	]);
	if (settingsResult.error && /model_restriction_(mode|model_ids)/i.test(settingsResult.error.message)) {
		settingsResult = await context.client.from("workspace_settings")
			.select("privacy_enable_paid_may_train,privacy_enable_free_may_train,privacy_enable_free_may_publish_prompts,privacy_enable_input_output_logging,privacy_zdr_only,privacy_enable_safety_retention,privacy_zdr_allow_safety_retention,io_logging_enabled,io_logging_retention_days,io_logging_include_provider_payloads,provider_restriction_mode,provider_restriction_provider_ids,provider_restriction_enforce_allowed,response_healing_enabled,response_healing_locked,response_healing_mode")
			.eq("workspace_id", workspaceId)
			.maybeSingle();
	}
	for (const result of [teamResult, settingsResult, providersResult, modelsResult, baselineResult]) {
		if (result.error) return c.json({ error: "settings_unavailable" }, 503, PRIVATE_NO_STORE_HEADERS);
	}
	const routableProviderIds = new Set((modelsResult.data ?? []).map((row) => String(row.provider_id ?? "")).filter(Boolean));
	const routableModelIds = [...new Set((modelsResult.data ?? []).map((row) => String(row.api_model_id ?? "")).filter(Boolean))];
	const modelCatalogResult = routableModelIds.length
		? await context.client.from("v2_models").select("id:model_slug,name,organisation:v2_labs(lab_slug,name)").in("model_slug", routableModelIds).order("name")
		: { data: [], error: null };
	if (modelCatalogResult.error) return c.json({ error: "settings_unavailable" }, 503, PRIVATE_NO_STORE_HEADERS);
	const providerIdsByModel = new Map<string, Set<string>>();
	for (const route of modelsResult.data ?? []) {
		const modelId = String(route.api_model_id ?? "").trim();
		const providerId = String(route.provider_id ?? "").trim();
		if (!modelId || !providerId) continue;
		const ids = providerIdsByModel.get(modelId) ?? new Set<string>();
		ids.add(providerId);
		providerIdsByModel.set(modelId, ids);
	}
	// The page edits the workspace baseline guardrail. A workspace that has never saved restricting
	// rules has none yet; its workspace_settings columns hold the same (default) values.
	const settings = (baselineResult.data
		? { ...settingsResult.data, ...workspaceSettingsFromBaseline(baselineResult.data) }
		: settingsResult.data) as Record<string, any> | null;
	const restrictionMode = (value: unknown) => value === "allowlist" || value === "blocklist" ? value : "none";
	const stringList = (value: unknown) => Array.isArray(value) ? [...new Set(value.map(String).filter(Boolean))] : [];
	const contributionData = contributionGatewayResult.status === 200
		? contributionGatewayResult.payload?.data ?? null
		: null;
	return c.json({
		activeProviderModels: (modelsResult.data ?? []).map((row) => ({
			apiModelId: row.api_model_id,
			internalModelId: row.internal_model_id ?? null,
			providerId: row.provider_id,
		})),
		initialGlobal: settingsResult.data
			// null when the setting couldn't be read, so the page doesn't save a guess.
			? { ...settings, io_logging_contents_access: ioLogContentsAccess }
			: null,
		accountPolicy: null,
		policy: {
			privacyEnablePaidMayTrain: settings?.privacy_enable_paid_may_train !== false,
			privacyEnableFreeMayTrain: settings?.privacy_enable_free_may_train !== false,
			privacyEnableInputOutputLogging: settings?.privacy_enable_input_output_logging !== false,
			privacyZdrOnly: settings?.privacy_zdr_only === true,
			privacyEnableSafetyRetention: settings?.privacy_enable_safety_retention !== false,
			privacyZdrAllowSafetyRetention: settings?.privacy_zdr_allow_safety_retention === true,
			providerRestrictionMode: restrictionMode(settings?.provider_restriction_mode),
			providerRestrictionProviderIds: stringList(settings?.provider_restriction_provider_ids).filter((id) => routableProviderIds.has(id)),
			modelRestrictionMode: restrictionMode(settings?.model_restriction_mode),
			modelRestrictionModelIds: stringList(settings?.model_restriction_model_ids).filter((id) => providerIdsByModel.has(id)),
		},
		providers: (providersResult.data ?? []).filter((provider) => routableProviderIds.has(String(provider.api_provider_id))).map((provider) => ({
			id: provider.api_provider_id,
			name: providerDisplayName(provider),
			provider_family_id: provider.provider_family_id ?? null,
			offer_label: provider.offer_label ?? null,
			offer_scope: provider.offer_scope ?? null,
		})),
		models: (modelCatalogResult.data ?? []).map((model: any) => ({
			id: model.id,
			name: model.name ?? model.id,
			organisationId: model.organisation?.lab_slug ?? null,
			organisationName: model.organisation?.name ?? "Other",
			providerIds: [...(providerIdsByModel.get(String(model.id)) ?? [])],
		})),
		teamName: teamResult.data?.name ?? null,
		workspaceId,
		canManage: ["owner", "admin"].includes(context.role.toLowerCase()),
		dataContribution: {
			available: contributionData !== null,
			enabled: contributionData?.enabled === true,
			policyVersion: contributionData?.policyVersion ?? "2026-07-26-v2",
			consentedAt: contributionData?.consentedAt ?? null,
			sampleRateBps: Number(contributionData?.sampleRateBps ?? 10000),
			classifierSampleRateBps: Number(contributionData?.classifierSampleRateBps ?? 1000),
			discountBps: Number(contributionData?.discountBps ?? 100),
			contributions30d: Number(contributionData?.last30Days?.contributions ?? 0),
			discountNanos30d: Number(contributionData?.last30Days?.discountNanos ?? 0),
			classifiers: contributionData?.classifiers ?? [],
			analytics: contributionData?.analytics ?? [],
		},
	}, 200, PRIVATE_NO_STORE_HEADERS);
});

accountSettingsRouter.get("/workspace/privacy-settings", async (c) => {
	const workspaceId = c.req.query("workspaceId")?.trim();
	if (!workspaceId) return c.json(null, 200, PRIVATE_NO_STORE_HEADERS);
	const context = await requireAccountWorkspace({ request: c.req.raw, env: c.env, workspaceId });
	if (!context) return c.json(null, 200, PRIVATE_NO_STORE_HEADERS);
	const workspaceResult = await context.client.from("workspace_settings")
		.select("privacy_enable_paid_may_train,privacy_enable_free_may_train,privacy_zdr_only,provider_restriction_mode,provider_restriction_provider_ids")
		.eq("workspace_id", workspaceId).maybeSingle();
	const data = workspaceResult.data;
	if (workspaceResult.error || !data) return c.json(null, 200, PRIVATE_NO_STORE_HEADERS);
	const mode = String(data.provider_restriction_mode ?? "").trim().toLowerCase();
	return c.json({
		isAuthenticated: true,
		privacyEnablePaidMayTrain: Boolean(data.privacy_enable_paid_may_train ?? true),
		privacyEnableFreeMayTrain: Boolean(data.privacy_enable_free_may_train ?? true),
		privacyZdrOnly: Boolean(data.privacy_zdr_only ?? false),
		providerRestrictionMode: ["none", "allowlist", "blocklist"].includes(mode) ? mode : "none",
		providerRestrictionProviderIds: Array.isArray(data.provider_restriction_provider_ids)
			? data.provider_restriction_provider_ids.map((value) => String(value ?? "").trim()).filter(Boolean)
			: [],
		accountProviderRestrictionMode: "none",
		accountProviderRestrictionProviderIds: [],
	}, 200, PRIVATE_NO_STORE_HEADERS);
});

accountSettingsRouter.get("/account/danger", async (c) => {
	const user = await requireUser(c.req.raw, c.env);
	return c.json({ signedIn: Boolean(user) }, 200, PRIVATE_NO_STORE_HEADERS);
});

accountSettingsRouter.delete("/account", async (c) => {
	const user = await requireUser(c.req.raw, c.env);
	if (!user) return c.json({ error: "unauthorized" }, 401, PRIVATE_NO_STORE_HEADERS);
	const dataClient = getDataClient(c.env);
	const identityResult = await dataClient
		.from("resend_contact_identities")
		.select("email")
		.eq("user_id", user.id);
	if (identityResult.error) {
		return c.json({ error: "account_contact_cleanup_failed" }, 503, PRIVATE_NO_STORE_HEADERS);
	}
	const contactEmails = [...new Set([
		user.email,
		...(identityResult.data ?? []).map((identity) => identity.email),
	].map((email) => String(email ?? "").trim().toLowerCase()).filter(Boolean))];
	try {
		for (const email of contactEmails) await deleteResendContact(c.env, email);
	} catch (cleanupError) {
		console.error("account_resend_contact_delete_failed", {
			userId: user.id,
			error: cleanupError instanceof Error ? cleanupError.message : String(cleanupError),
		});
		return c.json({ error: "account_contact_cleanup_failed" }, 503, PRIVATE_NO_STORE_HEADERS);
	}
	const { error } = await dataClient.auth.admin.deleteUser(user.id);
	if (error) return c.json({ error: "account_delete_failed" }, 503, PRIVATE_NO_STORE_HEADERS);
	const avatarKey = ownedProfileAvatarKey(c.env, c.req.raw, user.userMetadata.avatar_url, user.id);
	if (avatarKey && c.env.PROFILE_AVATARS_BUCKET) {
		await c.env.PROFILE_AVATARS_BUCKET.delete(avatarKey).catch((avatarError) => {
			console.error("account_avatar_delete_failed", { userId: user.id, error: String(avatarError) });
		});
	}
	c.executionCtx.waitUntil(notifyAccountDeleted(c.env, { id: user.id, email: user.email }).catch((notificationError) => console.error("account_delete_notification_failed", { userId: user.id, error: String(notificationError) })));
	return c.json({ ok: true }, 200, PRIVATE_NO_STORE_HEADERS);
});

accountSettingsRouter.get("/account/details", async (c) => {
	const user = await requireUser(c.req.raw, c.env);
	if (!user) {
		return c.json({ hasPassword: false, teams: [], user: null }, 200, PRIVATE_NO_STORE_HEADERS);
	}
	const client = getDataClient(c.env);
	const [userResult, teamsResult, ownedTeamsResult, countryResult] = await Promise.all([
		client
			.from("users")
			.select("user_id,display_name,default_workspace_id,obfuscate_info,created_at")
			.eq("user_id", user.id)
			.maybeSingle(),
		client
			.from("workspace_members")
			.select("workspace_id,teams:workspaces(id,name)")
			.eq("user_id", user.id),
		client
			.from("workspaces")
			.select("id,name")
			.eq("owner_user_id", user.id),
		client
			.from("users")
			.select("declared_country_code")
			.eq("user_id", user.id)
			.maybeSingle(),
	]);
	const countryStorageAvailable = !countryResult.error;
	const countryColumnMissing =
		countryResult.error?.code === "42703" ||
		String(countryResult.error?.message ?? "").includes("declared_country_code");
	if (userResult.error || teamsResult.error || ownedTeamsResult.error || (countryResult.error && !countryColumnMissing)) {
		return c.json({ error: "settings_unavailable" }, 503, PRIVATE_NO_STORE_HEADERS);
	}
	const cookieOverride = c.req.query("obfuscateInfo");
	const obfuscateInfo = cookieOverride === "1"
		? true
		: cookieOverride === "0"
			? false
			: Boolean(userResult.data?.obfuscate_info);
	const provider = String(user.appMetadata.provider ?? "").trim();
	const membershipTeams = (teamsResult.data ?? []).flatMap((membership) => {
		const team = Array.isArray(membership.teams)
			? membership.teams[0]
			: membership.teams;
		return team?.id && team?.name ? [{ id: team.id, name: team.name }] : [];
	});
	const teams = Array.from(new Map([
		...membershipTeams,
		...(ownedTeamsResult.data ?? []).flatMap((team) => team?.id && team?.name ? [{ id: team.id, name: team.name }] : []),
	].map((team) => [team.id, team])).values()).sort((left, right) => left.name.localeCompare(right.name));
	return c.json({
		hasPassword: !provider || provider === "email",
		teams,
		user: {
			id: user.id,
			displayName: userResult.data?.display_name ?? null,
			email: user.email,
			defaultWorkspaceId: userResult.data?.default_workspace_id ?? null,
			declaredCountryCode: countryResult.data?.declared_country_code ?? null,
			countryStorageAvailable,
			obfuscateInfo,
			createdAt: userResult.data?.created_at ?? user.createdAt,
		},
	}, 200, PRIVATE_NO_STORE_HEADERS);
});

accountSettingsRouter.get("/account/mfa", async (c) => {
	const user = await requireUser(c.req.raw, c.env);
	if (!user) {
		return c.json({
			hasPassword: false,
			mfaEnabled: false,
			mfaFactorId: null,
			signedIn: false,
		}, 200, PRIVATE_NO_STORE_HEADERS);
	}
	const factor = user.factors.find((candidate) =>
		candidate.factor_type === "totp" && candidate.status === "verified",
	);
	const provider = String(user.appMetadata.provider ?? "").trim();
	return c.json({
		hasPassword: !provider || provider === "email",
		mfaEnabled: Boolean(factor),
		mfaFactorId: factor?.id ?? null,
		signedIn: true,
	}, 200, PRIVATE_NO_STORE_HEADERS);
});

type BroadcastHealthSummaryRow = {
	destination_id: string;
	last_success_at: string | null;
	last_failure_at: string | null;
	last_http_status: number | null;
	last_error: string | null;
	consecutive_failures: number | null;
	delivered_24h: number | string | null;
	failed_24h: number | string | null;
};

function broadcastHealth(row: BroadcastHealthSummaryRow | undefined) {
	if (!row) return null;
	return {
		lastSuccessAt: row.last_success_at ?? null,
		lastFailureAt: row.last_failure_at ?? null,
		lastHttpStatus: row.last_http_status ?? null,
		lastError: row.last_error ?? null,
		consecutiveFailures: Number(row.consecutive_failures ?? 0),
		delivered24h: Number(row.delivered_24h ?? 0),
		failed24h: Number(row.failed_24h ?? 0),
	};
}

accountSettingsRouter.get("/broadcast", async (c) => {
	const workspaceId = c.req.query("workspaceId")?.trim();
	if (!workspaceId) {
		return c.json({
			configuredDestinations: [],
			teamName: null,
			workspaceId: null,
		}, 200, PRIVATE_NO_STORE_HEADERS);
	}
	const context = await requireAccountWorkspace({
		request: c.req.raw,
		env: c.env,
		workspaceId,
	});
	if (!context) return c.json({ error: "forbidden" }, 403, PRIVATE_NO_STORE_HEADERS);
	const [teamResult, configuredResult, healthResult] = await Promise.all([
		context.client.from("workspaces").select("id,name").eq("id", workspaceId).maybeSingle(),
		context.client
			.from("workspace_broadcast_destinations")
			.select("id,destination_id,name,enabled,sampling_rate,updated_at")
			.eq("workspace_id", workspaceId)
			.order("created_at", { ascending: false }),
		context.client.rpc("broadcast_destination_health_summary", { p_workspace_id: workspaceId }),
	]);
	if (teamResult.error) {
		return c.json({ error: "settings_unavailable" }, 503, PRIVATE_NO_STORE_HEADERS);
	}
	if (configuredResult.error && !configuredResult.error.message.includes("workspace_broadcast_destinations")) {
		return c.json({ error: "settings_unavailable" }, 503, PRIVATE_NO_STORE_HEADERS);
	}
	// Health is informational, so the list still loads without it.
	if (healthResult.error) console.error("broadcast_health_summary_failed", { error: healthResult.error.message });
	const health = new Map(((healthResult.error ? [] : healthResult.data ?? []) as BroadcastHealthSummaryRow[])
		.map((row) => [String(row.destination_id), row]));
	return c.json({
		configuredDestinations: (configuredResult.data ?? []).map((row) => ({
			id: row.id,
			destinationId: row.destination_id,
			name: row.name,
			enabled: Boolean(row.enabled),
			samplingRate: Number(row.sampling_rate ?? 1),
			destinationConfig: null,
			updatedAt: row.updated_at ?? null,
			health: broadcastHealth(health.get(String(row.id))),
		})),
		teamName: teamResult.data?.name ?? null,
		workspaceId,
	}, 200, PRIVATE_NO_STORE_HEADERS);
});

accountSettingsRouter.get("/apps", async (c) => {
	const workspaceId = c.req.query("workspaceId")?.trim();
	if (!workspaceId) return c.json({ apps: [] }, 200, PRIVATE_NO_STORE_HEADERS);
	const context = await requireAccountWorkspace({ request: c.req.raw, env: c.env, workspaceId });
	if (!context) return c.json({ error: "forbidden" }, 403, PRIVATE_NO_STORE_HEADERS);
	const selectApps = (columns: string) => context.client
		.from("api_apps")
		.select(columns)
		.eq("workspace_id", workspaceId)
		.order("last_seen", { ascending: false });
	const initial = await selectApps("id,title,app_key,category,docs_url,url,image_url,is_public,is_active,last_seen,created_at");
	let data = initial.data as unknown as Array<Record<string, unknown>> | null;
	let error = initial.error as { message: string } | null;
	if (error && /category|docs_url/i.test(error.message)) {
		const fallback = await selectApps("id,title,app_key,url,image_url,is_public,is_active,last_seen,created_at");
		data = (fallback.data as unknown as Array<Record<string, unknown>> | null)?.map((app) => ({
			...app,
			category: null,
			docs_url: null,
		})) ?? null;
		error = fallback.error as { message: string } | null;
	}
	if (error) return c.json({ error: "settings_unavailable" }, 503, PRIVATE_NO_STORE_HEADERS);
	const apps = (data ?? [])
		.filter((app) =>
			!isInternalApp(app.title, app.app_key) ||
			isPhaseoChatApp(app.title, app.app_key)
		)
		.map((app) => {
			const isPhaseoChat = isPhaseoChatApp(app.title, app.app_key);
			return {
				app_key: String(app.app_key ?? ""),
				category:
					normalizeAppCategories(app.category) ??
					(isPhaseoChat ? "chat,productivity" : null),
				created_at: typeof app.created_at === "string" ? app.created_at : null,
				docs_url: typeof app.docs_url === "string" ? app.docs_url : null,
				id: String(app.id ?? ""),
				image_url: typeof app.image_url === "string" ? app.image_url : null,
				is_active: app.is_active === true,
				is_managed: isInternalApp(app.title, app.app_key),
				is_public: app.is_public === true,
				last_seen: typeof app.last_seen === "string" ? app.last_seen : null,
				title: String(app.title ?? ""),
				url: isPhaseoChat
					? "https://phaseo.app/chat"
					: typeof app.url === "string"
						? app.url
						: null,
			};
		});
	return c.json({ apps }, 200, PRIVATE_NO_STORE_HEADERS);
});

/** Editing, publishing and merging apps is for workspace owners and admins. */
function canManageApps(context: { role: string }) { return ["owner", "admin"].includes(context.role.toLowerCase()); }

/** The normalised URL when it is http(s), otherwise null. */
function httpUrl(value: string): string | null {
	try { const url = new URL(value); return ["http:", "https:"].includes(url.protocol) ? url.toString() : null; } catch { return null; }
}

accountSettingsRouter.put("/apps/:appId", async (c) => {
	const user = await requireUser(c.req.raw, c.env);
	if (!user) return c.json({ error: "unauthorized" }, 401, PRIVATE_NO_STORE_HEADERS);
	const client = getDataClient(c.env);
	const appId = c.req.param("appId");
	const existing = await client.from("api_apps").select("id,workspace_id,title,app_key").eq("id", appId).maybeSingle();
	if (existing.error) return c.json({ error: "settings_unavailable" }, 503, PRIVATE_NO_STORE_HEADERS);
	if (!existing.data?.workspace_id) return c.json({ error: "not_found" }, 404, PRIVATE_NO_STORE_HEADERS);
	const context = await requireAccountWorkspace({ request: c.req.raw, env: c.env, workspaceId: existing.data.workspace_id });
	if (!context) return c.json({ error: "forbidden" }, 403, PRIVATE_NO_STORE_HEADERS);
	if (!canManageApps(context)) return c.json({ error: "forbidden" }, 403, PRIVATE_NO_STORE_HEADERS);
	if (isInternalApp(existing.data.title, existing.data.app_key)) return c.json({ error: "managed_app" }, 403, PRIVATE_NO_STORE_HEADERS);
	const body: Record<string, unknown> = await c.req.json<Record<string, unknown>>().catch(() => ({}));
	const update: Record<string, unknown> = {};
	if (typeof body.title === "string") { const value = body.title.trim(); if (!value) return c.json({ error: "invalid_title" }, 400, PRIVATE_NO_STORE_HEADERS); update.title = value; }
	if (body.url === null) update.url = "about:blank";
	else if (typeof body.url === "string") {
		const value = body.url.trim();
		if (!value || value.toLowerCase() === "about:blank") update.url = "about:blank";
		else if (!httpUrl(value)) return c.json({ error: "invalid_url" }, 400, PRIVATE_NO_STORE_HEADERS);
		else update.url = value;
	}
	for (const field of ["docs_url", "image_url"] as const) {
		if (body[field] === null) update[field] = null;
		else if (typeof body[field] === "string") {
			const value = body[field].trim();
			if (!value) update[field] = null;
			else { const url = httpUrl(value); if (!url) return c.json({ error: `invalid_${field}` }, 400, PRIVATE_NO_STORE_HEADERS); update[field] = url; }
		}
	}
	if (typeof body.is_public === "boolean") update.is_public = body.is_public;
	if (typeof body.is_active === "boolean") update.is_active = body.is_active;
	if (Object.prototype.hasOwnProperty.call(body, "category")) update.category = normalizeAppCategories(body.category);
	let updatedApp: Record<string, unknown> | null = null;
	if (Object.keys(update).length) {
		const updateApp = (values: Record<string, unknown>) => context.client
			.from("api_apps")
			.update(values)
			.eq("id", appId)
			.eq("workspace_id", context.workspaceId)
			.select("id,is_public,is_active,image_url")
			.maybeSingle();
		const result = await updateApp(update);
		// Apps are identified by URL within a workspace (api_apps_workspace_id_url_key), so a second app
		// can't take a URL another app has, including "no URL" (about:blank).
		if (result.error?.code === "23505" && String(result.error.message ?? "").includes("api_apps_workspace_id_url_key")) {
			return c.json({ error: "app_url_in_use", message: "Another app in this workspace already uses this URL" }, 409, PRIVATE_NO_STORE_HEADERS);
		}
		if (result.error) return c.json({ error: "settings_unavailable" }, 503, PRIVATE_NO_STORE_HEADERS);
		if (!result.data) return c.json({ error: "app_not_updated" }, 409, PRIVATE_NO_STORE_HEADERS);
		updatedApp = result.data as Record<string, unknown>;
	}
	const cache = await purgeWorkerCacheTags(c.executionCtx, ["web-api-apps", "web-api-app-ids", "web-api-app-images", "web-api-app-rankings", "web-api-landing", `web-api-app-${encodeURIComponent(appId).replace(/%/g, "")}`]);
	return c.json({ success: true, app: updatedApp, cache }, 200, PRIVATE_NO_STORE_HEADERS);
});

accountSettingsRouter.post("/apps/:sourceAppId/merge", async (c) => {
	const user = await requireUser(c.req.raw, c.env);
	if (!user) return c.json({ error: "unauthorized" }, 401, PRIVATE_NO_STORE_HEADERS);
	const sourceAppId = c.req.param("sourceAppId");
	const body: { targetAppId?: string } = await c.req.json<{ targetAppId?: string }>().catch(() => ({}));
	const targetAppId = String(body.targetAppId ?? "").trim();
	if (!targetAppId || targetAppId === sourceAppId) return c.json({ error: "invalid_target" }, 400, PRIVATE_NO_STORE_HEADERS);
	const client = getDataClient(c.env);
	const apps = await client.from("api_apps").select("id,workspace_id,title,app_key").in("id", [sourceAppId, targetAppId]);
	if (apps.error || (apps.data?.length ?? 0) !== 2) return c.json({ error: "not_found" }, 404, PRIVATE_NO_STORE_HEADERS);
	const workspaceId = apps.data![0].workspace_id;
	if (!workspaceId || !apps.data!.every((app) => app.workspace_id === workspaceId)) return c.json({ error: "invalid_target" }, 400, PRIVATE_NO_STORE_HEADERS);
	const context = await requireAccountWorkspace({ request: c.req.raw, env: c.env, workspaceId });
	if (!context) return c.json({ error: "forbidden" }, 403, PRIVATE_NO_STORE_HEADERS);
	if (!canManageApps(context)) return c.json({ error: "forbidden" }, 403, PRIVATE_NO_STORE_HEADERS);
	if (apps.data!.some((app) => isInternalApp(app.title, app.app_key))) return c.json({ error: "managed_app" }, 403, PRIVATE_NO_STORE_HEADERS);
	const merged = await context.client.rpc("merge_v2_gateway_app_history", {
		p_workspace_id: workspaceId,
		p_source_app_id: sourceAppId,
		p_target_app_id: targetAppId,
	});
	if (merged.error) return c.json({ error: "settings_unavailable" }, 503, PRIVATE_NO_STORE_HEADERS);
	const dynamic = [sourceAppId, targetAppId].map((id) => `web-api-app-${encodeURIComponent(id).replace(/%/g, "")}`);
	const cache = await purgeWorkerCacheTags(c.executionCtx, ["web-api-apps", "web-api-app-ids", "web-api-app-images", "web-api-app-rankings", "web-api-landing", ...dynamic]);
	return c.json({ success: true, merge: merged.data ?? null, cache }, 200, PRIVATE_NO_STORE_HEADERS);
});

accountSettingsRouter.get("/authorized-apps", async (c) => {
	const user = await requireUser(c.req.raw, c.env);
	if (!user) {
		return c.json({ authorizedApps: [], signedIn: false, userId: null }, 200, PRIVATE_NO_STORE_HEADERS);
	}
	const client = getDataClient(c.env);
	const authorizationsResult = await client
		.from("oauth_authorizations")
		.select("id,client_id,workspace_id,scopes,created_at,last_used_at")
		.eq("user_id", user.id)
		.is("revoked_at", null)
		.order("last_used_at", { ascending: false, nullsFirst: false });
	if (authorizationsResult.error) {
		return c.json({ error: "settings_unavailable" }, 503, PRIVATE_NO_STORE_HEADERS);
	}
	const authorizations = authorizationsResult.data ?? [];
	const clientIds = Array.from(new Set(authorizations.map((row) => String(row.client_id ?? "")).filter(Boolean)));
	const workspaceIds = Array.from(new Set(authorizations.map((row) => String(row.workspace_id ?? "")).filter(Boolean)));
	const [appsResult, workspacesResult] = await Promise.all([
		clientIds.length
			? client.from("oauth_app_metadata").select("client_id,name,description,logo_url,homepage_url,allowed_scopes").in("client_id", clientIds)
			: Promise.resolve({ data: [], error: null }),
		workspaceIds.length
			? client.from("workspaces").select("id,name").in("id", workspaceIds)
			: Promise.resolve({ data: [], error: null }),
	]);
	if (appsResult.error || workspacesResult.error) {
		return c.json({ error: "settings_unavailable" }, 503, PRIVATE_NO_STORE_HEADERS);
	}
	const appsById = new Map((appsResult.data ?? []).map((app) => [app.client_id, app]));
	const workspacesById = new Map((workspacesResult.data ?? []).map((workspace) => [workspace.id, workspace]));
	const authorizedApps = authorizations.map((authorization) => {
		const app = appsById.get(authorization.client_id);
		const isPhaseoCli = authorization.client_id === "phaseo_cli" || authorization.client_id === "aistats_cli";
		const grantedScopes = Array.isArray(authorization.scopes) ? authorization.scopes.map(String) : [];
		const allowedScopes = Array.isArray(app?.allowed_scopes)
			? app.allowed_scopes.map(String)
			: isPhaseoCli ? [...PHASEO_CLI_SCOPES] : [];
		return {
			authorization_id: authorization.id,
			app_client_id: authorization.client_id,
			app_name: app?.name ?? (isPhaseoCli ? "Phaseo CLI" : "OAuth application"),
			app_description: app?.description ?? (isPhaseoCli ? "The official Phaseo command-line interface." : null),
			app_logo_url: app?.logo_url ?? null,
			app_homepage_url: app?.homepage_url ?? (isPhaseoCli ? "https://phaseo.app/docs/v1/developers/cli-and-mcp" : null),
			app_is_identified: Boolean(app) || isPhaseoCli,
			scopes: grantedScopes,
			additional_scopes: allowedScopes.filter((scope) => !grantedScopes.includes(scope)),
			team_name: workspacesById.get(authorization.workspace_id)?.name ?? "Unknown workspace",
			authorized_at: authorization.created_at,
			last_used_at: authorization.last_used_at,
		};
	});
	return c.json({ authorizedApps, signedIn: true, userId: user.id }, 200, PRIVATE_NO_STORE_HEADERS);
});

accountSettingsRouter.get("/authorized-apps/:authorizationId", async (c) => {
	const user = await requireUser(c.req.raw, c.env);
	if (!user) return c.json({ error: "unauthorized" }, 401, PRIVATE_NO_STORE_HEADERS);
	const result = await getDataClient(c.env).from("oauth_authorizations").select("id,client_id,workspace_id,scopes,created_at,last_used_at").eq("id", c.req.param("authorizationId")).eq("user_id", user.id).maybeSingle();
	if (result.error) return c.json({ error: "settings_unavailable" }, 503, PRIVATE_NO_STORE_HEADERS);
	if (!result.data) return c.json({ error: "not_found" }, 404, PRIVATE_NO_STORE_HEADERS);
	return c.json({ authorization: result.data }, 200, PRIVATE_NO_STORE_HEADERS);
});

/** A Postgres array literal, so a text[] column can be matched exactly. */
function textArrayLiteral(values: string[]): string {
	return `{${values.map((value) => `"${value.replace(/["\\]/g, "\\$&")}"`).join(",")}}`;
}

accountSettingsRouter.patch("/authorized-apps/:authorizationId/scopes", async (c) => {
	const user = await requireUser(c.req.raw, c.env);
	if (!user) return c.json({ error: "unauthorized" }, 401, PRIVATE_NO_STORE_HEADERS);
	const body = await c.req.json<{ scopes?: unknown }>().catch(() => null);
	if (!body || !Array.isArray(body.scopes)) {
		return c.json({ error: "invalid_scopes" }, 400, PRIVATE_NO_STORE_HEADERS);
	}
	const scopes: string[] = Array.from(new Set<string>(
		body.scopes
			.map((scope) => typeof scope === "string" ? scope.trim() : "")
			.filter((scope): scope is string => Boolean(scope)),
	));
	if (scopes.length === 0) {
		return c.json({ error: "at_least_one_scope_required" }, 400, PRIVATE_NO_STORE_HEADERS);
	}
	const client = getDataClient(c.env);
	const existing = await client
		.from("oauth_authorizations")
		.select("id,scopes")
		.eq("id", c.req.param("authorizationId"))
		.eq("user_id", user.id)
		.is("revoked_at", null)
		.maybeSingle();
	if (existing.error) return c.json({ error: "settings_unavailable" }, 503, PRIVATE_NO_STORE_HEADERS);
	if (!existing.data) return c.json({ error: "not_found" }, 404, PRIVATE_NO_STORE_HEADERS);
	const storedScopes: string[] = Array.isArray(existing.data.scopes) ? existing.data.scopes.map(String) : [];
	const currentScopes = new Set(storedScopes);
	if (scopes.some((scope) => !currentScopes.has(scope))) {
		return c.json({ error: "scopes_can_only_be_reduced" }, 400, PRIVATE_NO_STORE_HEADERS);
	}
	// Only while the stored scopes are still the ones checked above: otherwise a reduction checked against an
	// old read could put back a scope that was removed in the meantime.
	const updated = await client
		.from("oauth_authorizations")
		.update({ scopes })
		.eq("id", existing.data.id)
		.eq("user_id", user.id)
		.is("revoked_at", null)
		.eq("scopes", textArrayLiteral(storedScopes))
		.select("id");
	if (updated.error) return c.json({ error: "settings_unavailable" }, 503, PRIVATE_NO_STORE_HEADERS);
	if (!updated.data?.length) {
		return c.json({ error: "scopes_changed", message: "This app's access changed since it was loaded. Reload and try again." }, 409, PRIVATE_NO_STORE_HEADERS);
	}
	return c.json({ success: true, scopes }, 200, PRIVATE_NO_STORE_HEADERS);
});

accountSettingsRouter.post("/authorized-apps/:authorizationId/reauthorize", async (c) => {
	const user = await requireUser(c.req.raw, c.env);
	if (!user) return c.json({ error: "unauthorized" }, 401, PRIVATE_NO_STORE_HEADERS);
	const body = await c.req.json<{ scopes?: unknown }>().catch(() => null);
	if (!body || !Array.isArray(body.scopes)) {
		return c.json({ error: "invalid_scopes" }, 400, PRIVATE_NO_STORE_HEADERS);
	}
	const scopes: string[] = Array.from(new Set<string>(
		body.scopes
			.map((scope) => typeof scope === "string" ? scope.trim() : "")
			.filter((scope): scope is string => Boolean(scope)),
	));
	const client = getDataClient(c.env);
	const existing = await client
		.from("oauth_authorizations")
		.select("id,client_id,scopes")
		.eq("id", c.req.param("authorizationId"))
		.eq("user_id", user.id)
		.is("revoked_at", null)
		.maybeSingle();
	if (existing.error) return c.json({ error: "settings_unavailable" }, 503, PRIVATE_NO_STORE_HEADERS);
	if (!existing.data) return c.json({ error: "not_found" }, 404, PRIVATE_NO_STORE_HEADERS);
	if (!["phaseo_cli", "aistats_cli"].includes(String(existing.data.client_id))) {
		return c.json({ error: "client_reauthorization_required" }, 400, PRIVATE_NO_STORE_HEADERS);
	}
	const currentScopes = Array.isArray(existing.data.scopes) ? existing.data.scopes.map(String) : [];
	if (
		scopes.length === 0 ||
		currentScopes.some((scope) => !scopes.includes(scope)) ||
		scopes.some((scope) => !PHASEO_CLI_SCOPE_SET.has(scope))
	) {
		return c.json({ error: "invalid_reauthorization_scopes" }, 400, PRIVATE_NO_STORE_HEADERS);
	}
	const updated = await client
		.from("oauth_authorizations")
		.update({ scopes, revoked_at: null })
		.eq("id", existing.data.id)
		.eq("user_id", user.id);
	if (updated.error) return c.json({ error: "settings_unavailable" }, 503, PRIVATE_NO_STORE_HEADERS);
	return c.json({ success: true, scopes, applies_on_next_refresh: true }, 200, PRIVATE_NO_STORE_HEADERS);
});

accountSettingsRouter.delete("/authorized-apps/:authorizationId", async (c) => {
	const user = await requireUser(c.req.raw, c.env);
	if (!user) return c.json({ error: "unauthorized" }, 401, PRIVATE_NO_STORE_HEADERS);
	const result = await getDataClient(c.env).from("oauth_authorizations").update({ revoked_at: new Date().toISOString() }).eq("id", c.req.param("authorizationId")).eq("user_id", user.id);
	if (result.error) return c.json({ error: "settings_unavailable" }, 503, PRIVATE_NO_STORE_HEADERS);
	return c.json({ success: true }, 200, PRIVATE_NO_STORE_HEADERS);
});

accountSettingsRouter.get("/oauth-apps", async (c) => {
	const workspaceId = c.req.query("workspaceId")?.trim();
	const user = await requireUser(c.req.raw, c.env);
	if (!user) {
		return c.json({ initialTeamId: null, oauthApps: [], signedIn: false }, 200, PRIVATE_NO_STORE_HEADERS);
	}
	if (!workspaceId) {
		return c.json({ initialTeamId: null, oauthApps: [], signedIn: true }, 200, PRIVATE_NO_STORE_HEADERS);
	}
	const context = await requireAccountWorkspace({ request: c.req.raw, env: c.env, workspaceId });
	if (!context) return c.json({ error: "forbidden" }, 403, PRIVATE_NO_STORE_HEADERS);
	const { data, error } = await context.client
		.from("oauth_apps_with_stats")
		.select("*")
		.eq("workspace_id", workspaceId)
		.order("created_at", { ascending: false });
	if (error) return c.json({ error: "settings_unavailable" }, 503, PRIVATE_NO_STORE_HEADERS);
	return c.json({ initialTeamId: workspaceId, oauthApps: data ?? [], signedIn: true }, 200, PRIVATE_NO_STORE_HEADERS);
});

/** A user's name and email as their OAuth grant shares them: the name with `profile`, the email with `email` (as userinfo does). */
export function sharedOAuthIdentity(entry: Record<string, unknown>): { full_name: string | null; email: string | null } {
	const scopes = Array.isArray(entry.scopes) ? entry.scopes : [];
	const raw = Array.isArray(entry.users) ? entry.users[0] : entry.users;
	const profile = raw && typeof raw === "object" ? raw as Record<string, unknown> : {};
	return {
		full_name: scopes.includes("profile") && typeof profile.full_name === "string" ? profile.full_name : null,
		email: scopes.includes("email") && typeof profile.email === "string" ? profile.email : null,
	};
}

accountSettingsRouter.get("/oauth-apps/:clientId", async (c) => {
	const user = await requireUser(c.req.raw, c.env);
	if (!user) return c.json({ authorizations: [], currentUserId: null, oauthApp: null, recentRequests: [], signedIn: false, usageStats: [], userDirectory: [] }, 200, PRIVATE_NO_STORE_HEADERS);
	const clientId = c.req.param("clientId");
	const client = getDataClient(c.env);
	const appResult = await client.from("oauth_apps_with_stats").select("*").eq("client_id", clientId).maybeSingle();
	if (appResult.error) return c.json({ error: "settings_unavailable" }, 503, PRIVATE_NO_STORE_HEADERS);
	if (!appResult.data) return c.json({ authorizations: [], currentUserId: user.id, oauthApp: null, recentRequests: [], signedIn: true, usageStats: [], userDirectory: [] }, 200, PRIVATE_NO_STORE_HEADERS);
	const workspaceId = String(appResult.data.workspace_id ?? "").trim();
	const context = await requireAccountWorkspace({ request: c.req.raw, env: c.env, workspaceId });
	if (!context) return c.json({ error: "forbidden" }, 403, PRIVATE_NO_STORE_HEADERS);
	const thirtyDaysAgo = new Date();
	thirtyDaysAgo.setUTCDate(thirtyDaysAgo.getUTCDate() - 30);
	// The people who authorized an app usually belong to other workspaces. Only the app's owners and
	// admins (who manage it) see its users and their requests, and only what each user agreed to share
	// with the app. Other members see the app and its daily totals.
	if (!["owner", "admin"].includes(context.role.toLowerCase())) {
		const usage = await client.from("gateway_requests").select("created_at,success,cost_nanos").eq("oauth_client_id", clientId).eq("auth_method", "oauth").gte("created_at", thirtyDaysAgo.toISOString()).order("created_at", { ascending: true });
		if (usage.error) return c.json({ error: "settings_unavailable" }, 503, PRIVATE_NO_STORE_HEADERS);
		return c.json({ authorizations: [], canViewUsers: false, currentUserId: user.id, oauthApp: appResult.data, recentRequests: [], signedIn: true, usageStats: usage.data ?? [], userDirectory: [] }, 200, PRIVATE_NO_STORE_HEADERS);
	}
	const [authorizationsResult, usageResult, recentResult, usersResult] = await Promise.all([
		client.from("oauth_authorizations").select("id,user_id,scopes,created_at,last_used_at,users:user_id(user_id,full_name,email)").eq("client_id", clientId).is("revoked_at", null).order("last_used_at", { ascending: false, nullsFirst: false }).limit(10),
		client.from("gateway_requests").select("created_at,success,cost_nanos").eq("oauth_client_id", clientId).eq("auth_method", "oauth").gte("created_at", thirtyDaysAgo.toISOString()).order("created_at", { ascending: true }),
		client.from("gateway_requests").select("request_id,created_at,oauth_user_id,endpoint,model_id,provider,success,status_code,error_code,cost_nanos,latency_ms").eq("oauth_client_id", clientId).eq("auth_method", "oauth").order("created_at", { ascending: false }).limit(250),
		client.from("oauth_authorizations").select("user_id,scopes,users:user_id(user_id,full_name,email)").eq("client_id", clientId).is("revoked_at", null).order("last_used_at", { ascending: false, nullsFirst: false }),
	]);
	if ([authorizationsResult, usageResult, recentResult, usersResult].some((result) => result.error)) return c.json({ error: "settings_unavailable" }, 503, PRIVATE_NO_STORE_HEADERS);
	const userDirectory = new Map<string, { user_id: string; full_name: string | null; email: string | null }>();
	for (const entry of usersResult.data ?? []) {
		const userId = String(entry.user_id ?? "").trim();
		if (!userId || userDirectory.has(userId)) continue;
		userDirectory.set(userId, { user_id: userId, ...sharedOAuthIdentity(entry) });
	}
	const authorizations = (authorizationsResult.data ?? []).map((entry: Record<string, unknown>) => ({
		id: entry.id,
		created_at: entry.created_at ?? null,
		last_used_at: entry.last_used_at ?? null,
		users: sharedOAuthIdentity(entry),
	}));
	return c.json({ authorizations, canViewUsers: true, currentUserId: user.id, oauthApp: appResult.data, recentRequests: recentResult.data ?? [], signedIn: true, usageStats: usageResult.data ?? [], userDirectory: Array.from(userDirectory.values()) }, 200, PRIVATE_NO_STORE_HEADERS);
});

accountSettingsRouter.get("/management-api-keys", async (c) => {
	const workspaceId = c.req.query("workspaceId")?.trim();
	if (!workspaceId) {
		const user = await requireUser(c.req.raw, c.env);
		return c.json({ currentUserId: user?.id, teamsWithKeys: [], workspace: null }, 200, PRIVATE_NO_STORE_HEADERS);
	}
	const context = await requireAccountWorkspace({ request: c.req.raw, env: c.env, workspaceId });
	if (!context || !["owner", "admin"].includes(context.role.toLowerCase())) {
		return c.json({ error: "forbidden" }, 403, PRIVATE_NO_STORE_HEADERS);
	}
	const [workspaceResult, keysResult] = await Promise.all([
		context.client.from("workspaces").select("id,name").eq("id", workspaceId).maybeSingle(),
		context.client.from("management_keys").select("*").eq("workspace_id", workspaceId).order("created_at", { ascending: false }),
	]);
	if (workspaceResult.error || keysResult.error) {
		return c.json({ error: "settings_unavailable" }, 503, PRIVATE_NO_STORE_HEADERS);
	}
	const workspace = {
		id: workspaceId,
		name: String(workspaceResult.data?.name ?? "").trim() || "Current Workspace",
	};
	return c.json({
		currentUserId: context.user.id,
		teamsWithKeys: [{ ...workspace, keys: (keysResult.data ?? []).map(keyDisplayData) }],
		workspace,
	}, 200, PRIVATE_NO_STORE_HEADERS);
});

accountSettingsRouter.get("/byok", async (c) => {
	const workspaceId = c.req.query("workspaceId")?.trim();
	const now = new Date();
	const nextMonthStart = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1));
	const empty = {
		fallbackEnabled: false,
		freeRemaining: BYOK_MONTHLY_FREE_REQUESTS,
		keyEntries: [],
		legacyHiddenTotal: 0,
		monthlyRequestCount: 0,
		nextMonthStartIso: nextMonthStart.toISOString(),
		paidTierRequests: 0,
		workspaceId: null,
	};
	if (!workspaceId) return c.json(empty, 200, PRIVATE_NO_STORE_HEADERS);
	const context = await requireAccountWorkspace({ request: c.req.raw, env: c.env, workspaceId });
	if (!context) return c.json({ error: "forbidden" }, 403, PRIVATE_NO_STORE_HEADERS);
	const monthStart = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
	const timestamp = now.toISOString();
	const [keysResult, usageResult, settingsResult, providers] = await Promise.all([
		context.client.from("byok_keys")
			.select("id,provider_id,name,prefix,suffix,created_at,last_used_at,enabled,always_use,routing_mode,sort_order,verification_status,error_message,allowed_model_slugs,allowed_api_key_ids")
			.eq("workspace_id", workspaceId)
			.order("routing_mode", { ascending: true })
			.order("sort_order", { ascending: true })
			.order("created_at", { ascending: true }),
		context.client.from("workspace_byok_monthly_usage")
			.select("month_start,request_count").eq("workspace_id", workspaceId)
			.gte("month_start", monthStart.toISOString()).lt("month_start", nextMonthStart.toISOString())
			.order("month_start", { ascending: false }).limit(1),
		context.client.from("workspace_settings")
			.select("byok_fallback_enabled,beta_channel_enabled,alpha_channel_enabled")
			.eq("workspace_id", workspaceId)
			.maybeSingle(),
		// Keep the outer join so the directory also includes unavailable offers.
		context.client.from("v2_providers")
			.select("provider_slug,name,status,offer_label,offer_scope,routable,routing_enabled,listing:metadata->>directory_listing,routes:v2_model_provider_routes(override:metadata->>external_routing_override,model:v2_models!inner(hidden,status),prices:v2_pricing_skus!inner(status))")
			.in("status", ["active", "external", "beta", "alpha", "not_ready"])
			.not("provider_slug", "in", "(inception,inceptron,nextbit)")
			.eq("routes.routing_enabled", true)
			.eq("routes.phaseo_status", "enabled")
			.eq("routes.access_scope", "public")
			.eq("routes.is_stealth", false)
			.eq("routes.model.hidden", false)
			.in("routes.model.status", ["active", "available", "deprecated", "retired"])
			.in("routes.status", ["active", "degraded"])
			.in("routes.credential_mode", ["managed_and_byok", "byok_only"])
			.or("effective_from.is.null,effective_from.lte." + timestamp, { referencedTable: "routes" })
			.or("effective_to.is.null,effective_to.gt." + timestamp, { referencedTable: "routes" })
			.eq("routes.prices.status", "active")
			.lte("routes.prices.effective_from", timestamp)
			.or("effective_to.is.null,effective_to.gt." + timestamp, { referencedTable: "routes.prices" })
			.limit(1, { referencedTable: "routes.prices" }),
	]);
	if (keysResult.error || usageResult.error || settingsResult.error || providers.error) {
		return c.json({ error: "settings_unavailable" }, 503, PRIVATE_NO_STORE_HEADERS);
	}
	const keyEntries = (keysResult.data ?? []).map((row) => ({
			id: row.id,
			providerId: row.provider_id,
			name: row.name,
			...(row.prefix ? { prefix: row.prefix } : {}),
			...(row.suffix ? { suffix: row.suffix } : {}),
			createdAt: row.created_at,
			lastUsedAt: typeof row.last_used_at === "string" ? row.last_used_at : null,
			enabled: row.enabled,
			alwaysUse: row.always_use,
			routingMode: row.routing_mode === "priority" ? "priority" : "fallback",
			sortOrder: Number(row.sort_order ?? 0),
			verificationStatus: typeof row.verification_status === "string" ? row.verification_status : null,
			errorMessage: typeof row.error_message === "string" ? row.error_message : null,
			allowedModelSlugs: Array.isArray(row.allowed_model_slugs) ? row.allowed_model_slugs.map(String) : [],
			allowedApiKeyIds: Array.isArray(row.allowed_api_key_ids) ? row.allowed_api_key_ids.map(String) : [],
		}));
	const betaEnabled = settingsResult.data?.beta_channel_enabled === true;
	const alphaEnabled = betaEnabled && settingsResult.data?.alpha_channel_enabled === true;
	const visibleProviders = (providers.data ?? []).filter(provider => {
		if (provider.status === "beta") return betaEnabled;
		if (provider.status === "alpha") return alphaEnabled;
		return provider.status !== "not_ready" || provider.listing === "true";
	});
	const monthlyRequestCount = Number(usageResult.data?.[0]?.request_count ?? 0);
	return c.json({
		fallbackEnabled: settingsResult.data?.byok_fallback_enabled === true,
		freeRemaining: Math.max(0, BYOK_MONTHLY_FREE_REQUESTS - monthlyRequestCount),
		keyEntries,
		legacyHiddenTotal: 0,
		monthlyRequestCount,
		nextMonthStartIso: nextMonthStart.toISOString(),
		providers: visibleProviders.map((provider) => ({
			id: provider.provider_slug,
			name: provider.name,
			label: provider.offer_label,
			regional: provider.offer_scope === "regional",
			external: provider.status === "external",
			available: provider.status !== "not_ready" && provider.routable && provider.routing_enabled &&
				provider.routes.some((route: { override: string | null }) =>
					provider.status !== "external" || route.override === "true"),
		})),
		paidTierRequests: Math.max(0, monthlyRequestCount - BYOK_MONTHLY_FREE_REQUESTS),
		workspaceId,
	}, 200, PRIVATE_NO_STORE_HEADERS);
});

accountSettingsRouter.get("/keys", async (c) => {
	const user = await requireUser(c.req.raw, c.env);
	if (!user) {
		return c.json({
			currentUserId: undefined,
			initialWorkspaceId: null,
			teamsWithKeys: [],
			workspaces: [],
		}, 200, PRIVATE_NO_STORE_HEADERS);
	}
	const client = getDataClient(c.env);
	const userClient = getAuthenticatedDataClient(c.env, c.req.raw);
	if (!userClient) return c.json({ error: "unauthorized" }, 401, PRIVATE_NO_STORE_HEADERS);
	const [membershipsResult, ownedResult] = await Promise.all([
		client.from("workspace_members").select("workspace_id").eq("user_id", user.id),
		client.from("workspaces").select("id").eq("owner_user_id", user.id),
	]);
	if (membershipsResult.error || ownedResult.error) {
		return c.json({ error: "settings_unavailable" }, 503, PRIVATE_NO_STORE_HEADERS);
	}
	const accessibleIds = Array.from(new Set([
		...(membershipsResult.data ?? []).map((row) => String(row.workspace_id ?? "").trim()),
		...(ownedResult.data ?? []).map((row) => String(row.id ?? "").trim()),
	].filter(Boolean)));
	let workspaces: Array<{ id: string; name: string }> = [];
	if (accessibleIds.length) {
		const workspacesResult = await client.from("workspaces").select("id,name").in("id", accessibleIds);
		if (workspacesResult.error) {
			return c.json({ error: "settings_unavailable" }, 503, PRIVATE_NO_STORE_HEADERS);
		}
		workspaces = (workspacesResult.data ?? [])
			.map((row) => ({ id: String(row.id ?? "").trim(), name: String(row.name ?? "").trim() }))
			.filter((row) => row.id && row.name);
	}
	const requestedWorkspaceId = c.req.query("workspaceId")?.trim();
	const initialWorkspaceId = requestedWorkspaceId && accessibleIds.includes(requestedWorkspaceId)
		? requestedWorkspaceId
		: workspaces[0]?.id ?? null;
	let keys: Array<Record<string, unknown>> = [];
	const observedAt = Date.now();
	if (initialWorkspaceId) {
		const [keysResult, usageResult] = await Promise.all([
			// Workload identity keys have no secret and are managed on Settings → Trusted workloads.
			client.from("keys").select("*").eq("workspace_id", initialWorkspaceId)
				.neq("status", "deleted").neq("name", "__chat_route_managed_key__").neq("name", SLACK_AGENT_MANAGED_KEY_NAME)
				.neq("key_kind", "workload_identity"),
			// get_workspace_key_usage only returns daily totals in production, which left
			// weekly and monthly limits at zero. This service-only RPC uses the gateway's
			// UTC day/week/month windows; membership in this workspace was checked above.
			client.rpc("gateway_workspace_key_usage", {
				p_workspace_id: initialWorkspaceId,
			}),
		]);
		if (keysResult.error) {
			return c.json({ error: "settings_unavailable" }, 503, PRIVATE_NO_STORE_HEADERS);
		}
		const usageByKey = new Map<string, Record<string, unknown>>();
		if (!usageResult.error) {
			for (const row of usageResult.data ?? []) {
				const keyId = typeof row.key_id === "string" ? row.key_id : null;
				if (!keyId) continue;
				usageByKey.set(keyId, {
					current_usage_daily: Number(row.daily_request_count ?? 0) || 0,
					current_usage_weekly: Number(row.weekly_request_count ?? 0) || 0,
					current_usage_monthly: Number(row.monthly_request_count ?? 0) || 0,
					current_usage_daily_cost_nanos: Number(row.daily_cost_nanos ?? 0) || 0,
					current_usage_weekly_cost_nanos: Number(row.weekly_cost_nanos ?? 0) || 0,
					current_usage_monthly_cost_nanos: Number(row.monthly_cost_nanos ?? 0) || 0,
					usage_last_used_at: typeof row.last_used_at === "string" ? row.last_used_at : null,
				});
			}
		}
		keys = (keysResult.data as unknown as Array<Record<string, unknown>> ?? []).map((key) => {
			const usage = usageByKey.get(String(key.id ?? "")) ?? {};
			const usageLastUsed = usage.usage_last_used_at;
			const { usage_last_used_at: _ignored, ...usageFields } = usage;
			return {
				...keyDisplayData(key),
				current_usage_daily: 0,
				current_usage_weekly: 0,
				current_usage_monthly: 0,
				current_usage_daily_cost_nanos: 0,
				current_usage_weekly_cost_nanos: 0,
				current_usage_monthly_cost_nanos: 0,
				...usageFields,
				last_used_at: typeof key.last_used_at === "string" && key.last_used_at
					? key.last_used_at
					: usageLastUsed ?? null,
			};
		});
	}
	const activeWorkspace = workspaces.find((workspace) => workspace.id === initialWorkspaceId);
	return c.json({
		currentUserId: user.id,
		initialWorkspaceId,
		observedAt,
		teamsWithKeys: activeWorkspace ? [{ ...activeWorkspace, keys }] : [],
		workspaces,
	}, 200, PRIVATE_NO_STORE_HEADERS);
});

accountSettingsRouter.get("/credits/onboarding", async (c) => {
	const user = await requireUser(c.req.raw, c.env);
	const signerName = user
		? String(user.userMetadata.full_name ?? user.userMetadata.name ?? user.email?.split("@")[0] ?? "Authorized Signer").trim()
		: "Authorized Signer";
	const workspaceId = c.req.query("workspaceId")?.trim();
	const empty = {
		canAccessOnboarding: false,
		canManageBilling: false,
		currentBillingMode: "wallet" as const,
		initialBillingDay: 1,
		initialPaymentTermsDays: 30 as const,
		invoiceProfileEnabled: false,
		signedIn: Boolean(user),
		signerName,
		team: null,
		workspaceId: workspaceId ?? null,
	};
	if (!user || !workspaceId) return c.json(empty, 200, PRIVATE_NO_STORE_HEADERS);
	const context = await requireAccountWorkspace({ request: c.req.raw, env: c.env, workspaceId });
	if (!context) return c.json({ error: "forbidden" }, 403, PRIVATE_NO_STORE_HEADERS);
	// Invoice profiles are no longer stored in Phaseo (Stripe is the source of
	// truth), so the onboarding form starts from its defaults.
	const teamResult = await context.client.from("workspaces")
		.select("name,tier,billing_mode,invoice_onboarding_status")
		.eq("id", workspaceId).maybeSingle();
	if (teamResult.error) {
		return c.json({ error: "settings_unavailable" }, 503, PRIVATE_NO_STORE_HEADERS);
	}
	if (!teamResult.data) return c.json(empty, 200, PRIVATE_NO_STORE_HEADERS);
	const billingMode = teamResult.data.billing_mode === "invoice" ? "invoice" : "wallet";
	const onboardingStatus = String(teamResult.data.invoice_onboarding_status ?? "none").toLowerCase();
	return c.json({
		canAccessOnboarding: billingMode === "invoice" || onboardingStatus === "pre_invoice",
		canManageBilling: ["owner", "admin"].includes(context.role.toLowerCase()),
		currentBillingMode: billingMode,
		initialBillingDay: empty.initialBillingDay,
		initialPaymentTermsDays: empty.initialPaymentTermsDays,
		invoiceProfileEnabled: false,
		signedIn: true,
		signerName,
		team: {
			name: String(teamResult.data.name ?? "Workspace"),
			tier: String(teamResult.data.tier ?? "basic"),
		},
		workspaceId,
	}, 200, PRIVATE_NO_STORE_HEADERS);
});

accountSettingsRouter.get("/credits/transactions", async (c) => {
	const workspaceId = c.req.query("workspaceId")?.trim();
	const empty = {
		billingMode: "wallet" as const,
		invoices: [],
		isEnterpriseInvoiceMode: false,
		stripeCustomerId: null,
		teamTier: "basic",
		transactions: [],
		workspaceId: workspaceId ?? null,
	};
	if (!workspaceId) return c.json(empty, 200, PRIVATE_NO_STORE_HEADERS);
	const context = await requireAccountWorkspace({ request: c.req.raw, env: c.env, workspaceId });
	if (!context) return c.json({ error: "forbidden" }, 403, PRIVATE_NO_STORE_HEADERS);
	const teamResult = await context.client.from("workspaces")
		.select("tier,billing_mode").eq("id", workspaceId).maybeSingle();
	if (teamResult.error) return c.json({ error: "settings_unavailable" }, 503, PRIVATE_NO_STORE_HEADERS);
	const teamTier = String(teamResult.data?.tier ?? "basic").toLowerCase();
	const billingMode = String(teamResult.data?.billing_mode ?? "wallet").toLowerCase() === "invoice" ? "invoice" : "wallet";
	const isEnterpriseInvoiceMode = teamTier === "enterprise" && billingMode === "invoice";
	if (isEnterpriseInvoiceMode) {
		// Invoices live in Stripe; Phaseo no longer keeps a copy to list here.
		const invoices: never[] = [];
		return c.json({
			billingMode, invoices, isEnterpriseInvoiceMode, stripeCustomerId: null,
			teamTier, transactions: [], workspaceId,
		}, 200, PRIVATE_NO_STORE_HEADERS);
	}
	const [walletResult, transactionsResult] = await Promise.all([
		context.client.from("wallets").select("stripe_customer_id").eq("workspace_id", workspaceId).maybeSingle(),
		context.client.from("credit_ledger")
			.select("id,event_time,kind,amount_nanos,before_balance_nanos,after_balance_nanos,status,ref_type,ref_id,source_ref_type,source_ref_id,created_at")
			// Usage debits belong in usage logs; filter before the billing history limit.
			// The Slack agent's and Phaseo Connect's month-end charges are bills, so they stay.
			.or("kind.is.null,kind.not.in.(charge,usage),ref_type.eq.slack_agent_month,ref_type.eq.connect_month")
			.eq("workspace_id", workspaceId).order("event_time", { ascending: false }).limit(250),
	]);
	if (walletResult.error || transactionsResult.error) {
		return c.json({ error: "settings_unavailable" }, 503, PRIVATE_NO_STORE_HEADERS);
	}
	const transactions = (transactionsResult.data ?? []).map((row) => ({
		id: row.id,
		amount_nanos: Number(row.amount_nanos ?? 0),
		description: row.kind ?? (row.ref_type ? `${row.ref_type}:${row.ref_id}` : "Purchase"),
		created_at: row.event_time ?? row.created_at ?? null,
		status: row.status ?? null,
		kind: row.kind ?? null,
		ref_type: row.ref_type ?? null,
		ref_id: row.ref_id ?? null,
		source_ref_type: row.source_ref_type ?? null,
		source_ref_id: row.source_ref_id ?? null,
		before_balance_nanos: row.before_balance_nanos == null ? null : Number(row.before_balance_nanos),
		after_balance_nanos: row.after_balance_nanos == null ? null : Number(row.after_balance_nanos),
	}));
	return c.json({
		billingMode, invoices: [], isEnterpriseInvoiceMode,
		stripeCustomerId: walletResult.data?.stripe_customer_id ?? null,
		teamTier, transactions, workspaceId,
	}, 200, PRIVATE_NO_STORE_HEADERS);
});

accountSettingsRouter.get("/credits", async (c) => {
	const workspaceId = c.req.query("workspaceId")?.trim();
	if (!workspaceId) return c.json({
		declaredCountryCode: null,
		initialBalance: 0,
		latestPaymentSuccessAt: null,
		mfaEnabled: false,
		autoTopUpFailureEmailEnabled: true,
		lowBalanceEmailEnabled: false,
		lowBalanceEmailThresholdUsd: null,
		paymentMethodExpiringEmailEnabled: true,
		modelDeprecationAlertsEnabled: false,
		modelDeprecationAlertsIncludeAdmins: false,
		departmentSpendAttribution: "all",
		billingTimeZone: "UTC",
		spendReportCadence: "weekly",
		spendReportIncludeAdmins: false,
		notificationDestinations: [],
		notificationRoutes: {},
		obfuscateInfo: false,
		recentCreditSpend: null,
		stripeInfo: {
			customer: { id: null, email: null },
			defaultPaymentMethodId: null,
			hasPaymentMethod: false,
			paymentMethods: [],
		},
		wallet: null,
	}, 200, PRIVATE_NO_STORE_HEADERS);
	const context = await requireAccountWorkspace({ request: c.req.raw, env: c.env, workspaceId });
	if (!context) return c.json({ error: "forbidden" }, 403, PRIVATE_NO_STORE_HEADERS);
	const observedAt = Date.now();
	const [walletResult, initialSettingsResult, latestPaymentResult, userResult, initialDestinationsResult, routesResult, creditSpendResult] = await Promise.all([
		context.client.from("wallets")
			.select("workspace_id,stripe_customer_id,balance_nanos,reserved_nanos,auto_top_up_enabled,low_balance_threshold,auto_top_up_amount,auto_top_up_account_id")
			.eq("workspace_id", workspaceId).maybeSingle(),
		context.client.from("workspace_settings")
			.select("low_balance_email_enabled,low_balance_email_threshold_nanos,auto_top_up_failure_email_enabled,payment_method_expiring_email_enabled,model_deprecation_alerts_enabled,model_deprecation_alerts_include_admins,department_spend_attribution,billing_time_zone,spend_report_cadence,spend_report_include_admins")
			.eq("workspace_id", workspaceId).maybeSingle(),
		context.client.from("credit_ledger").select("event_time,status,amount_nanos")
			.eq("workspace_id", workspaceId).eq("ref_type", "Stripe_Payment_Intent")
			.or("status.ilike.paid,status.ilike.succeeded").gt("amount_nanos", 0)
			.order("event_time", { ascending: false }).limit(1).maybeSingle(),
		context.client.from("users").select("obfuscate_info,declared_country_code").eq("user_id", context.user.id).maybeSingle(),
		context.client.from("notification_destinations").select("id,name,type,status,target_preview,created_at,signing_secret_ciphertext,signing_secret_rotated_at").eq("workspace_id", workspaceId).eq("is_ephemeral", false).neq("status", "deleted").order("created_at", { ascending: false }),
		context.client.from("notification_event_destinations").select("event_kind,destination_id").eq("workspace_id", workspaceId),
		// Sums every wallet charge in the database (request charges plus async and realtime ledger
		// charges), so this is what actually drains credits. BYOK requests only count when charged.
		context.client.rpc("get_workspace_recent_credit_spend", { p_workspace_id: workspaceId, p_since: creditSpendWindowStart(observedAt) }),
	]);
	let settingsResult = initialSettingsResult;
	let destinationsResult = initialDestinationsResult;
	if (destinationsResult.error?.code === "42703") {
		// Signing secret columns roll out with the notification webhook signing migration.
		// Until then every destination reads as unsigned.
		destinationsResult = await context.client.from("notification_destinations").select("id,name,type,status,target_preview,created_at").eq("workspace_id", workspaceId).eq("is_ephemeral", false).neq("status", "deleted").order("created_at", { ascending: false }) as typeof initialDestinationsResult;
	}
	if (settingsResult.error?.code === "42703") {
		// Low-balance settings were introduced after some existing deployments.
		// Treat their absence as the default disabled state while the schema rolls out.
		settingsResult = await context.client.from("workspace_settings").select().eq("workspace_id", workspaceId).maybeSingle();
	}
	if (walletResult.error || settingsResult.error || latestPaymentResult.error || userResult.error || (destinationsResult.error && destinationsResult.error.code !== "42P01") || (routesResult.error && routesResult.error.code !== "42P01")) {
		return c.json({ error: "billing_unavailable" }, 503, PRIVATE_NO_STORE_HEADERS);
	}
	const thresholdNanos = Number(settingsResult.data?.low_balance_email_threshold_nanos ?? 0);
	const cookieOverride = c.req.query("obfuscateInfo");
	return c.json({
		declaredCountryCode: userResult.data?.declared_country_code ?? null,
		initialBalance: Number(walletResult.data?.balance_nanos ?? 0) / 1_000_000_000,
		latestPaymentSuccessAt: latestPaymentResult.data?.event_time ?? null,
		mfaEnabled: context.user.factors.some((factor) => factor.factor_type === "totp" && factor.status === "verified"),
		autoTopUpFailureEmailEnabled: settingsResult.data?.auto_top_up_failure_email_enabled !== false,
		lowBalanceEmailEnabled: Boolean(settingsResult.data?.low_balance_email_enabled),
		lowBalanceEmailThresholdUsd: thresholdNanos > 0 ? Number((thresholdNanos / 1_000_000_000).toFixed(2)) : null,
		paymentMethodExpiringEmailEnabled: settingsResult.data?.payment_method_expiring_email_enabled !== false,
		modelDeprecationAlertsEnabled: Boolean(settingsResult.data?.model_deprecation_alerts_enabled),
		modelDeprecationAlertsIncludeAdmins: Boolean(settingsResult.data?.model_deprecation_alerts_include_admins),
		// Spend rules count a person toward all their departments unless the workspace picks primary.
		departmentSpendAttribution: settingsResult.data?.department_spend_attribution === "primary" ? "primary" : "all",
		// Calendar periods of spend rules without their own zone, and spend reports.
		billingTimeZone: typeof settingsResult.data?.billing_time_zone === "string" && settingsResult.data.billing_time_zone ? settingsResult.data.billing_time_zone : "UTC",
		// Spend report emails: owners by default, admins when included; weekly unless changed.
		spendReportCadence: isSpendReportCadence(settingsResult.data?.spend_report_cadence) ? settingsResult.data.spend_report_cadence : "weekly",
		spendReportIncludeAdmins: settingsResult.data?.spend_report_include_admins === true,
		notificationDestinations: (destinationsResult.data ?? []).map((row) => ({ id: String(row.id), name: String(row.name), type: String(row.type), status: String(row.status), targetPreview: String(row.target_preview), createdAt: row.created_at ?? null, hasSigningSecret: Boolean(row.signing_secret_ciphertext), signingSecretRotatedAt: row.signing_secret_rotated_at ?? null })),
		notificationRoutes: (routesResult.data ?? []).reduce<Record<string, string[]>>((routes, row) => {
			const kind = String(row.event_kind); (routes[kind] ??= []).push(String(row.destination_id)); return routes;
		}, {}),
		obfuscateInfo: cookieOverride === "1" ? true : cookieOverride === "0" ? false : Boolean(userResult.data?.obfuscate_info),
		// A spend outage only hides the runway estimate; the rest of billing still loads.
		recentCreditSpend: creditSpendResult.error ? null : recentCreditSpend(creditSpendResult.data, observedAt),
		stripeInfo: {
			customer: { id: null, email: null },
			defaultPaymentMethodId: null,
			hasPaymentMethod: false,
			paymentMethods: [],
		},
		wallet: walletResult.data ?? null,
	}, 200, PRIVATE_NO_STORE_HEADERS);
});

accountSettingsRouter.get("/payment-methods", async (c) => {
	const workspaceId = c.req.query("workspaceId")?.trim();
	if (!workspaceId) return c.json({
		customerId: null,
		initialData: {
			customer: { id: "", email: null },
			defaultPaymentMethodId: null,
			paymentMethods: [],
		},
		obfuscateInfo: false,
	}, 200, PRIVATE_NO_STORE_HEADERS);
	const context = await requireAccountWorkspace({ request: c.req.raw, env: c.env, workspaceId });
	if (!context) return c.json({ error: "forbidden" }, 403, PRIVATE_NO_STORE_HEADERS);
	const userResult = await context.client.from("users").select("obfuscate_info").eq("user_id", context.user.id).maybeSingle();
	if (userResult.error) return c.json({ error: "settings_unavailable" }, 503, PRIVATE_NO_STORE_HEADERS);
	const cookieOverride = c.req.query("obfuscateInfo");
	return c.json({
		customerId: null,
		initialData: {
			customer: { id: "", email: null },
			defaultPaymentMethodId: null,
			paymentMethods: [],
		},
		obfuscateInfo: cookieOverride === "1" ? true : cookieOverride === "0" ? false : Boolean(userResult.data?.obfuscate_info),
	}, 200, PRIVATE_NO_STORE_HEADERS);
});

accountSettingsRouter.get("/observability/destinations/new/:provider", async (c) => {
	const provider = c.req.param("provider");
	if (!OBSERVABILITY_DESTINATIONS.has(provider)) {
		return c.json({ destinationFound: false, keys: [], modelOptions: [], providerOptions: [], teamName: null, workspaceId: null }, 200, PRIVATE_NO_STORE_HEADERS);
	}
	const workspaceId = c.req.query("workspaceId")?.trim();
	if (!workspaceId) {
		return c.json({ destinationFound: true, keys: [], modelOptions: [], providerOptions: [], teamName: null, workspaceId: null }, 200, PRIVATE_NO_STORE_HEADERS);
	}
	const context = await requireAccountWorkspace({ request: c.req.raw, env: c.env, workspaceId });
	if (!context) return c.json({ error: "forbidden" }, 403, PRIVATE_NO_STORE_HEADERS);
	const [teamResult, keysResult, providersResult, providerModelsResult] = await Promise.all([
		context.client.from("workspaces").select("id,name").eq("id", workspaceId).maybeSingle(),
		context.client.from("keys").select("id,name,prefix").eq("workspace_id", workspaceId)
			.neq("status", "deleted").neq("name", "__chat_route_managed_key__").neq("name", SLACK_AGENT_MANAGED_KEY_NAME).order("created_at", { ascending: false }),
		context.client.from("v2_providers").select("api_provider_id:provider_slug,api_provider_name:name").order("name", { ascending: true }),
		context.client.from("v2_model_provider_routes").select("provider_id:provider_slug,api_model_id:model_slug,model_id:model_slug,is_active_gateway:routing_enabled").eq("routing_enabled", true).in("status", ["active", "degraded"]),
	]);
	if ([teamResult, keysResult, providersResult, providerModelsResult].some((result) => result.error)) {
		return c.json({ error: "settings_unavailable" }, 503, PRIVATE_NO_STORE_HEADERS);
	}
	const modelIds = Array.from(new Set((providerModelsResult.data ?? []).map((row) => String(row.model_id ?? "").trim()).filter(Boolean)));
	const modelsResult = modelIds.length
		? await context.client.from("v2_models").select("model_id:model_slug,name,organisation_id:lab_slug").in("model_slug", modelIds)
		: { data: [], error: null };
	if (modelsResult.error) return c.json({ error: "settings_unavailable" }, 503, PRIVATE_NO_STORE_HEADERS);
	const modelsById = new Map((modelsResult.data ?? []).map((row) => [row.model_id, row]));
	const modelOptionsById = new Map<string, { value: string; label: string; logoId: string | null; subtitle: string | null }>();
	for (const row of providerModelsResult.data ?? []) {
		const apiModelId = String(row.api_model_id ?? "").trim();
		if (!apiModelId) continue;
		const model = modelsById.get(row.model_id);
		const label = String(model?.name ?? apiModelId);
		const option = { value: apiModelId, label, logoId: model?.organisation_id ?? null, subtitle: label === apiModelId ? null : apiModelId };
		const existing = modelOptionsById.get(apiModelId);
		if (!existing || existing.label === apiModelId) modelOptionsById.set(apiModelId, option);
	}
	return c.json({
		destinationFound: true,
		keys: (keysResult.data ?? []).map((key) => ({ id: key.id, name: key.name ?? null, prefix: key.prefix ?? null })),
		modelOptions: Array.from(modelOptionsById.values()).sort((left, right) => left.label.localeCompare(right.label)),
		providerOptions: (providersResult.data ?? []).map((item) => ({ value: item.api_provider_id, label: item.api_provider_name ?? item.api_provider_id, logoId: item.api_provider_id })),
		teamName: teamResult.data?.name ?? null,
		workspaceId,
	}, 200, PRIVATE_NO_STORE_HEADERS);
});
