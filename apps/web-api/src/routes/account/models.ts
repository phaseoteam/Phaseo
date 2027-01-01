import { fetchSubscriptionCatalogue } from "@/models/subscriptions";
import { catalogRegistries, registrySchema } from "./catalogRegistries";
import { Hono } from "hono";
import { PUBLIC_MODEL_CATALOGUE_CACHE_TAGS } from "@/cache/catalogue";
import { requireUser } from "@/auth/requireUser";
import { platformAdminAccess } from "@/security/adminAccess";
import { getDataClient } from "@/data/supabase";
import type { Env } from "@/env";
import { PRIVATE_NO_STORE_HEADERS } from "@/http/cache";
import { purgeWorkerCacheTags } from "@/http/invalidation";
import { fetchModelPricingSources } from "@/models/pricing";
import { MODEL_LINK_KINDS } from "@/models/modelLinkKinds";
import { z } from "zod";
import { discordBody, fetchModelCards, phaseoModelCardUrls } from "@phaseo/model-announcement-cards";

const CANONICAL_SERVICE_TIERS = ["standard", "priority", "batch", "flex"] as const;

const catalogMutationSchemas = {
	organisations: z.object({ organisation_id: z.string().trim().min(1).optional(), name: z.string().trim().min(1), description: z.string().nullable().optional(), country_code: z.string().trim().min(2).max(3).nullable().optional(), subdivision_code: z.string().trim().regex(/^[A-Z]{2}-[A-Z0-9]{1,3}$/).nullable().optional(), colour: z.string().nullable().optional(), social_links: z.array(z.object({ platform: z.string().trim().min(1), url: z.url() })).default([]) }),
	providers: z.object({ parent_provider_slug: z.string().trim().min(1).nullable().optional(), offer_scope: z.enum(["global", "regional", "specialized"]).optional(), offer_label: z.string().trim().nullable().optional(), base_url: z.url().nullable().optional(), residency_mode: z.enum(["unknown", "provider_managed", "customer_selectable", "account_selected"]).optional(), default_data_regions: z.array(z.string().trim().regex(/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/)).max(100).nullable().optional(), api_provider_id: z.string().trim().min(1).optional(), api_provider_name: z.string().trim().min(1), description: z.string().nullable().optional(), link: z.string().nullable().optional(), country_code: z.string().trim().min(2).max(3).nullable().optional(), subdivision_code: z.string().trim().regex(/^[A-Z]{2}-[A-Z0-9]{1,3}$/).nullable().optional(), default_execution_regions: z.array(z.string().trim().min(1)).optional(), byok_available: z.boolean().optional(), credential_mode: z.enum(["managed_and_byok", "byok_only"]).optional(), prompt_training_policy: z.string().nullable().optional(), prompt_training_notes: z.string().nullable().optional(), prompt_training_source_url: z.string().nullable().optional(), data_policy_tier: z.string().nullable().optional(), data_policy_confidence: z.string().nullable().optional(), data_policy_contract_mode: z.string().nullable().optional(), data_policy_contract_notes: z.string().nullable().optional(), status: z.string().nullable().optional() }),
	benchmarks: z.object({ id: z.string().trim().min(1).optional(), name: z.string().trim().min(1), category: z.string().nullable().optional(), link: z.string().nullable().optional(), ascending_order: z.boolean().nullable().optional() }),
	"subscription-plans": z.object({ plan_uuid: z.uuid().optional(), plan_id: z.string().trim().min(1), name: z.string().trim().min(1), organisation_id: z.string().nullable().optional(), description: z.string().nullable().optional(), audience: z.enum(["individual", "team", "enterprise", "unknown"]).optional(), status: z.enum(["active", "retired"]).optional(), link: z.string().nullable().optional(), other_info: z.record(z.string(), z.unknown()).default({}), offer: z.object({ offer_uuid: z.uuid().optional(), billing_interval: z.enum(["day", "week", "month", "year"]).nullable().optional(), billing_interval_count: z.number().int().positive().default(1), currency: z.string().regex(/^[A-Z]{3}$/).nullable().optional(), components: z.array(z.object({ price_uuid: z.uuid().optional(), component_key: z.string().min(1), pricing_type: z.enum(["free", "fixed", "starting_at", "custom", "usage_based", "unknown"]), amount: z.number().finite().nonnegative().nullable(), charge_basis: z.enum(["account", "seat", "unit"]).default("account"), unit: z.string().optional() })).min(1) }).optional() }),
	models: z.object({ modelId: z.string().trim().min(1).optional(), name: z.string().trim().min(1), organisationId: z.string().trim().min(1).optional(), familyId: z.string().nullable().optional(), status: z.string().nullable().optional(), hidden: z.boolean().optional(), inputTypes: z.union([z.string(), z.array(z.string())]).nullable().optional(), outputTypes: z.union([z.string(), z.array(z.string())]).nullable().optional(), announcementDate: z.string().nullable().optional(), releaseDate: z.string().nullable().optional(), deprecationDate: z.string().nullable().optional(), retirementDate: z.string().nullable().optional(), license: z.string().nullable().optional(), previousModelId: z.string().nullable().optional(), replacementModelId: z.string().nullable().optional() }),
} as const;

export const accountModelsRouter = new Hono<{ Bindings: Env }>();

const pricingMeterSchema = z.object({
	meter_key: z.string().trim().min(1).max(120).regex(/^[a-z0-9][a-z0-9._:-]*$/),
	modality: z.string().trim().min(1).max(40),
	direction: z.enum(["input", "output"]).nullable().optional(),
	unit: z.string().trim().min(1).max(80),
	unit_quantity: z.number().finite().positive(),
	price_nanos: z.number().int().nonnegative(),
	display_label: z.string().trim().min(1).max(120),
	display_unit: z.string().trim().min(1).max(120),
	billable: z.boolean().default(true),
	meter_order: z.number().int().min(0).max(10000).default(100),
	metadata: z.record(z.string(), z.unknown()).default({}),
});

const pricingSkuSchema = z.object({
	sku_id: z.uuid().optional(),
	provider_model_id: z.string().trim().min(1).max(240),
	sku_code: z.string().trim().min(1).max(160).regex(/^[a-z0-9][a-z0-9._:-]*$/),
	version: z.number().int().positive().default(1),
	operation: z.string().trim().min(1).max(120).default("inference"),
	status: z.enum(["draft", "active", "deprecated", "disabled"]).default("active"),
	region: z.string().trim().max(80).nullable().optional(),
	service_tier_slug: z.string().trim().min(1).max(120).default("standard"),
	display_name: z.string().trim().min(1).max(200),
	description: z.string().trim().max(2000).nullable().optional(),
	currency: z.string().trim().length(3).default("USD"),
	effective_from: z.iso.datetime({ offset: true }),
	effective_to: z.iso.datetime({ offset: true }).nullable().optional(),
	metadata: z.record(z.string(), z.unknown()).default({}),
	meters: z.array(pricingMeterSchema).min(1).max(100),
}).superRefine((sku, context) => {
	if (sku.effective_to && new Date(sku.effective_to) <= new Date(sku.effective_from)) {
		context.addIssue({ code: "custom", path: ["effective_to"], message: "Effective end must be after effective start" });
	}
	const meterKeys = new Set<string>();
	for (const [index, meter] of sku.meters.entries()) {
		if (meterKeys.has(meter.meter_key)) context.addIssue({ code: "custom", path: ["meters", index, "meter_key"], message: "Meter keys must be unique within a SKU" });
		meterKeys.add(meter.meter_key);
	}
});

const modelGraphSchema = z.object({
	modelId: z.string().trim().min(1),
	name: z.string().trim().min(1).optional(),
	organisation_id: z.string().trim().min(1).optional(),
	status: z.string().nullable().optional(), hidden: z.boolean().optional(), license: z.string().nullable().optional(),
	announcement_date: z.string().nullable().optional(), release_date: z.string().nullable().optional(), deprecation_date: z.string().nullable().optional(), retirement_date: z.string().nullable().optional(),
	input_types: z.string().nullable().optional(), output_types: z.string().nullable().optional(), previous_model_id: z.string().nullable().optional(), family_id: z.string().nullable().optional(),
	replacement_model_id: z.string().nullable().optional(),
	model_details: z.array(z.object({ detail_name: z.string().trim().min(1), detail_value: z.unknown() })).optional(),
	links: z.array(z.object({ platform: z.string().optional(), kind: z.enum(MODEL_LINK_KINDS), title: z.string().trim().min(1), url: z.url() })).optional(),
	benchmark_results: z.array(z.record(z.string(), z.unknown())).optional(), subscription_plan_models: z.array(z.record(z.string(), z.unknown())).optional(),
	provider_models: z.array(z.record(z.string(), z.unknown())).optional(), provider_capabilities: z.array(z.record(z.string(), z.unknown())).optional(),
}).passthrough();

