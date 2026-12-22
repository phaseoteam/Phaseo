import { experimentRequest } from "./provider-hub-experiments";
import { z } from "zod";
import type { Env } from "@/env";
import { getDataClient } from "@/data/supabase";
import { normalizeProviderCatalog, validateProviderCatalogPricingMeters } from "./provider-catalog";
import { catalogOverrideChanges } from "./provider-catalog-overrides";
import { syncProviderCatalog } from "./provider-catalog-sync";
import { textRates } from "./provider-hub-report";

const rate = z.number().finite().min(0).max(1e9);
const rates = z.object({ input: rate, output: rate, cache: rate.nullable() }).strict();
export const publishSchema = z.object({
	model: z.string().min(1).max(500), tier: z.string().min(1).max(64),
	version: z.string().datetime({ offset: true }), before: rates, after: rates,
}).strict();
type Change = z.infer<typeof publishSchema>;
type Meter = { meter_key: string; price_nanos: number; unit: string; unit_quantity: number; conditions?: unknown[] };
type Document = { data: { id: string; pricing?: Meter[]; service_tiers?: { service_tier: string; pricing: Meter[] }[] }[] };

// One USD per million tokens is exactly 1,000 nanos per token. A smaller
// unit may make the requested rate unrepresentable. Never round a billable rate.
function nanos(rate: number, quantity: number) {
	if (!Number.isSafeInteger(quantity) || quantity <= 0) return null;
	const [mantissa, exponent] = String(rate).split("e");
	const [whole, fraction = ""] = mantissa.split(".");
	const scale = fraction.length - Number(exponent ?? 0);
	const numerator = BigInt(whole + fraction) * BigInt(quantity) * 1000n * 10n ** BigInt(Math.max(-scale, 0));
	const denominator = 10n ** BigInt(Math.max(scale, 0));
	if (numerator % denominator !== 0n) return null;
	const value = Number(numerator / denominator);
	return Number.isSafeInteger(value) ? value : null;
}

export function patchPrices(source: Document, change: Change) {
	const document = structuredClone(source);
	const models = document.data.filter(model => model.id === change.model);
	if (models.length !== 1) return null;
	const model = models[0];
	const offer = model.service_tiers ? model.service_tiers.find(t => t.service_tier === change.tier)
		: change.tier === "standard" ? model : null;
	if (!offer?.pricing) return null;
	const keys = { input: ["input_text_tokens", "input_tokens"], output: ["output_text_tokens", "output_tokens"],
		cache: ["cached_read_text_tokens", "implicit_cached_input_text_tokens", "cached_read_tokens"] };
	let changed = false;
	for (const key of ["input", "output", "cache"] as const) {
		const matches = offer.pricing.filter(meter => keys[key].includes(meter.meter_key));
		const before = change.before[key], after = change.after[key];
		if (before === null && after === null && !matches.length) continue;
		const meter = matches[0];
		if (matches.length !== 1 || before === null || after === null || meter.unit !== "token" || meter.conditions?.length
			|| nanos(before, meter.unit_quantity) !== meter.price_nanos) return null;
		const next = nanos(after, meter.unit_quantity);
		if (next == null) return null;
		if (next !== meter.price_nanos) changed = true;
		meter.price_nanos = next;
	}
	return changed ? document : null;
}

async function matchesPublicRates(env: Env, slug: string, change: Change, expected: Change["before"]) {
	const result = await getDataClient(env).rpc("get_v2_model_pricing", {
		p_model_slug: change.model, p_region: null, p_service_tier: null,
	});
	if (result.error) throw result.error;
	const offer = result.data?.find((row: any) => row.provider?.api_provider_id === slug);
	if (!Array.isArray(offer?.pricing_rules)) return false;
	const current = textRates(offer.pricing_rules, change.tier, Date.now());
	return current?.input === expected.input && current.output === expected.output && current.cache === expected.cache;
}

export async function publishPrices(env: Env, execution: object, slug: string, actor: string, admin: boolean,
	catalog: { source: { management_mode: string; catalog_version: string }; catalog: Document;
		feed_models: Parameters<typeof catalogOverrideChanges>[0]; overrides: Parameters<typeof catalogOverrideChanges>[1] },
	change: Change) {
	if (catalog.source.catalog_version !== change.version || !await matchesPublicRates(env, slug, change, change.before)) return "conflict";
	const document = patchPrices(catalog.catalog, change);
	if (!document) return "invalid";
	const client = getDataClient(env);
	const preview = await validateProviderCatalogPricingMeters(client, normalizeProviderCatalog(document));
	if (!preview.valid) return "invalid";
	const common = { p_provider_slug: slug, p_actor_id: actor, p_actor_kind: admin ? "phaseo" : "provider", p_expected_version: change.version };
	const remote = catalog.source.management_mode === "remote";
	const changes = remote ? catalogOverrideChanges(catalog.feed_models, catalog.overrides, preview.allModels) : [];
	if (remote && (!changes.length || changes.some(item => item.model_id !== change.model || !item.field.endsWith("/$rate")))) return "invalid";
	// Stop the experiment before publishing. A failed write must never restart it.
	if (change.tier === "standard") await experimentRequest(env, slug, change.model, { action: "reprice", actor });
	const result = remote
		? await client.rpc("save_provider_catalog_overrides", { ...common, p_changes: changes, p_feed_models: catalog.feed_models })
		: await client.rpc("save_provider_managed_catalog", { ...common, p_document: document });
	if (result.error?.message.includes("version_conflict")) return "conflict";
	if (result.error) throw result.error;
	try {
		const sync = await syncProviderCatalog(env, slug, "manual", undefined, execution);
		if (sync.status === "applied" && await matchesPublicRates(env, slug, change, change.after)) return "applied";
	} catch { /* The versioned edit was committed. The normal sync worker retries. */ }
	return "pending";
}
