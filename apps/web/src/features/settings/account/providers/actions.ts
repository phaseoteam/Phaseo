import type { ExperimentEdit, ExperimentReport, Rates } from "@/features/settings/provider/section/providerSimulation";
import { createServerFn } from "@tanstack/react-start";
import { serverAction, serverMutation } from "@/lib/serverFn/actionMiddleware";
import { getServerAccountContext } from "@/lib/fetchers/internal/serverAccountContext";
import { fetchAccountWebApi, WebApiError } from "@/lib/web-api/client";
import { fetchInternalAuthHeaderData } from "@/lib/fetchers/internal/fetchInternalAuthHeaderData";
import type { SettingsProviderOnboardingInitialData } from "@/lib/fetchers/internal/settingsTypes";
import { setActiveWorkspaceCookieOrThrow } from "@/utils/workspaceCookie";

export const activateProviderAccountAction = createServerFn({ method: "POST" })
	.middleware([serverMutation])
	.handler(async (): Promise<void> => {
		const account = await fetchInternalAuthHeaderData();
		if (account.isLoggedIn && account.providerMode && account.currentTeamId) {
			await setActiveWorkspaceCookieOrThrow(account.currentTeamId);
		}
	});

async function accessToken(): Promise<string> {
	const context = await getServerAccountContext();
	if (!context.accessToken) throw new Error("Your session has expired. Sign in again to continue.");
	return context.accessToken;
}

export const fetchProviderCatalogLinksAction = createServerFn({ method: "POST" })
	.middleware([serverAction])
	.handler(async () => {
		const { catalogProviders } = await fetchAccountWebApi<Pick<SettingsProviderOnboardingInitialData, "catalogProviders">>(
			"/api/account/settings/provider-onboarding",
			await accessToken(),
		);
		return catalogProviders.map(({ provider_slug, role, status }) => ({ provider_slug, role, status }));
	});

export type ProviderCatalogPreview = {
	valid: boolean;
	modelCount: number;
	truncated: boolean;
	issues: Array<{ path: string; message: string }>;
	models: Array<{
		id: string;
		name: string;
		description: string | null;
		providerModelSlug: string;
		inputModalities: string[];
		outputModalities: string[];
		contextLength: number | null;
		maxOutputTokens: number | null;
		availability: "ready" | "not_ready" | "degraded" | "deprecated" | "retired";
		availableFrom: string | null;
		deprecatedAt: string | null;
		shutdownAt: string | null;
		pricing: Array<{ meterKey: string; modality: string; direction: string | null; unit: string; unitQuantity: number; priceNanos: number; displayLabel: string; displayUnit: string; conditions: Array<{ path: string; op: "eq" | "in" | "gt" | "gte" | "lt" | "lte"; value: string | number | boolean | Array<string | number> }> }>;
		capabilities: Array<{ id: string; parameters: string[] }>;
	}>;
};

export type ProviderManagedCatalogModel = {
	service_tiers?: Array<{ service_tier: "standard" | "fast" | "ultrafast" | "flex" | "batch"; provider_model_slug: string; upstream_service_tier?: string | null; availability?: ProviderManagedCatalogModel["availability"]; pricing: ProviderManagedCatalogModel["pricing"] }>;
	id: string;
	name: string;
	description: string | null;
	provider_model_slug: string;
	input_modalities: string[];
	output_modalities: string[];
	context_length: number | null;
	max_output_tokens: number | null;
	availability: "ready" | "not_ready" | "degraded" | "deprecated" | "retired";
	available_from: string | null;
	deprecated_at: string | null;
	shutdown_at: string | null;
	capabilities: Array<{ id: string; parameters: string[] }>;
	pricing: Array<{ meter_key: string; modality: string; direction: string | null; unit: string; unit_quantity: number; price_nanos: number; display_label: string; display_unit: string; conditions?: Array<{ path: string; op: "eq" | "in" | "gt" | "gte" | "lt" | "lte"; value: string | number | boolean | Array<string | number> }> }>;
};

export type ProviderRateLimit = {
	/** Upstream provider model slug; null applies across all of the provider's models. */
	model: string | null;
	requests_per_minute: number | null;
	requests_per_day: number | null;
	tokens_per_minute: number | null;
	tokens_per_day: number | null;
};
export type ProviderRateLimits = { version: string | null; limits: ProviderRateLimit[] };

export type ProviderManagedCatalog = {
	permissions?: { can_edit_description: boolean; can_edit_model_metadata?: boolean };
	capability_options?: Record<string, string[]>;
	provider: { provider_slug: string; name: string; status: string };
	source: { refresh_requested?: boolean; catalog_url: string | null; management_mode: "remote" | "managed"; managed_updated_at: string | null; catalog_version: string; updated_at: string; last_success_at: string | null; last_error: string | null; last_polled_at: string | null };
	catalog: { schema_version?: "1.1" | "1.2"; data: ProviderManagedCatalogModel[] };
	models: ProviderManagedCatalogModel[];
	overrides: Record<string, Record<string, { value: unknown; actor_id: string; actor_name?: string | null; actor_kind: "phaseo" | "provider"; edited_at: string }>>;
	feed_models: Array<Record<string, unknown> & { id: string }>;
	activity: Array<{ id: string; model_slug: string; field: string; actor_name: string | null; actor_kind: "phaseo" | "provider"; action: "override" | "revert"; created_at: string }>;
	model_states: Record<string, { deployments?: Array<{ tier:string; upstream:string; capabilities:string[] }>; decision: string; decision_reason: string | null; route_projection_status: string; route_projection_error: string | null }>;
	latest_run: { id: string; status: string; review_status: string; model_count: number | null; created_at: string; completed_at: string | null } | null;
	rate_limits?: ProviderRateLimits;
};

