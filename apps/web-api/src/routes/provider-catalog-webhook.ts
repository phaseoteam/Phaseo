import { Hono } from "hono";
import type { Env } from "@/env";
import { getDataClient } from "@/data/supabase";
import { PRIVATE_NO_STORE_HEADERS } from "@/http/cache";
import { readLimitedText } from "@/http/readLimitedText";
import {
	decryptProviderCatalogWebhookSecret,
	syncProviderCatalog,
	verifyProviderCatalogWebhookSignature,
} from "./account/provider-catalog-sync";
import { normalizeProviderCatalog, validateProviderCatalogPricingMeters, providerCatalogJsonSchema, providerCatalogV11JsonSchema, providerCatalogV12JsonSchema } from "./account/provider-catalog";

const MAX_WEBHOOK_BODY_BYTES = 64 * 1024;
const PROVIDER_SLUG = /^[a-z0-9][a-z0-9._-]*$/;
const EVENT_ID = /^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,199}$/;

export const providerCatalogWebhookRouter = new Hono<{ Bindings: Env }>();

providerCatalogWebhookRouter.get("/provider-catalog/schema", (c) => {
	const version = c.req.query("version") ?? "1.0";
	if (!["1.0", "1.1", "1.2"].includes(version)) return c.json({ error: "unsupported_catalog_version" }, 400);
	return c.json(version === "1.2" ? providerCatalogV12JsonSchema : version === "1.1" ? providerCatalogV11JsonSchema : providerCatalogJsonSchema, 200, { "cache-control": "public, max-age=3600" });
});

providerCatalogWebhookRouter.get("/provider-catalog/openapi", (c) => c.json({
	openapi: "3.1.0",
	info: {
		title: "Phaseo provider catalog webhook",
		version: "1.2.0",
		description: "Signal that your catalog changed; Phaseo then fetches the catalog document from your configured URL. The document's optional rate_limits section declares the request and token limits your platform imposes on Phaseo. Declared limits apply without review once your provider application is approved, and reaching one only ranks your offers lower in routing.",
	},
	paths: {
		"/api/internal/provider-catalog/schema": {
			get: {
				summary: "Download a versioned provider catalog JSON schema",
				parameters: [{ name: "version", in: "query", schema: { type: "string", enum: ["1.0", "1.1", "1.2"], default: "1.0" }, description: "V1.2 adds capability-scoped data_policy to service tiers and optional declarations." }],
				responses: { "200": { description: "JSON Schema for the requested catalog version", content: { "application/json": { schema: { type: "object" } } } }, "400": { description: "Unsupported catalog version" } },
			},
		},
		"/api/internal/provider-catalog/{providerSlug}": {
			post: {
				summary: "Notify Phaseo of a catalog change or validate a draft without syncing",
				parameters: [{ name: "providerSlug", in: "path", required: true, schema: { type: "string" } }, { name: "x-phaseo-timestamp", in: "header", required: true, schema: { type: "string" } }, { name: "x-phaseo-signature", in: "header", required: true, schema: { type: "string", description: "v1=<hex HMAC-SHA256 of timestamp.rawBody>" } }, { name: "x-phaseo-event-id", in: "header", required: true, schema: { type: "string" } }],
				requestBody: { required: true, content: { "application/json": { schema: { type: "object", required: ["event_id"], properties: { event_id: { type: "string" }, action: { type:"string",enum:["sync","validate"],default:"sync" }, catalog: { type:"object",description:"Required for validate. Validation never fetches, saves or activates a catalog." } } } } } },
				responses: { "200": { description:"Valid draft" }, "422": { description:"Draft validation issues" }, "202": { description: "Catalog refresh accepted. Models, prices and any declared rate_limits are applied from the fetched document." }, "401": { description: "Invalid signature" } },
			},
		},
	},
	components: {
		schemas: {
			ProviderCatalog: { $ref: "/api/internal/provider-catalog/schema" },
			ProviderCatalogV11: { $ref: "/api/internal/provider-catalog/schema?version=1.1" },
			ProviderCatalogV12: { $ref: "/api/internal/provider-catalog/schema?version=1.2" },
			ProviderCatalogRateLimits: { ...providerCatalogJsonSchema.properties.rate_limits, items: { $ref: "#/components/schemas/ProviderCatalogRateLimit" } },
			ProviderCatalogRateLimit: providerCatalogJsonSchema.$defs.rateLimit,
		},
	},
}, 200, { "cache-control": "public, max-age=3600" }));

