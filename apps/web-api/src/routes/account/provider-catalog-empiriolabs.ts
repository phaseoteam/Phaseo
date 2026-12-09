import { readLimitedBody, type ProviderCatalogModelPreview } from "./provider-catalog";
import { applyCatalogOverrides, type CatalogOverrides } from "./provider-catalog-overrides";

// These are reviewed serving offers, not a general suffix-based model matcher.
const speedOffers = new Map([
	["moonshotai/kimi-k2.7-code-highspeed", "moonshotai/kimi-k2.7-code"],
	["minimax/minimax-m2.7-highspeed", "minimax/minimax-m2.7"],
	["xiaomi/mimo-v2.6-pro-ultraspeed", "xiaomi/mimo-v2.6-pro"],
]);

export function applyEmpirioLabsCatalogOverrides(feed: ProviderCatalogModelPreview[], overrides: CatalogOverrides): ProviderCatalogModelPreview[] {
	// Legacy speed-ID edits apply before their rows are grouped. New base-model
	// tier edits apply afterwards, when the fast tier exists. Keep the raw feed
	// as the stored baseline so legacy edits and reverts remain visible.
	const modelOverrides: CatalogOverrides = {};
	const tierOverrides: CatalogOverrides = {};
	for (const [id, fields] of Object.entries(overrides)) {
		for (const [field, edit] of Object.entries(fields)) {
			const tierField = field === "serviceTiers" || field.startsWith("/serviceTiers/");
			if (tierField && speedOffers.has(id)) throw new Error(`Review tier overrides on standalone speed offer ${id} before grouping.`);
			const target = tierField ? tierOverrides : modelOverrides;
			(target[id] ??= {})[field] = edit;
		}
	}
	return applyCatalogOverrides(normalizeEmpirioLabsCatalog(applyCatalogOverrides(feed, modelOverrides)), tierOverrides);
}

/**
 * EmpirioLabs' plain model list. Its per-model `native_inference` flag says whether
 * EmpirioLabs hosts the model itself. The v1.2 feed does not carry it.
 */
export const EMPIRIOLABS_MODEL_LIST_URL = "https://api.empiriolabs.ai/v1/models";

/** The list is about 2 MB; a larger body is not read, so a valid catalog import still completes. */
export const EMPIRIOLABS_MODEL_LIST_MAX_BYTES = 8 * 1024 * 1024;

/** Upstream model ID or advertised alias (the route's provider_model_slug) to EmpirioLabs' `native_inference` flag. */
export type EmpirioLabsNativeInference = Map<string, boolean>;

/**
 * Reads `native_inference` from the plain model list. Returns null when the list cannot be
 * loaded or read, so callers send no signal and existing routing ranks stay as they are.
 * Exact IDs win; an advertised alias is used only when it names exactly one listed model.
 */
export async function fetchEmpirioLabsNativeInference(fetcher: typeof fetch = fetch): Promise<EmpirioLabsNativeInference | null> {
	try {
		const response = await fetcher(EMPIRIOLABS_MODEL_LIST_URL, { headers: { accept: "application/json" }, redirect: "error", signal: AbortSignal.timeout(15_000) });
		if (!response.ok) return null;
		if (Number(response.headers.get("content-length") ?? 0) > EMPIRIOLABS_MODEL_LIST_MAX_BYTES) { await response.body?.cancel(); return null; }
		const body = JSON.parse(new TextDecoder().decode(await readLimitedBody(response, EMPIRIOLABS_MODEL_LIST_MAX_BYTES))) as { data?: unknown };
		if (!Array.isArray(body?.data)) return null;
		const flags: EmpirioLabsNativeInference = new Map();
		const aliases = new Map<string, boolean | null>();
		for (const entry of body.data) {
			if (!entry || typeof entry !== "object") continue;
			const { id, native_inference: native, aliases: entryAliases } = entry as { id?: unknown; native_inference?: unknown; aliases?: unknown };
			if (typeof id !== "string" || !id || typeof native !== "boolean") continue;
			flags.set(id, native);
			for (const alias of Array.isArray(entryAliases) ? new Set(entryAliases) : []) {
				if (typeof alias === "string" && alias && alias !== id) aliases.set(alias, aliases.has(alias) ? null : native);
			}
		}
		for (const [alias, native] of aliases) if (native !== null && !flags.has(alias)) flags.set(alias, native);
		return flags.size ? flags : null;
	} catch {
		return null;
	}
}