export const previewProviderCatalogAction = createServerFn({ method: "POST" })
	.middleware([serverAction])
	.validator((catalogUrl: string) => catalogUrl)
	.handler(async ({ data: catalogUrl }) => {
		return fetchAccountWebApi<{
			ok: true;
			catalogUrl: string;
			sha256: string;
			preview: ProviderCatalogPreview;
		}>(
			"/api/account/settings/provider-onboarding/preview",
			await accessToken(),
			{ method: "POST", body: JSON.stringify({ catalogUrl }) },
		);
	});

export const fetchProviderCatalogAction = createServerFn({ method: "POST", strict: { output: false } })
	.middleware([serverAction])
	.validator((providerSlug: string) => providerSlug)
	.handler(async ({ data: providerSlug }) => {
		return fetchAccountWebApi<{ ok: true } & ProviderManagedCatalog>(
			`/api/account/settings/provider-onboarding/catalog/${encodeURIComponent(providerSlug)}`,
			await accessToken(),
			{ method: "GET" },
		);
	});

export const fetchProviderCatalogVersionAction = createServerFn({ method: "POST" })
	.middleware([serverAction])
	.validator((providerSlug: string) => providerSlug)
	.handler(async ({ data: providerSlug }) => {
		return fetchAccountWebApi<{ ok: true; catalog_version: string }>(
			`/api/account/settings/provider-onboarding/catalog/${encodeURIComponent(providerSlug)}/version`,
			await accessToken(),
			{ method: "GET" },
		);
	});

export const fetchProviderCatalogEditEventAction = createServerFn({ method: "POST", strict: { output: false } })
	.middleware([serverAction])
	.validator((input: { providerSlug: string; eventId: string }) => input)
	.handler(async ({ data: { providerSlug, eventId } }) => {
		return fetchAccountWebApi<{ ok: true; previous_value: unknown; value: unknown }>(
			`/api/account/settings/provider-onboarding/catalog/${encodeURIComponent(providerSlug)}/events/${encodeURIComponent(eventId)}`,
			await accessToken(), { method: "GET" },
		);
	});

export const validateProviderDraft = createServerFn({ method:"POST", strict:{output:false} })
	.middleware([serverMutation])
	.validator((input:{providerSlug:string;catalog:{schema_version?:"1.1"|"1.2";data:unknown[]}})=>input)
	.handler(async ({data:{providerSlug,catalog}})=>{
		try {
			return await fetchAccountWebApi<import("@/features/settings/provider/section/providerDraft").Validation>(
				`/api/account/settings/provider-onboarding/catalog/${encodeURIComponent(providerSlug)}`,
				await accessToken(), {method:"PUT",body:JSON.stringify({ catalog,validateOnly:true })});
		} catch(error) {
			if (error instanceof WebApiError && error.status===422) return {ok:false,issues:error.issues ?? [{path:"catalog",message:error.detail ?? "Invalid catalog"}]};
			throw error;
		}
	});

export const updateProviderCatalogAction = createServerFn({ method: "POST", strict: { output: false } })
	.middleware([serverAction])
	.validator((input: { providerSlug: string; catalog: { schema_version?: "1.1" | "1.2"; data: unknown[] } | { mode: "remote" } | { refresh: true } | { revert: { modelId: string; field: string } }; expectedUpdatedAt: string }) => input)
	.handler(async ({ data: { providerSlug, catalog, expectedUpdatedAt } }) => {
		try { return await fetchAccountWebApi<{ ok: true; sync_warning?: string | null } & ProviderManagedCatalog>(
			`/api/account/settings/provider-onboarding/catalog/${encodeURIComponent(providerSlug)}`,
			await accessToken(),
			{ method: "PUT", body: JSON.stringify({ catalog, expectedUpdatedAt }) },
		);
		} catch (error) {
			if (error instanceof WebApiError && error.status === 422) return { ok: false, issues: error.issues ?? [{ path: "catalog", message: error.detail ?? "Invalid catalog" }] } as const;
			throw error;
		}
	});