const providerRouteSchema = z.object({
	is_stealth: z.boolean().optional(),
	provider_model_id: z.string().trim().min(1).optional(),
	provider_slug: z.string().trim().min(1),
	provider_model_slug: z.string().trim().min(1),
	status: z.enum(["active", "degraded", "disabled", "retired"]).default("active"),
	provider_availability_status: z.enum(["unknown", "coming_soon", "preview", "available", "limited_access", "deprecated", "removed"]).optional(),
	phaseo_status: z.enum(["unsupported", "planned", "implementing", "testing", "enabled", "disabled", "blocked"]).optional(),
	access_scope: z.enum(["public", "internal"]).optional(),
	routing_enabled: z.boolean().default(false),
	input_modalities: z.array(z.string()).default([]), output_modalities: z.array(z.string()).default([]), regions: z.array(z.string()).default([]),
	context_length: z.number().int().positive().nullable().optional(), max_output_tokens: z.number().int().positive().nullable().optional(),
	effective_from: z.iso.datetime({ offset: true }).nullable().optional(), effective_to: z.iso.datetime({ offset: true }).nullable().optional(),
	metadata: z.record(z.string(), z.unknown()).default({}),
}).superRefine((route, context) => {
	if (!route.routing_enabled) return;
	if (route.phaseo_status !== "enabled") context.addIssue({ code: "custom", path: ["phaseo_status"], message: "Routing requires an enabled Phaseo integration" });
	if (route.access_scope !== "public") context.addIssue({ code: "custom", path: ["access_scope"], message: "Routing requires public access" });
	if (!route.provider_availability_status || !["available", "preview", "limited_access"].includes(route.provider_availability_status)) context.addIssue({ code: "custom", path: ["provider_availability_status"], message: "Routing requires an available provider model" });
});

const modelNoticeSchema = z.object({
	tone: z.enum(["info", "warning", "critical"]),
	markdown: z.string().max(20_000),
});

const modelAnnouncementPayloadSchema = z.object({
	content: z.string().max(2_000),
	allowed_mentions: z.object({
		parse: z.array(z.string()).max(25),
		roles: z.array(z.string()).max(25),
		users: z.array(z.string()).max(25),
	}),
	username: z.string().trim().min(1).max(80),
	avatar_url: z.url().optional(),
	embeds: z.array(z.record(z.string(), z.unknown())).min(1).max(10),
});

const modelAnnouncementSchema = z.object({
	modelId: z.string().trim().min(3).max(240).regex(/^[a-z0-9][a-z0-9._:/+@-]*$/).refine((value) => value.includes("/")),
	payload: modelAnnouncementPayloadSchema.optional(),
	webhookUrl: z.string().trim().optional(),
	includeDefaultRoleMention: z.boolean().optional(),
});

const modelAnnouncementTestSchema = z.object({
	payload: modelAnnouncementPayloadSchema,
	modelIds: z.array(z.string().trim().min(3).max(240).regex(/^[a-z0-9][a-z0-9._:/+@-]*$/).refine((value) => value.includes("/"))).max(100).optional(),
	webhookUrl: z.string().trim().optional(),
	includeDefaultRoleMention: z.boolean().optional(),
});

const DISCORD_WEBHOOK_HOSTS = new Set([
	"discord.com",
	"discordapp.com",
	"canary.discord.com",
	"ptb.discord.com",
	"canary.discordapp.com",
	"ptb.discordapp.com",
]);

function resolveModelAnnouncementWebhookUrl(env: Env, override?: string): string {
	const rawUrl = override?.trim() || env.DISCORD_WEBHOOK_NEW_MODELS_PUBLIC?.trim();
	if (!rawUrl) throw new Error("DISCORD_WEBHOOK_NEW_MODELS_PUBLIC is not configured");
	const parsed = new URL(rawUrl);
	if (parsed.protocol !== "https:" || !DISCORD_WEBHOOK_HOSTS.has(parsed.hostname.toLowerCase())) {
		throw new Error("Discord webhook URL host is not allowed");
	}
	const segments = parsed.pathname.split("/").filter(Boolean);
	if (segments.length < 4 || segments[0] !== "api" || segments[1] !== "webhooks") {
		throw new Error("Discord webhook URL path is invalid");
	}
	return parsed.toString();
}

function shouldRecordModelAnnouncementState(webhookUrl?: string): boolean {
	// An override is reserved for staging or ad hoc delivery; only the configured
	// production webhook should advance the automatic announcement cursor.
	return !webhookUrl?.trim();
}

async function sendModelAnnouncementWebhook(
	env: Env,
	payload: unknown,
	webhookUrl?: string,
	includeDefaultRoleMention = true,
): Promise<void> {
	const parsedPayload = modelAnnouncementPayloadSchema.parse(payload);
	const defaultRoleId = env.DISCORD_ROLE_ID?.trim();
	const shouldAddDefaultRole = includeDefaultRoleMention
		&& Boolean(defaultRoleId)
		&& parsedPayload.allowed_mentions.roles.length === 0;
	const roleMention = shouldAddDefaultRole ? `<@&${defaultRoleId}>` : null;
	const payloadWithDefaultRole = shouldAddDefaultRole
		? {
			...parsedPayload,
			content: [
				roleMention,
				...parsedPayload.allowed_mentions.roles.map((roleId) => `<@&${roleId}>`),
				...parsedPayload.allowed_mentions.users.map((userId) => `<@${userId}>`),
			].filter(Boolean).join(" "),
			allowed_mentions: {
				...parsedPayload.allowed_mentions,
				parse: [],
				roles: [defaultRoleId!],
			},
		}
		: parsedPayload;
	const urls = phaseoModelCardUrls(parsedPayload.embeds);
	const images = await fetchModelCards(urls);
	if (urls.some(url => !images.has(url))) throw new Error("OG image not ready; retry the announcement when the card is available");
	const body = discordBody(payloadWithDefaultRole, images);
	const response = await fetch(resolveModelAnnouncementWebhookUrl(env, webhookUrl), {
		method: "POST",
		headers: typeof body === "string" ? { "Content-Type": "application/json" } : undefined,
		body,
		signal: AbortSignal.timeout(30_000),
	});
	if (!response.ok) {
		const body = await response.text().catch(() => "");
		throw new Error(`Discord webhook failed with HTTP ${response.status}${body ? `: ${body.slice(0, 300)}` : ""}`);
	}
}

function isPublicModelRecord(row: { hidden?: boolean | null; status?: string | null }): boolean {
	if (row.hidden === true) return false;
	const status = row.status?.trim().toLowerCase();
	return !status || !["draft", "disabled", "retired"].includes(status);
}

async function recordModelAnnouncementState(
	client: ReturnType<typeof getDataClient>,
	modelIds: string[],
): Promise<void> {
	const ids = [...new Set(modelIds.map((modelId) => modelId.trim().toLowerCase()).filter(Boolean))];
	if (ids.length === 0) return;
	const models = await client
		.from("v2_models")
		.select("model_slug,catalogue_status,hidden,status")
		.in("model_slug", ids);
	if (models.error) throw models.error;
	const announcedAt = new Date().toISOString();
	const rows = (models.data ?? []).map((model) => ({
		model_slug: model.model_slug,
		status: "announced",
		announced_at: announcedAt,
		last_attempt_at: announcedAt,
		last_error: null,
		catalogue_status_snapshot: model.catalogue_status,
		public_visibility_snapshot: isPublicModelRecord(model),
		updated_at: announcedAt,
	}));
	if (rows.length === 0) return;
	const { error } = await client
		.from("model_discovery_public_announcements")
		.upsert(rows, { onConflict: "model_slug" });
	if (error) throw error;
}

const modelAliasesSchema = z.array(z.object({
	alias_slug: z.string().trim().min(1).max(240).regex(/^[a-z0-9][a-z0-9._:/+@-]*$/),
	alias_type: z.string().trim().min(1).max(80).default("public"),
	enabled: z.boolean().default(true),
	effective_from: z.iso.datetime({ offset: true }).nullable().optional(),
	effective_to: z.iso.datetime({ offset: true }).nullable().optional(),
	metadata: z.record(z.string(), z.unknown()).default({}),
}));

async function requireAdmin(request: Request, env: Env) {
	const user = await requireUser(request, env);
	if (!user) return null;
	const client = getDataClient(env);
	const role = await client.from("users").select("role").eq("user_id", user.id).maybeSingle();
	return !role.error && await platformAdminAccess(env, user, role.data?.role) ? client : null;
}

async function requireAdminContext(request: Request, env: Env) {
	const user = await requireUser(request, env);
	if (!user) return { status: 401 as const, context: null };
	const client = getDataClient(env);
	const role = await client.from("users").select("role").eq("user_id", user.id).maybeSingle();
	if (role.error || !(await platformAdminAccess(env, user, role.data?.role))) {
		return { status: 403 as const, context: null };
	}
	return { status: 200 as const, context: { user, client } };
}

async function purgeModelCatalogueCache(c: any, extraTags: string[] = []) {
	const tags = [...PUBLIC_MODEL_CATALOGUE_CACHE_TAGS, ...extraTags];
	try {
		return await purgeWorkerCacheTags(c.executionCtx, tags);
	} catch (error) {
		console.error("[web-api/account/models] catalogue cache purge failed", { error });
		return {
			success: false,
			unavailable: false,
			tags,
		};
	}
}