/**
 * Adds a routing-rank signal for each offer the plain list covers. Promotion ranks an
 * offer with `false` as last resort. This is routing only; it never sets a data policy.
 * Offers the list omits carry no signal and keep their current rank.
 */
export function withEmpirioLabsRoutingSignals<T extends ProviderCatalogModelPreview>(models: T[], flags: EmpirioLabsNativeInference | null): Array<T & { routingSignals?: { source: string; nativeInference: Record<string, boolean> } }> {
	if (!flags) return models;
	return models.map((model) => {
		const nativeInference: Record<string, boolean> = {};
		for (const slug of [model.providerModelSlug, ...(model.serviceTiers ?? []).map((tier) => tier.providerModelSlug)]) {
			const native = slug ? flags.get(slug) : undefined;
			if (native !== undefined) nativeInference[slug] = native;
		}
		return Object.keys(nativeInference).length ? { ...model, routingSignals: { source: EMPIRIOLABS_MODEL_LIST_URL, nativeInference } } : model;
	});
}

export function normalizeEmpirioLabsCatalog(models: ProviderCatalogModelPreview[]): ProviderCatalogModelPreview[] {
	const result = new Map(models.map((model) => [model.id, structuredClone(model)]));
	for (const [speedId, baseId] of speedOffers) {
		const speed = result.get(speedId);
		if (!speed) continue;
		const base = result.get(baseId);
		const hasAmbiguousTiers = (offer: ProviderCatalogModelPreview) => offer.serviceTiers?.length
			&& (offer.serviceTiers.length !== 1 || offer.serviceTiers[0].serviceTier !== "standard");
		if (!base || hasAmbiguousTiers(base) || hasAmbiguousTiers(speed)) {
			throw new Error(`EmpirioLabs speed offer ${speedId} requires an unambiguous standard offer.`);
		}
		if (speed.serviceTiers?.[0].upstreamServiceTier != null) {
			throw new Error(`EmpirioLabs speed offer ${speedId} has an incompatible upstream tier selector; review before grouping.`);
		}
		// V1.1 shares model limits/capabilities between tiers. Do not silently
		// flatten an upstream change which no longer fits that contract.
		for (const field of ["inputModalities", "outputModalities", "contextLength", "maxOutputTokens", "capabilities", "availableFrom", "deprecatedAt", "shutdownAt"] as const) {
			const value = (model: ProviderCatalogModelPreview) => field === "capabilities"
				? model.capabilities.map((capability) => [capability.id, [...capability.parameters].sort()]).sort(([a], [b]) => String(a).localeCompare(String(b)))
				: field === "inputModalities" || field === "outputModalities" ? [...model[field]].sort() : model[field];
			if (JSON.stringify(value(base)) !== JSON.stringify(value(speed))) {
				throw new Error(`EmpirioLabs speed offer ${speedId} differs in ${field}; review before grouping.`);
			}
		}
		base.serviceTiers = [base, speed].map((offer, index) => {
			const tier = offer.serviceTiers?.[0];
			const declarations = { ...offer.declarations, ...tier?.declarations };
			return ({
			...(Object.keys(declarations).length ? { declarations } : {}),
			...(tier?.dataPolicy !== undefined ? { dataPolicy: tier.dataPolicy } : {}),
			serviceTier: index === 0 ? "standard" : "fast",
			providerModelSlug: offer.providerModelSlug,
			upstreamServiceTier: tier?.upstreamServiceTier ?? null,
			availability: offer.availability,
			pricing: offer.pricing,
		}); });
		result.delete(speedId);
	}
	return [...result.values()];
}