export const updateProviderRateLimitsAction = createServerFn({ method: "POST" })
	.middleware([serverAction])
	.validator((input: { providerSlug: string; limits: ProviderRateLimit[]; expectedVersion: string | null }) => input)
	.handler(async ({ data: { providerSlug, limits, expectedVersion } }) => {
		try {
			const result = await fetchAccountWebApi<{ ok: true; rate_limits: ProviderRateLimits }>(
				`/api/account/settings/provider-onboarding/catalog/${encodeURIComponent(providerSlug)}/rate-limits`,
				await accessToken(),
				{ method: "PUT", body: JSON.stringify({ rate_limits: limits, expectedVersion }) },
			);
			return { ok: true, rateLimits: result.rate_limits } as const;
		} catch (error) {
			// Returned rather than thrown so the editor can explain them in production builds.
			if (error instanceof WebApiError && error.status === 422) return { ok: false, conflict: false, issues: error.issues ?? [{ path: "rate_limits", message: error.detail ?? "Invalid rate limits" }] } as const;
			if (error instanceof WebApiError && error.status === 409 && error.detail !== "provider_application_not_approved") return { ok: false, conflict: true, issues: [] } as const;
			throw error;
		}
	});

export const submitProviderOnboardingAction = createServerFn({ method: "POST" })
	.middleware([serverAction])
	.validator((input: {
		providerSlug: string;
		providerName: string;
		websiteUrl: string;
		logoUrl: string;
		catalogUrl: string;
		claimChallengeId?: string;
	}) => input)
	.handler(async ({ data: input }) => {
		return fetchAccountWebApi<{
			ok: true;
			message: string;
			provider: { provider_slug: string; name: string; status: string; routable: boolean; routing_enabled: boolean };
			submission: { id: string; provider_slug: string; provider_name: string; status: string; model_count: number; submitted_at: string };
			catalogSync: { deliveryMode: string; webhookUrl: string; webhookSecret: string | null };
			providerWorkspaceId: string;
		}>(
			"/api/account/settings/provider-onboarding/submit",
			await accessToken(),
			{ method: "POST", body: JSON.stringify(input) },
		);
	});

export const startProviderClaimAction = createServerFn({ method: "POST" })
	.middleware([serverAction])
	.validator((input: { providerSlug: string; websiteUrl: string }) => input)
	.handler(async ({ data: { providerSlug, websiteUrl } }) => {
		return fetchAccountWebApi<{ ok: true; challengeId: string; token: string; verificationUrl: string; expiresAt: string }>(
			"/api/account/settings/provider-onboarding/claims/start",
			await accessToken(),
			{ method: "POST", body: JSON.stringify({ providerSlug, websiteUrl }) },
		);
	});

export const rotateProviderCatalogWebhookAction = createServerFn({ method: "POST" })
	.middleware([serverAction])
	.validator((providerSlug: string) => providerSlug)
	.handler(async ({ data: providerSlug }) => {
		return fetchAccountWebApi<{ ok: true; webhookUrl: string; webhookSecret: string }>(
			"/api/account/settings/provider-onboarding/webhook/rotate",
			await accessToken(),
			{ method: "POST", body: JSON.stringify({ providerSlug }) },
		);
	});

function hubPath(slug: string, resource: "pricing" | "experiment" | "options" | "schedule") {
	if (!/^[a-z0-9][a-z0-9._-]{1,63}$/.test(slug)) throw new Error("invalid_provider_slug");
	return `/api/account/settings/provider-onboarding/catalog/${slug}/hub/${resource}` as const;
}

export const publishProviderRates = createServerFn({ method: "POST" })
	.middleware([serverMutation])
	.validator((input: { slug: string; model: string; tier: string; version: string; before: Rates; after: Rates }) => input)
	.handler(async ({ data: { slug, ...change } }) => {
		try {
			const result = await fetchAccountWebApi<{ status: "applied" | "pending" }>(hubPath(slug, "pricing"), await accessToken(), {
				method: "POST", body: JSON.stringify(change),
			});
			return result.status;
		} catch (error) {
			if (error instanceof WebApiError && error.status === 409) return "conflict" as const;
			if (error instanceof WebApiError && error.status === 422) return "unsupported" as const;
			throw error;
		}
	});

export const changeProviderExperiment = createServerFn({ method: "POST" })
	.middleware([serverMutation])
	.validator((input: { slug: string; edit: ExperimentEdit }) => input)
	.handler(async ({ data: { slug, edit } }) =>
		fetchAccountWebApi<ExperimentReport>(hubPath(slug, "experiment"), await accessToken(), { method: "POST", body: JSON.stringify(edit) }));

export const providerOptions = createServerFn({ method: "POST" })
	.middleware([serverAction])
	.validator((input: { slug: string; q: string }) => input)
	.handler(async ({ data: { slug, q } }) =>
		fetchAccountWebApi<{ id:string; name:string; tokens:number }[]>(`${hubPath(slug,"options")}?q=${encodeURIComponent(q)}`, await accessToken(), { method: "GET" }));

export const scheduleProviderRates = createServerFn({ method:"POST" })
	.middleware([serverMutation])
	.validator((input: { slug:string; change: import("@/features/settings/provider/section/providerDraft").ScheduledPrice | {cancel:string} })=>input)
	.handler(async ({ data:{slug,change} }) =>
		fetchAccountWebApi<import("@/features/settings/provider/section/providerDraft").Schedule[]>(hubPath(slug,"schedule"), await accessToken(), {method:"POST",body:JSON.stringify(change)}));