async function fetchAllRows<T>(fetchPage: (from: number, to: number) => PromiseLike<{ data: T[] | null; error: unknown }>, pageSize = 1000): Promise<T[]> {
	const rows: T[] = [];
	for (let from = 0; ; from += pageSize) {
		const result = await fetchPage(from, from + pageSize - 1);
		if (result.error) throw result.error;
		const page = result.data ?? [];
		rows.push(...page);
		if (page.length < pageSize) return rows;
	}
}

async function fetchPricingSourceRows(client: ReturnType<typeof getDataClient>, providerRows: any[]): Promise<any[]> {
	const [skus, meters] = await Promise.all([
		fetchAllRows<any>((from, to) => client.from("v2_pricing_skus").select("sku_id,provider_model_id,operation,service_tier_slug,currency,effective_from,effective_to,metadata,description").range(from, to)),
		fetchAllRows<any>((from, to) => client.from("v2_pricing_sku_meters").select("sku_meter_id,sku_id,meter_key,unit,unit_quantity,price_nanos,meter_order,metadata").eq("billable", true).range(from, to)),
	]);
	const routes = new Map(providerRows.map((row) => [String(row.provider_api_model_id ?? ""), row]));
	const skuById = new Map(skus.map((sku) => [String(sku.sku_id ?? ""), sku]));
	return meters.flatMap((meter) => {
		const sku = skuById.get(String(meter.sku_id ?? ""));
		const route = sku ? routes.get(String(sku.provider_model_id ?? "")) : null;
		if (!sku || !route) return [];
		const skuMetadata = sku.metadata && typeof sku.metadata === "object" ? sku.metadata : {};
		const meterMetadata = meter.metadata && typeof meter.metadata === "object" ? meter.metadata : {};
		return [{
			rule_id: String(meter.sku_meter_id),
			provider_id: route.provider_id,
			api_model_id: route.api_model_id,
			model_key: `${route.provider_id}:${route.api_model_id}:${sku.operation}`,
			capability_id: sku.operation,
			pricing_plan: sku.service_tier_slug ?? "standard",
			meter: meter.meter_key,
			unit: meter.unit,
			unit_size: meter.unit_quantity,
			price_per_unit: Number(meter.price_nanos) / 1_000_000_000,
			currency: sku.currency,
			priority: meter.meter_order,
			effective_from: sku.effective_from,
			effective_to: sku.effective_to,
			match: skuMetadata.match ?? meterMetadata.match ?? [],
			billing_timestamp_basis: skuMetadata.billing_timestamp_basis ?? "request_start",
			time_windows: skuMetadata.time_windows ?? [],
			note: meterMetadata.note ?? sku.description ?? null,
		}];
	});
}

accountModelsRouter.get("/audit/source", async (c) => {
	const user = await requireUser(c.req.raw, c.env);
	if (!user) return c.json({ error: "unauthorized" }, 401, PRIVATE_NO_STORE_HEADERS);
	const client = await requireAdmin(c.req.raw, c.env);
	if (!client) return c.json({ error: "forbidden" }, 403, PRIVATE_NO_STORE_HEADERS);
	try {
		const includeHidden = c.req.query("includeHidden") === "true";
		const [models, providerRows, benchmarkRows] = await Promise.all([
			fetchAllRows<any>((from, to) => {
				let query = client.from("v2_models").select("model_id:model_slug,name,release_date:released_at,retirement_date:retired_at,status,hidden,input_types:input_modalities,output_types:output_modalities,organisation:v2_labs(lab_slug,name)").order("released_at", { ascending: false });
				if (!includeHidden) query = query.eq("hidden", false);
				return query.range(from, to);
			}),
			fetchAllRows<any>((from, to) => client.from("v2_model_provider_routes").select("provider_api_model_id:provider_model_id,model_id:model_slug,provider_id:provider_slug,api_model_id:model_slug,is_active_gateway:routing_enabled,effective_from,effective_to").range(from, to)),
			fetchAllRows<any>((from, to) => client.from("v2_benchmark_results").select("model_id:model_slug,id:result_id").range(from, to)),
		]);
		const pricingRows = await fetchPricingSourceRows(client, providerRows);
		return c.json({ models, providerRows, benchmarkRows, pricingRows }, 200, PRIVATE_NO_STORE_HEADERS);
	} catch (error) {
		console.error("[web-api/account/models] audit source failed", { error });
		return c.json({ error: "admin_model_audit_source_unavailable" }, 503, PRIVATE_NO_STORE_HEADERS);
	}
});

// Hidden (staged and internal) models only. Page loads use this instead of the
// full audit source, which also serialises every route, benchmark, and price.
// `staged=true` limits the list to unreleased drafts; most hidden rows are
// retired, deprecated or delisted models, which are not coming soon.
const HIDDEN_MODEL_ROUTE_CHUNK_SIZE = 25;

accountModelsRouter.get("/hidden", async (c) => {
	const user = await requireUser(c.req.raw, c.env);
	if (!user) return c.json({ error: "unauthorized" }, 401, PRIVATE_NO_STORE_HEADERS);
	const client = await requireAdmin(c.req.raw, c.env);
	if (!client) return c.json({ error: "forbidden" }, 403, PRIVATE_NO_STORE_HEADERS);
	const stagedOnly = c.req.query("staged") === "true";
	try {
		const models = await fetchAllRows<any>((from, to) => {
			let query = client.from("v2_models")
				.select("model_id:model_slug,name,release_date:released_at,announced_at,retirement_date:retired_at,status,catalogue_status,hidden,lab_slug,input_types:input_modalities,output_types:output_modalities,organisation:v2_labs(lab_slug,name)")
				.eq("hidden", true);
			if (stagedOnly) query = query.eq("status", "draft");
			return query.order("released_at", { ascending: false }).range(from, to);
		});
		if (c.req.query("includeRoutes") !== "true") return c.json({ models }, 200, PRIVATE_NO_STORE_HEADERS);
		const modelIds = models.map((model) => String(model.model_id ?? "")).filter(Boolean);
		const chunks: string[][] = [];
		for (let index = 0; index < modelIds.length; index += HIDDEN_MODEL_ROUTE_CHUNK_SIZE) {
			chunks.push(modelIds.slice(index, index + HIDDEN_MODEL_ROUTE_CHUNK_SIZE));
		}
		const sources = await Promise.all(chunks.map((chunk) => fetchModelPricingSources(c.env, chunk, true)));
		const seen = new Set<string>();
		const providerRows = sources.flatMap((source) => source.providerRows).filter((row) => {
			const key = String(row.provider_api_model_id ?? "");
			if (seen.has(key)) return false;
			seen.add(key);
			return true;
		});
		return c.json({ models, providerRows }, 200, PRIVATE_NO_STORE_HEADERS);
	} catch (error) {
		console.error("[web-api/account/models] hidden models failed", { error });
		return c.json({ error: "admin_hidden_models_unavailable" }, 503, PRIVATE_NO_STORE_HEADERS);
	}
});

accountModelsRouter.get("/provider-audit/source", async (c) => {
	const user = await requireUser(c.req.raw, c.env);
	if (!user) return c.json({ error: "unauthorized" }, 401, PRIVATE_NO_STORE_HEADERS);
	const client = await requireAdmin(c.req.raw, c.env);
	if (!client) return c.json({ error: "forbidden" }, 403, PRIVATE_NO_STORE_HEADERS);
	try {
		const providerModels = await fetchAllRows<any>((from, to) => client.from("v2_model_provider_routes").select("provider_api_model_id:provider_model_id,provider_id:provider_slug,api_model_id:model_slug,provider_model_slug,internal_model_id:model_slug,is_active_gateway:routing_enabled,routing_status:status,provider_availability_status,phaseo_status,access_scope,effective_from,effective_to").range(from, to));
		const pricingRules = await fetchPricingSourceRows(client, providerModels);
		return c.json({ providerModels, pricingRules }, 200, PRIVATE_NO_STORE_HEADERS);
	} catch (error) {
		console.error("[web-api/account/models] provider audit source failed", { error });
		return c.json({ error: "admin_provider_audit_source_unavailable" }, 503, PRIVATE_NO_STORE_HEADERS);
	}
});

accountModelsRouter.get("/catalog/price-proposals", async (c) => {
  const admin = await requireAdminContext(c.req.raw, c.env);
  if (!admin.context) return c.json({ error: "unauthorized" }, admin.status, PRIVATE_NO_STORE_HEADERS);
  const result = await admin.context.client.from("v2_catalogue_price_proposals").select("*,route:v2_model_provider_routes(model_slug,provider_slug,provider_model_slug)").eq("status", "pending").order("created_at").limit(100);
  if (result.error) return c.json({ error: "proposals_unavailable" }, 503, PRIVATE_NO_STORE_HEADERS);
  return c.json({ rows: result.data ?? [] }, 200, PRIVATE_NO_STORE_HEADERS);
});
accountModelsRouter.post("/catalog/price-proposals/:id", async (c) => {
  const admin = await requireAdminContext(c.req.raw, c.env);
  if (!admin.context) return c.json({ error: "unauthorized" }, admin.status, PRIVATE_NO_STORE_HEADERS);
  const parsed = z.object({ accept: z.boolean() }).safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) return c.json({ error: "invalid_decision" }, 400, PRIVATE_NO_STORE_HEADERS);
  const result = await admin.context.client.rpc("review_v2_catalogue_price_proposal", { p_actor_user_id: admin.context.user.id, p_proposal_id: c.req.param("id"), p_accept: parsed.data.accept });
  if (result.error) return c.json({ error: "proposal_review_failed", message: result.error.message }, 409, PRIVATE_NO_STORE_HEADERS);
  return c.json({ success: true }, 200, PRIVATE_NO_STORE_HEADERS);
});