providerCatalogWebhookRouter.post("/provider-catalog/:providerSlug", async (c) => {
	const providerSlug = c.req.param("providerSlug").trim().toLowerCase();
	if (!PROVIDER_SLUG.test(providerSlug)) return c.json({ error: "invalid_provider_slug" }, 400, PRIVATE_NO_STORE_HEADERS);
	if (!c.req.header("x-phaseo-timestamp") || !c.req.header("x-phaseo-signature")) return c.json({ error: "invalid_signature" }, 401, PRIVATE_NO_STORE_HEADERS);
	const declaredLength = Number(c.req.header("content-length") ?? 0);
	if (declaredLength > MAX_WEBHOOK_BODY_BYTES) return c.json({ error: "payload_too_large" }, 413, PRIVATE_NO_STORE_HEADERS);
	let body: string;
	try { body = await readLimitedText(c.req.raw, MAX_WEBHOOK_BODY_BYTES); }
	catch { return c.json({ error: "payload_too_large" }, 413, PRIVATE_NO_STORE_HEADERS); }

	const client = getDataClient(c.env);
	const sourceResult = await client.from("provider_catalog_sources").select("provider_slug,status,webhook_secret_ciphertext,webhook_secret_iv,webhook_secret_hash").eq("provider_slug", providerSlug).maybeSingle();
	if (sourceResult.error) return c.json({ error: "provider_sync_unavailable" }, 503, PRIVATE_NO_STORE_HEADERS);
	if (!sourceResult.data) return c.json({ error: "invalid_signature" }, 401, PRIVATE_NO_STORE_HEADERS);

	let secret: string;
	try {
		secret = await decryptProviderCatalogWebhookSecret(c.env, sourceResult.data);
	} catch {
		return c.json({ error: "provider_sync_unavailable" }, 503, PRIVATE_NO_STORE_HEADERS);
	}
	if (!await verifyProviderCatalogWebhookSignature({ secret, timestamp: c.req.header("x-phaseo-timestamp"), signature: c.req.header("x-phaseo-signature"), body })) {
		return c.json({ error: "invalid_signature" }, 401, PRIVATE_NO_STORE_HEADERS);
	}
	if (String(sourceResult.data.status) !== "active") return c.json({ error: "provider_sync_paused" }, 409, PRIVATE_NO_STORE_HEADERS);

	let payload: { event_id?: unknown; action?: unknown; catalog?:unknown };
	try {
		const parsed: unknown = JSON.parse(body);
		payload = parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed as { event_id?: unknown } : {};
	} catch {
		return c.json({ error: "invalid_json" }, 400, PRIVATE_NO_STORE_HEADERS);
	}
	const eventId = typeof payload.event_id === "string" ? payload.event_id.trim() : "";
	if (!EVENT_ID.test(eventId)) return c.json({ error: "event_id_required" }, 400, PRIVATE_NO_STORE_HEADERS);
	if (c.req.header("x-phaseo-event-id") && c.req.header("x-phaseo-event-id") !== eventId) return c.json({ error: "event_id_mismatch" }, 400, PRIVATE_NO_STORE_HEADERS);

	if (payload.action === "validate") {
		const result = await validateProviderCatalogPricingMeters(client,normalizeProviderCatalog(payload.catalog));
		return c.json({ valid:result.valid, modelCount:result.modelCount, issues:result.issues.slice(0,50) }, result.valid ? 200 : 422, PRIVATE_NO_STORE_HEADERS);
	}
	if (payload.catalog !== undefined || (payload.action !== undefined && payload.action !== "sync")) return c.json({ error:"invalid_action" },400,PRIVATE_NO_STORE_HEADERS);

	const sync = syncProviderCatalog(c.env, providerSlug, "webhook", eventId, c.executionCtx).catch((error) => {
		console.error("provider_catalog_webhook_sync_failed", { errorType: error instanceof Error ? error.name : "UnknownError" });
	});
	if (c.executionCtx?.waitUntil) c.executionCtx.waitUntil(sync);
	else await sync;
	return c.json({ accepted: true, eventId }, 202, PRIVATE_NO_STORE_HEADERS);
});
