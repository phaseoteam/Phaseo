import { experimentRequest } from "./provider-hub-experiments";
import type { PriceEdit as Change } from "./provider-hub-price-schema";
import { patchPrices, type PriceDocument } from "./provider-hub-price-patch";
import type { Env } from "@/env";
import { getDataClient } from "@/data/supabase";
import { normalizeProviderCatalog, validateProviderCatalogPricingMeters } from "./provider-catalog";
import { catalogOverrideChanges } from "./provider-catalog-overrides";
import { syncProviderCatalog } from "./provider-catalog-sync";
import { textRates } from "./provider-hub-report";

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
	catalog: { source: { management_mode: string; catalog_version: string }; catalog: PriceDocument;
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