const successorModelSchema = z.string().trim().min(1).max(512);

accountModelsRouter.get("/catalog/successor-routing", async (c) => {
  const admin = await requireAdminContext(c.req.raw, c.env);
  if (!admin.context) return c.json({ error: "unauthorized" }, admin.status, PRIVATE_NO_STORE_HEADERS);
  const model = successorModelSchema.safeParse(c.req.query("model"));
  if (!model.success) return c.json({ error: "invalid_model" }, 400, PRIVATE_NO_STORE_HEADERS);
  const result = await admin.context.client.rpc("get_model_successor_routing", { p_model_slug: model.data });
  if (result.error) return c.json({ error: "successor_routing_unavailable", message: result.error.message }, 503, PRIVATE_NO_STORE_HEADERS);
  return c.json({ routing: result.data }, 200, PRIVATE_NO_STORE_HEADERS);
});
accountModelsRouter.post("/catalog/successor-routing", async (c) => {
  const admin = await requireAdminContext(c.req.raw, c.env);
  if (!admin.context) return c.json({ error: "unauthorized" }, admin.status, PRIVATE_NO_STORE_HEADERS);
  const parsed = z.object({ model: successorModelSchema, enabled: z.boolean(), allowWarnings: z.boolean().default(false), notes: z.string().trim().max(2000).nullable().optional() }).safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) return c.json({ error: "invalid_successor_routing" }, 400, PRIVATE_NO_STORE_HEADERS);
  const result = await admin.context.client.rpc("set_model_successor_routing", { p_actor_user_id: admin.context.user.id, p_model_slug: parsed.data.model, p_enabled: parsed.data.enabled, p_allow_incompatible: parsed.data.allowWarnings, p_notes: parsed.data.notes ?? null });
  if (result.error) return c.json({ error: "successor_routing_rejected", message: result.error.message }, 409, PRIVATE_NO_STORE_HEADERS);
  return c.json({ routing: result.data }, 200, PRIVATE_NO_STORE_HEADERS);
});

accountModelsRouter.get("/catalog/registries", async (c) => {
  const admin = await requireAdminContext(c.req.raw, c.env);
  if (!admin.context) return c.json({ error: "unauthorized" }, admin.status, PRIVATE_NO_STORE_HEADERS);
  return c.json({ registries: catalogRegistries }, 200, PRIVATE_NO_STORE_HEADERS);
});

accountModelsRouter.get("/catalog/registries/:resource", async (c) => {
  const admin = await requireAdminContext(c.req.raw, c.env);
  if (!admin.context) return c.json({ error: "unauthorized" }, admin.status, PRIVATE_NO_STORE_HEADERS);
  const resource = c.req.param("resource");
  const registry = Object.hasOwn(catalogRegistries, resource) ? catalogRegistries[resource] : undefined;
  const lookups: Record<string, { table: string; keys: string[] }> = { models: { table: "v2_models", keys: ["model_slug"] }, organisations: { table: "v2_labs", keys: ["lab_slug"] }, providers: { table: "v2_providers", keys: ["provider_slug"] }, routes: { table: "v2_model_provider_routes", keys: ["provider_model_id"] } };
  const source = registry ?? (Object.hasOwn(lookups, resource) ? lookups[resource] : undefined);
  if (!source) return c.json({ error: "unknown_registry" }, 404, PRIVATE_NO_STORE_HEADERS);
  const page = Math.max(1, Math.min(100000, Number(c.req.query("page")) || 1));
  const q = (c.req.query("q") ?? "").replace(/[^a-zA-Z0-9 _:/.-]/g, "").trim().slice(0, 100);
  let query = admin.context.client.from(source.table).select("*", { count: "exact" });
  if (resource === "plans") query = query.neq("status", "merged");
  if (q) {
    const fields = registry ? registry.fields.filter((f) => f.type === "text" && !f.reference).map((f) => f.key) : [source.keys[0], resource === "routes" ? "provider_model_slug" : "name"];
    if (fields.length) query = query.or(fields.map((key) => `${key}.ilike.%${q}%`).join(","));
  }
  for (const key of source.keys) query = query.order(key);
  const result = await query.range((page - 1) * 100, page * 100 - 1);
  if (result.error) return c.json({ error: "registry_unavailable" }, 503, PRIVATE_NO_STORE_HEADERS);
  return c.json({ rows: result.data ?? [], count: result.count ?? 0 }, 200, PRIVATE_NO_STORE_HEADERS);
});

accountModelsRouter.post("/catalog/registries/:resource", async (c) => {
  const admin = await requireAdminContext(c.req.raw, c.env);
  if (!admin.context) return c.json({ error: "unauthorized" }, admin.status, PRIVATE_NO_STORE_HEADERS);
  const resource = c.req.param("resource");
  const registry = Object.hasOwn(catalogRegistries, resource) ? catalogRegistries[resource] : undefined;
  if (!registry) return c.json({ error: "unknown_registry" }, 404, PRIVATE_NO_STORE_HEADERS);
  const body = await c.req.json().catch(() => null);
  const envelope = z.object({ values: registrySchema(registry), before: z.record(z.string(), z.unknown()).nullable() }).safeParse(body);
  if (!envelope.success) return c.json({ error: "invalid_registry_record", issues: envelope.error.issues }, 400, PRIVATE_NO_STORE_HEADERS);
  const result = await admin.context.client.rpc("mutate_v2_admin_registry", { p_actor_user_id: admin.context.user.id, p_resource: resource, p_values: envelope.data.values, p_before: envelope.data.before });
  if (result.error) return c.json({ error: "registry_save_failed", message: result.error.message }, 409, PRIVATE_NO_STORE_HEADERS);
  const cache = registry.table.includes("subscription") ? await purgeModelCatalogueCache(c, ["web-api-reference-data", "web-api-compare"]) : null;
  return c.json({ row: result.data, cache }, 200, PRIVATE_NO_STORE_HEADERS);
});

accountModelsRouter.get("/catalog/counts", async (c) => {
	const user = await requireUser(c.req.raw, c.env);
	if (!user) return c.json({ error: "unauthorized" }, 401, PRIVATE_NO_STORE_HEADERS);
	const client = await requireAdmin(c.req.raw, c.env);
	if (!client) return c.json({ error: "forbidden" }, 403, PRIVATE_NO_STORE_HEADERS);
	const [models, organisations, providers, benchmarks] = await Promise.all([
		client.from("v2_models").select("*", { count: "exact", head: true }),
		client.from("v2_labs").select("*", { count: "exact", head: true }),
		client.from("v2_providers").select("*", { count: "exact", head: true }),
		client.from("v2_benchmarks").select("*", { count: "exact", head: true }),
	]);
	if ([models, organisations, providers, benchmarks].some((result) => result.error)) return c.json({ error: "admin_catalog_unavailable" }, 503, PRIVATE_NO_STORE_HEADERS);
	return c.json({ models: models.count ?? 0, organisations: organisations.count ?? 0, providers: providers.count ?? 0, benchmarks: benchmarks.count ?? 0 }, 200, PRIVATE_NO_STORE_HEADERS);
});

accountModelsRouter.get("/catalog/overview", async (c) => {
	const user = await requireUser(c.req.raw, c.env);
	if (!user) return c.json({ error: "unauthorized" }, 401, PRIVATE_NO_STORE_HEADERS);
	const client = await requireAdmin(c.req.raw, c.env);
	if (!client) return c.json({ error: "forbidden" }, 403, PRIVATE_NO_STORE_HEADERS);
	const [hiddenModels, modelsWithoutLab, routes, routableRoutes, recentChanges] = await Promise.all([
		client.from("v2_models").select("*", { count: "exact", head: true }).eq("hidden", true),
		client.from("v2_models").select("*", { count: "exact", head: true }).is("lab_slug", null),
		client.from("v2_model_provider_routes").select("*", { count: "exact", head: true }),
		client.from("v2_model_provider_routes").select("*", { count: "exact", head: true }).eq("routing_enabled", true),
		client.from("v2_catalogue_admin_changes").select("change_id,resource_type,resource_id,action,created_at").order("created_at", { ascending: false }).limit(8),
	]);
	if ([hiddenModels, modelsWithoutLab, routes, routableRoutes, recentChanges].some((result) => result.error)) return c.json({ error: "admin_catalog_unavailable" }, 503, PRIVATE_NO_STORE_HEADERS);
	return c.json({
		attention: { hiddenModels: hiddenModels.count ?? 0, modelsWithoutLab: modelsWithoutLab.count ?? 0 },
		routes: { total: routes.count ?? 0, routable: routableRoutes.count ?? 0 },
		recentChanges: recentChanges.data ?? [],
	}, 200, PRIVATE_NO_STORE_HEADERS);
});

accountModelsRouter.get("/catalog/list", async (c) => {
	const user = await requireUser(c.req.raw, c.env);
	if (!user) return c.json({ error: "unauthorized" }, 401, PRIVATE_NO_STORE_HEADERS);
	const client = await requireAdmin(c.req.raw, c.env);
	if (!client) return c.json({ error: "forbidden" }, 403, PRIVATE_NO_STORE_HEADERS);
	const configs: Record<string, { table: string; select: string; search: string[] }> = {
		models: { table: "v2_models", select: "model_id:model_slug,name,created_at", search: ["model_slug", "name"] },
		organisations: { table: "v2_labs", select: "organisation_id:lab_slug,name,created_at", search: ["lab_slug", "name"] },
		providers: { table: "v2_providers", select: "api_provider_id:provider_slug,api_provider_name:name,provider_family_slug,offer_scope,offer_label,created_at", search: ["provider_slug", "name"] },
		benchmarks: { table: "v2_benchmarks", select: "id:benchmark_id,name,category,created_at", search: ["benchmark_id", "name", "category"] },
	};
	const config = configs[c.req.query("resource") ?? ""];
	if (!config) return c.json({ error: "invalid_resource" }, 400, PRIVATE_NO_STORE_HEADERS);
	const page = Math.max(1, Number.parseInt(c.req.query("page") ?? "1", 10) || 1);
	const pageSize = Math.min(100, Math.max(1, Number.parseInt(c.req.query("pageSize") ?? "100", 10) || 100));
	const searchTerms = (c.req.query("q") ?? "").slice(0, 200).match(/[\p{L}\p{N}]+/gu) ?? [];
	let query = client.from(config.table).select(config.select, { count: "exact" }).order("created_at", { ascending: false }).range((page - 1) * pageSize, page * pageSize - 1);
	if (searchTerms.length) {
		// Match words in either display names or IDs, regardless of separators.
		// Only letters and numbers enter PostgREST's filter expression.
		query = query.or(config.search.map((column) => searchTerms.length === 1
			? `${column}.ilike.%${searchTerms[0]}%`
			: `and(${searchTerms.map((term) => `${column}.ilike.%${term}%`).join(",")})`).join(","));
	}
	if (c.req.query("resource") === "models") {
		const attention = c.req.query("attention");
		if (attention === "hidden") query = query.eq("hidden", true);
		if (attention === "missing-organisation") query = query.is("lab_slug", null);
	}
	const result = await query;
	if (result.error) return c.json({ error: "admin_catalog_unavailable" }, 503, PRIVATE_NO_STORE_HEADERS);
	return c.json({ rows: result.data ?? [], count: result.count ?? 0, page, pageSize }, 200, PRIVATE_NO_STORE_HEADERS);
});

accountModelsRouter.get("/catalog/provider-form-options", async (c) => {
  const admin = await requireAdminContext(c.req.raw, c.env);
  if (!admin.context) return c.json({ error: admin.status === 401 ? "unauthorized" : "forbidden" }, admin.status, PRIVATE_NO_STORE_HEADERS);
  const [providers, regions] = await Promise.all([
    admin.context.client.from("v2_providers").select("provider_slug,name,provider_family_slug,offer_scope,offer_label").order("name"),
    admin.context.client.from("v2_provider_regions").select("provider_slug,region_code,display_name,status").neq("status", "disabled").order("display_name"),
  ]);
  if (providers.error || regions.error) return c.json({ error: "provider_options_unavailable" }, 503, PRIVATE_NO_STORE_HEADERS);
  return c.json({ providers: providers.data ?? [], regions: regions.data ?? [] }, 200, PRIVATE_NO_STORE_HEADERS);
});

accountModelsRouter.get("/catalog/model-form-options", async (c) => {
	const user = await requireUser(c.req.raw, c.env);
	if (!user) return c.json({ error: "unauthorized" }, 401, PRIVATE_NO_STORE_HEADERS);
	const client = await requireAdmin(c.req.raw, c.env);
	if (!client) return c.json({ error: "forbidden" }, 403, PRIVATE_NO_STORE_HEADERS);
	const [organisations, providers, families, benchmarks, previousModels, subscriptionPlans] = await Promise.all([
		client.from("v2_labs").select("organisation_id:lab_slug,name").order("name", { ascending: true }),
		client.from("v2_providers").select("api_provider_id:provider_slug,api_provider_name:name,provider_family_slug,offer_label,offer_scope").order("name", { ascending: true }),
		client.from("v2_model_families").select("family_id:family_slug,family_name:name").order("name", { ascending: true }),
		client.from("v2_benchmarks").select("id:benchmark_id,name").order("name", { ascending: true }),
		client.from("v2_models").select("model_id:model_slug,name").order("name", { ascending: true }).limit(500),
		client.from("v2_subscription_plans").select("plan_uuid,plan_id,name,organisation_id:lab_slug,audience,status").eq("status", "active").order("name", { ascending: true }).limit(1200),
	]);
	if ([organisations, providers, families, benchmarks, previousModels, subscriptionPlans].some((result) => result.error)) return c.json({ error: "admin_catalog_unavailable" }, 503, PRIVATE_NO_STORE_HEADERS);
	return c.json({ organisations: organisations.data ?? [], providers: (providers.data ?? []).map((provider) => ({ ...provider, api_provider_name: [provider.api_provider_name, provider.offer_label].filter(Boolean).join(" · ") })), families: families.data ?? [], benchmarks: benchmarks.data ?? [], previousModels: previousModels.data ?? [], subscriptionPlans: subscriptionPlans.data ?? [] }, 200, PRIVATE_NO_STORE_HEADERS);
});

accountModelsRouter.get("/catalog/record", async (c) => {
	const user = await requireUser(c.req.raw, c.env);
	if (!user) return c.json({ error: "unauthorized" }, 401, PRIVATE_NO_STORE_HEADERS);
	const client = await requireAdmin(c.req.raw, c.env);
	if (!client) return c.json({ error: "forbidden" }, 403, PRIVATE_NO_STORE_HEADERS);
	const resource = c.req.query("resource");
	const id = (c.req.query("id") ?? "").trim();
	if (!id) return c.json({ error: "invalid_id" }, 400, PRIVATE_NO_STORE_HEADERS);
	try {
		if (resource === "organisation") {
			const [row, links] = await Promise.all([
				client.from("v2_labs").select("organisation_id:lab_slug,name,description,country_code,subdivision_code,metadata").eq("lab_slug", id).maybeSingle(),
				client.from("v2_lab_links").select("platform,url").eq("lab_slug", id),
			]);
			if (row.error) throw row.error;
			if (links.error) throw links.error;
			const data = row.data as (Record<string, any> & { metadata?: Record<string, unknown> }) | null;
			return c.json({ row: data ? { ...data, colour: data.metadata?.colour ?? null } : null, links: links.data ?? [] }, 200, PRIVATE_NO_STORE_HEADERS);
		}
		const configs: Record<string, { table: string; select: string; column: string }> = {
			provider: { table: "v2_providers", select: "api_provider_id:provider_slug,api_provider_name:name,base_url,country_code,subdivision_code,default_execution_regions,default_data_regions,residency_mode,provider_family_slug,offer_scope,offer_label,status,routing_enabled,routable,byok_available,metadata", column: "provider_slug" },
			benchmark: { table: "v2_benchmarks", select: "id:benchmark_id,name,category,link,ascending_order", column: "benchmark_id" },
			model: { table: "v2_models", select: "model_id:model_slug,name,lab_slug,catalogue_status", column: "model_slug" },
		};
		const config = configs[resource ?? ""];
		if (!config) return c.json({ error: "invalid_resource" }, 400, PRIVATE_NO_STORE_HEADERS);
		const result = await client.from(config.table).select(config.select).eq(config.column, id).maybeSingle();
		if (result.error) throw result.error;
		if (resource === "provider" && result.data) {
			const data = result.data as Record<string, any>;
			const metadata = data.metadata && typeof data.metadata === "object" ? data.metadata : {};
			return c.json({ row: { ...data, description: metadata.description ?? null, link: metadata.link ?? data.base_url ?? null, default_execution_regions: Array.isArray(data.default_execution_regions) ? data.default_execution_regions : [], byok_available: data.byok_available === true, prompt_training_policy: metadata.prompt_training_policy ?? null, prompt_training_notes: metadata.prompt_training_notes ?? null, prompt_training_source_url: metadata.prompt_training_source_url ?? null } }, 200, PRIVATE_NO_STORE_HEADERS);
		}
		return c.json({ row: result.data ?? null }, 200, PRIVATE_NO_STORE_HEADERS);
	} catch (error) {
		console.error("[web-api/account/models] catalog record failed", { resource, id, error });
		return c.json({ error: "admin_catalog_unavailable" }, 503, PRIVATE_NO_STORE_HEADERS);
	}
});

accountModelsRouter.put("/:modelId/availability", async (c) => {
	const admin = await requireAdminContext(c.req.raw, c.env);
	if (!admin.context) return c.json({ error: admin.status === 401 ? "unauthorized" : "forbidden" }, admin.status, PRIVATE_NO_STORE_HEADERS);
	const parsed = z.object({ available: z.boolean() }).strict().safeParse(await c.req.json().catch(() => null));
	if (!parsed.success) return c.json({ error: "invalid_model_availability" }, 400, PRIVATE_NO_STORE_HEADERS);
	const result = await admin.context.client.rpc("set_v2_admin_model_availability", {
		p_actor_user_id: admin.context.user.id,
		p_model_slug: c.req.param("modelId"),
		p_available: parsed.data.available,
	});
	if (result.error) return c.json({ error: "model_availability_update_failed", message: result.error.message }, 409, PRIVATE_NO_STORE_HEADERS);
	const cache = await purgeModelCatalogueCache(c);
	return c.json({ ...result.data, cache }, 200, PRIVATE_NO_STORE_HEADERS);
});

accountModelsRouter.get("/:modelId/source", async (c) => {
	const user = await requireUser(c.req.raw, c.env);
	if (!user) return c.json({ error: "unauthorized" }, 401, PRIVATE_NO_STORE_HEADERS);
	const client = await requireAdmin(c.req.raw, c.env);
	if (!client) return c.json({ error: "forbidden" }, 403, PRIVATE_NO_STORE_HEADERS);
	const requestedModelId = c.req.param("modelId");
	try {
		const alias = await client.from("v2_model_aliases").select("model_slug").eq("alias_slug", requestedModelId).eq("enabled", true).maybeSingle();
		if (alias.error) throw alias.error;
		const modelId = alias.data?.model_slug ?? requestedModelId;
		const [model, links, details, notice, aliases, successors, history, pricingSource, plans, benchmarks, rowHistory] = await Promise.all([
			client.from("v2_models").select("*,lab:v2_labs(*)").eq("model_slug", modelId).maybeSingle(),
			client.from("v2_model_links").select("link_kind,title,url,sort_order,metadata").eq("model_slug", modelId).order("sort_order").order("title"),
			client.from("v2_model_details").select("detail_name,detail_value,detail_order").eq("model_slug", modelId).order("detail_order"),
			client.from("v2_model_page_notices").select("tone,markdown").eq("model_slug", modelId).maybeSingle(),
			client.from("v2_model_aliases").select("alias_slug,alias_type,enabled,effective_from,effective_to,metadata").eq("model_slug", modelId).order("alias_slug"),
			client.from("v2_models").select("model_slug,name,status").contains("metadata", { previous_model_id: modelId }).order("model_slug"),
			client.from("v2_catalogue_admin_changes").select("change_id,resource_type,action,before_state,after_state,created_at").eq("resource_id", modelId).order("created_at", { ascending: false }).limit(100),
			fetchModelPricingSources(c.env, [modelId], true),
			fetchSubscriptionCatalogue(client, undefined, modelId, true).then((data) => ({ data, error: null })),
            client.from("v2_benchmark_results").select("*,id:result_id").eq("model_slug", modelId),
            client.from("v2_catalogue_row_history").select("change_id:event_id,resource_type:table_name,action:operation,before_state,after_state,created_at:recorded_at").eq("model_slug", modelId).neq("operation", "BASELINE").order("event_id", { ascending: false }).limit(100),
		]);
		if (model.error) throw model.error;
		if (links.error) throw links.error;
		if (details.error) throw details.error;
		if (notice.error) throw notice.error;
		if (aliases.error) throw aliases.error;
		if (successors.error) throw successors.error;
		if (history.error) throw history.error;
		if (plans.error) throw plans.error;
        if (benchmarks.error) throw benchmarks.error;
        if (rowHistory.error) throw rowHistory.error;
		const rawModel = model.data as Record<string, any> | null;
		const editorModel = rawModel ? {
			...rawModel,
            benchmark_results: benchmarks.data ?? [],
			model_id: rawModel.model_slug,
			organisation_id: rawModel.lab_slug,
			family_id: rawModel.family_slug,
			announcement_date: rawModel.announced_at,
			release_date: rawModel.released_at,
			deprecation_date: rawModel.deprecated_at,
			retirement_date: rawModel.retired_at,
			input_types: Array.isArray(rawModel.input_modalities) ? rawModel.input_modalities.join(",") : null,
			output_types: Array.isArray(rawModel.output_modalities) ? rawModel.output_modalities.join(",") : null,
			license: rawModel.metadata?.license ?? null,
			previous_model_id: rawModel.metadata?.previous_model_id ?? null,
			replacement_model_id: rawModel.replacement_model_slug ?? rawModel.metadata?.replacement_model_id ?? null,
		} : null;
		return c.json({ source: { requestedModelId, canonicalApiId: modelId, internalModelId: modelId, model: editorModel, links: links.data ?? [], details: details.data ?? [], notice: notice.data ?? null, aliases: aliases.data ?? [], successors: successors.data ?? [], history: [...(history.data ?? []), ...(rowHistory.data ?? []).map((entry) => ({ ...entry, change_id: `row-${entry.change_id}` }))].sort((a, b) => new Date(b.created_at).getTime() - new Date(a.created_at).getTime()).slice(0, 100), providerRows: pricingSource.providerRows, pricingRules: pricingSource.pricingRows, subscriptionPlans: plans.data ?? [] } }, 200, PRIVATE_NO_STORE_HEADERS);
	} catch (error) {
		console.error("[web-api/account/models] source failed", { requestedModelId, error });
		return c.json({ error: "admin_model_source_unavailable" }, 503, PRIVATE_NO_STORE_HEADERS);
	}
});

async function runCatalogMutation(c: any, resource: keyof typeof catalogMutationSchemas, action: "create" | "update" | "delete", id: string | null, rawPayload: unknown) {
	const admin = await requireAdminContext(c.req.raw, c.env);
	if (!admin.context) return c.json({ error: admin.status === 401 ? "unauthorized" : "forbidden" }, admin.status, PRIVATE_NO_STORE_HEADERS);
	let payload: Record<string, unknown> = {};
	if (action !== "delete") {
		const parsed = catalogMutationSchemas[resource].safeParse(rawPayload);
		if (!parsed.success) return c.json({ error: "invalid_catalogue_record", issues: parsed.error.issues }, 400, PRIVATE_NO_STORE_HEADERS);
		payload = parsed.data as Record<string, unknown>;
	}
	const resourceId = id ?? String(payload.organisation_id ?? payload.api_provider_id ?? payload.id ?? payload.plan_uuid ?? payload.modelId ?? "");
	if (!resourceId) return c.json({ error: "invalid_catalogue_id" }, 400, PRIVATE_NO_STORE_HEADERS);
	if (action === "delete") return c.json({ error: "catalogue_history_preserved", message: "Saved records cannot be deleted. Set an end date instead." }, 405, PRIVATE_NO_STORE_HEADERS);
	const result = resource === "providers"
    ? await admin.context.client.rpc("mutate_v2_admin_provider_offer", { p_actor_user_id: admin.context.user.id, p_action: action, p_provider_slug: resourceId, p_payload: payload })
    : resource === "models"
      ? await admin.context.client.rpc("mutate_v2_admin_model_with_successor", { p_actor_user_id: admin.context.user.id, p_action: action, p_model_slug: resourceId, p_payload: payload })
      : resource === "subscription-plans"
        ? await admin.context.client.rpc("mutate_v2_admin_subscription_plan", { p_actor_user_id: admin.context.user.id, p_action: action, p_plan_uuid: resourceId, p_payload: payload })
        : await admin.context.client.rpc("mutate_v2_admin_catalogue", { p_actor_user_id: admin.context.user.id, p_resource_type: resource, p_action: action, p_resource_id: resourceId, p_payload: payload });
	if (result.error) return c.json({ error: "admin_catalogue_mutation_failed", message: result.error.message }, 409, PRIVATE_NO_STORE_HEADERS);
	const cache = await purgeModelCatalogueCache(c, resource === "subscription-plans" ? ["web-api-reference-data", "web-api-compare"] : []);
	return c.json({ success: true, record: result.data, cache }, 200, PRIVATE_NO_STORE_HEADERS);
}

for (const resource of ["organisations", "providers", "benchmarks", "subscription-plans"] as const) {
	accountModelsRouter.post(`/catalog/${resource}`, async (c) => runCatalogMutation(c, resource, "create", null, await c.req.json().catch(() => null)));
	accountModelsRouter.put(`/catalog/${resource}/:id`, async (c) => runCatalogMutation(c, resource, "update", c.req.param("id"), await c.req.json().catch(() => null)));
	accountModelsRouter.delete(`/catalog/${resource}/:id`, async (c) => runCatalogMutation(c, resource, "delete", c.req.param("id"), {}));
}

accountModelsRouter.post("/", async (c) => runCatalogMutation(c, "models", "create", null, await c.req.json().catch(() => null)));
accountModelsRouter.delete("/catalog/models/:id", async (c) => runCatalogMutation(c, "models", "delete", c.req.param("id"), {}));

accountModelsRouter.post("/catalog/model-announcements", async (c) => {
	const admin = await requireAdminContext(c.req.raw, c.env);
	if (!admin.context) return c.json({ error: admin.status === 401 ? "unauthorized" : "forbidden" }, admin.status, PRIVATE_NO_STORE_HEADERS);
	const parsed = modelAnnouncementSchema.safeParse(await c.req.json().catch(() => null));
	if (!parsed.success) return c.json({ error: "invalid_model_announcement", issues: parsed.error.issues }, 400, PRIVATE_NO_STORE_HEADERS);

	try {
		const { client } = admin.context;
		const model = await client
			.from("v2_models")
			.select("model_slug,catalogue_status,hidden,status")
			.eq("model_slug", parsed.data.modelId)
			.maybeSingle();
		if (model.error) throw model.error;
		if (!model.data) return c.json({ error: "model_not_found" }, 404, PRIVATE_NO_STORE_HEADERS);

		if (parsed.data.payload) {
			await sendModelAnnouncementWebhook(
				c.env,
				parsed.data.payload,
				parsed.data.webhookUrl,
				parsed.data.includeDefaultRoleMention !== false,
			);
		}

		let stateRecorded = true;
		if (shouldRecordModelAnnouncementState(parsed.data.webhookUrl)) {
			const announcedAt = new Date().toISOString();
			try {
				const { error } = await client.from("model_discovery_public_announcements").upsert({
					model_slug: model.data.model_slug,
					status: "announced",
					announced_at: announcedAt,
					last_attempt_at: announcedAt,
					last_error: null,
					catalogue_status_snapshot: model.data.catalogue_status,
					public_visibility_snapshot: isPublicModelRecord(model.data),
					updated_at: announcedAt,
				}, { onConflict: "model_slug" });
				if (error) throw error;
			} catch (error) {
				stateRecorded = false;
				console.error("[web-api/account/models] model announcement state update failed", { modelId: parsed.data.modelId, error });
			}
		}

		return c.json({ success: true, stateRecorded }, 200, PRIVATE_NO_STORE_HEADERS);
	} catch (error) {
		console.error("[web-api/account/models] model announcement delivery failed", { modelId: parsed.data.modelId, error });
		return c.json({ error: "model_announcement_delivery_failed" }, 503, PRIVATE_NO_STORE_HEADERS);
	}
});

accountModelsRouter.post("/catalog/model-announcements/test", async (c) => {
	const admin = await requireAdminContext(c.req.raw, c.env);
	if (!admin.context) return c.json({ error: admin.status === 401 ? "unauthorized" : "forbidden" }, admin.status, PRIVATE_NO_STORE_HEADERS);
	const parsed = modelAnnouncementTestSchema.safeParse(await c.req.json().catch(() => null));
	if (!parsed.success || !parsed.data.payload) {
		return c.json({ error: "invalid_model_announcement_test", issues: parsed.success ? [] : parsed.error.issues }, 400, PRIVATE_NO_STORE_HEADERS);
	}

	try {
		await sendModelAnnouncementWebhook(
			c.env,
			parsed.data.payload,
			parsed.data.webhookUrl,
			parsed.data.includeDefaultRoleMention !== false,
		);
		let stateRecorded = true;
		if (shouldRecordModelAnnouncementState(parsed.data.webhookUrl) && parsed.data.modelIds?.length) {
			try {
				await recordModelAnnouncementState(admin.context.client, parsed.data.modelIds);
			} catch (error) {
				stateRecorded = false;
				console.error("[web-api/account/models] model announcement test state update failed", { error });
			}
		}
		return c.json({ success: true, stateRecorded }, 200, PRIVATE_NO_STORE_HEADERS);
	} catch (error) {
		console.error("[web-api/account/models] model announcement test delivery failed", { error });
		return c.json({ error: "model_announcement_delivery_failed" }, 503, PRIVATE_NO_STORE_HEADERS);
	}
});

accountModelsRouter.put("/:modelId/graph", async (c) => {
	const admin = await requireAdminContext(c.req.raw, c.env);
	if (!admin.context) return c.json({ error: admin.status === 401 ? "unauthorized" : "forbidden" }, admin.status, PRIVATE_NO_STORE_HEADERS);
	const parsed = modelGraphSchema.safeParse(await c.req.json().catch(() => null));
	if (!parsed.success || parsed.data.modelId !== c.req.param("modelId")) return c.json({ error: "invalid_model_graph", issues: parsed.success ? [] : parsed.error.issues }, 400, PRIVATE_NO_STORE_HEADERS);
	const result = await admin.context.client.rpc("mutate_v2_admin_model_graph_editable", { p_actor_user_id: admin.context.user.id, p_model_slug: parsed.data.modelId, p_payload: parsed.data });
	if (result.error) return c.json({ ok: false, error: result.error.message }, 409, PRIVATE_NO_STORE_HEADERS);
	const cache = await purgeModelCatalogueCache(c, parsed.data.subscription_plan_models ? ["web-api-reference-data", "web-api-compare"] : []);
	return c.json({ ok: true, graph: result.data, cache }, 200, PRIVATE_NO_STORE_HEADERS);
});

accountModelsRouter.get("/:modelId/pricing-editor", async (c) => {
	const admin = await requireAdminContext(c.req.raw, c.env);
	if (!admin.context) return c.json({ error: admin.status === 401 ? "unauthorized" : "forbidden" }, admin.status, PRIVATE_NO_STORE_HEADERS);
	const modelId = c.req.param("modelId");
	const { client } = admin.context;
	try {
		const model = await client.from("v2_models").select("model_slug,name,lab_slug").eq("model_slug", modelId).maybeSingle();
		if (model.error) throw model.error;
		if (!model.data) return c.json({ error: "model_not_found" }, 404, PRIVATE_NO_STORE_HEADERS);

		const routes = await client
			.from("v2_model_provider_routes")
			.select("provider_model_id,provider_slug,provider_model_slug,is_stealth,status,provider_availability_status,phaseo_status,access_scope,routing_enabled,input_modalities,output_modalities,regions,context_length,max_output_tokens,effective_from,effective_to,metadata")
			.eq("model_slug", modelId)
			.order("provider_slug", { ascending: true });
		if (routes.error) throw routes.error;
		const providerModelIds = (routes.data ?? []).map((route) => route.provider_model_id);
		const skus = providerModelIds.length
			? await client
				.from("v2_pricing_skus")
				.select("sku_id,provider_model_id,sku_code,version,operation,status,region,service_tier_slug,display_name,description,currency,effective_from,effective_to,metadata,created_at,updated_at")
				.in("provider_model_id", providerModelIds)
				.order("effective_from", { ascending: false })
			: { data: [], error: null };
		if (skus.error) throw skus.error;
		const skuIds = (skus.data ?? []).map((sku) => sku.sku_id);
		const meters = skuIds.length
			? await client
				.from("v2_pricing_sku_meters")
				.select("sku_meter_id,sku_id,meter_key,modality,direction,unit,unit_quantity,price_nanos,display_label,display_unit,billable,meter_order,metadata")
				.in("sku_id", skuIds)
				.order("meter_order", { ascending: true })
			: { data: [], error: null };
		if (meters.error) throw meters.error;
		const providerSlugs = [...new Set((routes.data ?? []).map((route) => route.provider_slug))];
		const [serviceTiers, regions, capabilities, meterDefinitions, providers] = await Promise.all([
			client.from("v2_service_tiers").select("service_tier_slug,display_name,status").in("service_tier_slug", [...CANONICAL_SERVICE_TIERS]).neq("status", "disabled").order("display_name", { ascending: true }),
			providerSlugs.length
				? client.from("v2_provider_regions").select("provider_slug,region_code,display_name,status").in("provider_slug", providerSlugs).neq("status", "disabled").order("display_name", { ascending: true })
				: Promise.resolve({ data: [], error: null }),
			providerModelIds.length
				? client.from("v2_route_capabilities").select("provider_model_id,capability_id,status").in("provider_model_id", providerModelIds).neq("status", "disabled").order("capability_id", { ascending: true })
				: Promise.resolve({ data: [], error: null }),
			client.from("v2_meter_definitions").select("meter_key,display_name,modality,direction,unit,default_unit_quantity,status").neq("status", "disabled").order("display_name", { ascending: true }),
			client.from("v2_providers").select("provider_slug,name,provider_family_slug,offer_label,offer_scope,status,routing_enabled,routable,base_url,residency_mode,default_execution_regions,default_data_regions,metadata").neq("status", "disabled").order("name", { ascending: true }),
		]);
		if ([serviceTiers, regions, capabilities, meterDefinitions, providers].some((result) => result.error)) throw new Error("Pricing reference data unavailable");

		const returnedTiers = new Map((serviceTiers.data ?? []).map((tier) => [tier.service_tier_slug, tier]));
		const canonicalServiceTiers = CANONICAL_SERVICE_TIERS.map((slug) => returnedTiers.get(slug) ?? { service_tier_slug: slug, display_name: slug[0].toUpperCase() + slug.slice(1), status: "active" });
		return c.json({ model: model.data, routes: routes.data ?? [], skus: skus.data ?? [], meters: meters.data ?? [], serviceTiers: canonicalServiceTiers, regions: regions.data ?? [], capabilities: capabilities.data ?? [], meterDefinitions: meterDefinitions.data ?? [], providers: (providers.data ?? []).map((provider) => ({ ...provider, name: [provider.name, provider.offer_label].filter(Boolean).join(" · ") })) }, 200, PRIVATE_NO_STORE_HEADERS);
	} catch (error) {
		console.error("[web-api/account/models] pricing editor source failed", { modelId, error });
		return c.json({ error: "admin_pricing_source_unavailable" }, 503, PRIVATE_NO_STORE_HEADERS);
	}
});

accountModelsRouter.put("/catalog/providers/:providerId/residency", async (c) => {
  const admin = await requireAdminContext(c.req.raw, c.env);
  if (!admin.context) return c.json({ error: admin.status === 401 ? "unauthorized" : "forbidden" }, admin.status, PRIVATE_NO_STORE_HEADERS);
  const regions = z.array(z.string().trim().regex(/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/)).max(100).nullable();
  const parsed = z.object({ residency_mode: z.enum(["unknown", "provider_managed", "customer_selectable", "account_selected"]), default_execution_regions: regions, default_data_regions: regions }).safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) return c.json({ error: "invalid_residency_policy" }, 400, PRIVATE_NO_STORE_HEADERS);
  const result = await admin.context.client.rpc("mutate_v2_admin_provider_residency", { p_actor_user_id: admin.context.user.id, p_provider_slug: c.req.param("providerId"), p_policy: parsed.data });
  if (result.error) return c.json({ error: "admin_residency_save_failed", message: result.error.message }, 409, PRIVATE_NO_STORE_HEADERS);
  return c.json({ provider: result.data }, 200, PRIVATE_NO_STORE_HEADERS);
});

accountModelsRouter.put("/:modelId/provider-routes", async (c) => {
	const admin = await requireAdminContext(c.req.raw, c.env);
	if (!admin.context) return c.json({ error: admin.status === 401 ? "unauthorized" : "forbidden" }, admin.status, PRIVATE_NO_STORE_HEADERS);
	const parsed = providerRouteSchema.safeParse(await c.req.json().catch(() => null));
	if (!parsed.success) return c.json({ error: "invalid_provider_route", issues: parsed.error.issues }, 400, PRIVATE_NO_STORE_HEADERS);
	const result = await admin.context.client.rpc("mutate_v2_admin_provider_route", { p_actor_user_id: admin.context.user.id, p_model_slug: c.req.param("modelId"), p_route: parsed.data });
	if (result.error) return c.json({ error: "admin_provider_route_failed", message: result.error.message }, 409, PRIVATE_NO_STORE_HEADERS);
	const cache = await purgeModelCatalogueCache(c);
	return c.json({ route: result.data, cache }, 200, PRIVATE_NO_STORE_HEADERS);
});

accountModelsRouter.put("/:modelId/notice", async (c) => {
	const admin = await requireAdminContext(c.req.raw, c.env);
	if (!admin.context) return c.json({ error: admin.status === 401 ? "unauthorized" : "forbidden" }, admin.status, PRIVATE_NO_STORE_HEADERS);
	const body = await c.req.json().catch(() => undefined);
	const parsed = modelNoticeSchema.nullable().safeParse(body);
	if (!parsed.success) return c.json({ error: "invalid_model_notice", issues: parsed.error.issues }, 400, PRIVATE_NO_STORE_HEADERS);
	const result = await admin.context.client.rpc("mutate_v2_admin_model_notice", { p_actor_user_id: admin.context.user.id, p_model_slug: c.req.param("modelId"), p_notice: parsed.data });
	if (result.error) return c.json({ error: "admin_model_notice_failed", message: result.error.message }, 409, PRIVATE_NO_STORE_HEADERS);
	return c.json({ notice: result.data }, 200, PRIVATE_NO_STORE_HEADERS);
});

accountModelsRouter.put("/:modelId/aliases", async (c) => {
	const admin = await requireAdminContext(c.req.raw, c.env);
	if (!admin.context) return c.json({ error: admin.status === 401 ? "unauthorized" : "forbidden" }, admin.status, PRIVATE_NO_STORE_HEADERS);
	const parsed = modelAliasesSchema.safeParse(await c.req.json().catch(() => null));
	if (!parsed.success) return c.json({ error: "invalid_model_aliases", issues: parsed.error.issues }, 400, PRIVATE_NO_STORE_HEADERS);
	const result = await admin.context.client.rpc("mutate_v2_admin_model_aliases", { p_actor_user_id: admin.context.user.id, p_model_slug: c.req.param("modelId"), p_aliases: parsed.data });
	if (result.error) return c.json({ error: "admin_model_aliases_failed", message: result.error.message }, 409, PRIVATE_NO_STORE_HEADERS);
	return c.json({ aliases: result.data }, 200, PRIVATE_NO_STORE_HEADERS);
});

accountModelsRouter.put("/:modelId/pricing-editor", async (c) => {
	const admin = await requireAdminContext(c.req.raw, c.env);
	if (!admin.context) return c.json({ error: admin.status === 401 ? "unauthorized" : "forbidden" }, admin.status, PRIVATE_NO_STORE_HEADERS);
	const parsed = pricingSkuSchema.safeParse(await c.req.json().catch(() => null));
	if (!parsed.success) return c.json({ error: "invalid_pricing_sku", issues: parsed.error.issues }, 400, PRIVATE_NO_STORE_HEADERS);
	const modelId = c.req.param("modelId");
	const result = await admin.context.client.rpc("mutate_v2_admin_pricing_sku", {
		p_actor_user_id: admin.context.user.id,
		p_model_slug: modelId,
		p_action: "save",
		p_sku: parsed.data,
	});
	if (result.error) {
		console.error("[web-api/account/models] pricing save failed", { modelId, error: result.error });
		return c.json({ error: "admin_pricing_save_failed", message: result.error.message }, 409, PRIVATE_NO_STORE_HEADERS);
	}
	const cache = await purgeModelCatalogueCache(c);
	return c.json({ pricing: result.data, cache }, 200, PRIVATE_NO_STORE_HEADERS);
});

accountModelsRouter.delete("/:modelId/pricing-editor/:skuId", async (c) => {
 const admin = await requireAdminContext(c.req.raw, c.env);
 if (!admin.context) return c.json({ error: admin.status === 401 ? "unauthorized" : "forbidden" }, admin.status, PRIVATE_NO_STORE_HEADERS);
 return c.json({ error: "catalogue_history_preserved", message: "Prices cannot be deleted. Set an end date instead." }, 405, PRIVATE_NO_STORE_HEADERS);
});

accountModelsRouter.post("/:modelId/pricing-editor/:skuId/end-date", async (c) => {
 const admin = await requireAdminContext(c.req.raw, c.env);
 if (!admin.context) return c.json({ error: admin.status === 401 ? "unauthorized" : "forbidden" }, admin.status, PRIVATE_NO_STORE_HEADERS);
 const skuId = z.uuid().safeParse(c.req.param("skuId"));
 const body = z.object({ effective_to: z.iso.datetime({ offset: true }) }).safeParse(await c.req.json().catch(() => null));
 if (!skuId.success || !body.success) return c.json({ error: "invalid_end_date" }, 400, PRIVATE_NO_STORE_HEADERS);
 const result = await admin.context.client.rpc("mutate_v2_admin_pricing_sku", {
  p_actor_user_id: admin.context.user.id, p_model_slug: c.req.param("modelId"),
  p_action: "end_date", p_sku: { sku_id: skuId.data, effective_to: body.data.effective_to },
 });
 if (result.error) return c.json({ error: "admin_pricing_end_date_failed", message: result.error.message }, 409, PRIVATE_NO_STORE_HEADERS);
 const cache = await purgeModelCatalogueCache(c);
 return c.json({ pricing: result.data, cache }, 200, PRIVATE_NO_STORE_HEADERS);
});

accountModelsRouter.all("*", async (c) => {
	if (c.req.method === "GET") return c.json({ error: "not_found" }, 404, PRIVATE_NO_STORE_HEADERS);
	const user = await requireUser(c.req.raw, c.env);
	if (!user) return c.json({ error: "unauthorized" }, 401, PRIVATE_NO_STORE_HEADERS);
	const client = await requireAdmin(c.req.raw, c.env);
	if (!client) return c.json({ error: "forbidden" }, 403, PRIVATE_NO_STORE_HEADERS);
	return c.json({
		error: "catalogue_is_repository_managed",
		message: "Submit catalogue changes through repository JSON; direct database mutations are disabled.",
	}, 409, PRIVATE_NO_STORE_HEADERS);
});
