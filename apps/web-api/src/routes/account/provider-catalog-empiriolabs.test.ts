import { describe, expect, it } from "vitest";
import { normalizeProviderCatalog } from "./provider-catalog";
import { normalizedCatalogDocument, type CatalogOverrides } from "./provider-catalog-overrides";
import { applyEmpirioLabsCatalogOverrides, EMPIRIOLABS_MODEL_LIST_MAX_BYTES, EMPIRIOLABS_MODEL_LIST_URL, fetchEmpirioLabsNativeInference, normalizeEmpirioLabsCatalog, withEmpirioLabsRoutingSignals } from "./provider-catalog-empiriolabs";

function model(id: string, upstream: string, price: number) {
	return { id, provider_model_slug: upstream, capabilities: ["chat.completions"], context_length: 200_000,
		pricing: [{ meter_key: "input_text_tokens", modality: "text", direction: "input", unit: "token", unit_quantity: 1_000_000, price_nanos: price, display_label: "Input", display_unit: "1M tokens" }] };
}

describe("EmpirioLabs legacy serving offers", () => {
	it("preserves distinct v1.2 standard and speed policies and declarations through grouping", () => {
		const data = [model("minimax/minimax-m2.7", "base", 123), model("minimax/minimax-m2.7-highspeed", "speed", 456)].map(({ pricing, provider_model_slug, ...base }, index) => ({
			...base, declarations: { tokenizer: `tokenizer-${index}` }, service_tiers: [{ service_tier: "standard", provider_model_slug, pricing,
				declarations: { deployment_region: index ? "EU" : "US" }, data_policy: { capabilities: [{ id: "text.generate", training_policy: "no_train", retention_mode: "none", retention_days: 0,
					zero_data_retention: !index, zdr_eligibility: index ? "ineligible" : "eligible", requirements: { contract_mode: "none", account_settings: [] }, privacy_policy_url: "https://provider.example/privacy", terms_of_service_url: "https://provider.example/terms" }] } }],
		}));
		const parsed = normalizeProviderCatalog({ schema_version: "1.2", data });
		expect(parsed.issues).toEqual([]);
		const grouped = normalizeEmpirioLabsCatalog(parsed.allModels);
		const roundtrip = normalizeProviderCatalog(normalizedCatalogDocument(grouped));
		expect(roundtrip.issues).toEqual([]);
		expect(roundtrip.allModels[0].serviceTiers?.map(tier => [tier.dataPolicy?.capabilities[0].zero_data_retention, tier.declarations?.tokenizer, tier.declarations?.deployment_region]))
			.toEqual([[true, "tokenizer-0", "US"], [false, "tokenizer-1", "EU"]]);
	});
	const edit = (value: unknown) => ({ value, actor_id: "operator", actor_kind: "phaseo" as const, edited_at: "2026-10-10T00:00:00Z" });
	const feed = () => normalizeProviderCatalog({ data: [model("minimax/minimax-m2.7", "base", 123), model("minimax/minimax-m2.7-highspeed", "speed", 456)] }).allModels;
	it("preserves the standard upstream selector and rejects selectors on relabeled speed offers", () => {
		const source = feed();
		source[0].serviceTiers = [{ serviceTier: "standard", providerModelSlug: "base", upstreamServiceTier: "default", availability: "ready", pricing: source[0].pricing }];
		expect(normalizeEmpirioLabsCatalog(source)[0].serviceTiers?.[0].upstreamServiceTier).toBe("default");
		for (const selector of ["standard", "default"] as const) {
			source[1].serviceTiers = [{ serviceTier: "standard", providerModelSlug: "speed", upstreamServiceTier: selector, availability: "ready", pricing: source[1].pricing }];
			expect(() => normalizeEmpirioLabsCatalog(source)).toThrow("incompatible upstream tier selector");
		}
	});
	it("preserves legacy speed-ID availability and price overrides across upstream refreshes", () => {
		const overrides: CatalogOverrides = { "minimax/minimax-m2.7-highspeed": {
			availability: edit("not_ready"), "/pricing/input_text_tokens/$rate": edit({ priceNanos: 789, unitQuantity: 1_000_000, unit: "token", displayUnit: "1M tokens" }),
		} };
		for (const source of [feed(), feed()]) {
			source[1].pricing[0].priceNanos = 999;
			const grouped = applyEmpirioLabsCatalogOverrides(source, overrides);
			expect(grouped[0].serviceTiers?.[1]).toMatchObject({ availability: "not_ready", pricing: [{ priceNanos: 789 }] });
			expect(source).toHaveLength(2);
			expect(source[1].pricing[0].priceNanos).toBe(999);
		}
	});
	it("also preserves new base-model fast-tier edits without resurrecting the standalone ID", () => {
		const overrides: CatalogOverrides = { "minimax/minimax-m2.7": { "/serviceTiers/fast/availability": edit("not_ready"), "/serviceTiers/fast/pricing/input_text_tokens/priceNanos": edit(789) } };
		const grouped = applyEmpirioLabsCatalogOverrides(feed(), overrides);
		expect(grouped).toHaveLength(1);
		expect(grouped[0].serviceTiers?.[1]).toMatchObject({ availability: "not_ready", pricing: [{ priceNanos: 789 }] });
	});
	it("honors removal of a legacy speed offer and follows upstream prices when edits are reverted", () => {
		const removed = applyEmpirioLabsCatalogOverrides(feed(), { "minimax/minimax-m2.7-highspeed": { $removed: edit(true) } });
		expect(removed).toHaveLength(1);
		expect(removed[0].serviceTiers).toBeUndefined();
		expect(applyEmpirioLabsCatalogOverrides(feed(), {})[0].serviceTiers?.[1].pricing[0].priceNanos).toBe(456);
	});
	it.each([
		["moonshotai/kimi-k2.7-code", "highspeed"],
		["minimax/minimax-m2.7", "highspeed"],
		["xiaomi/mimo-v2.6-pro", "ultraspeed"],
	])("imports %s as standard and fast with exact upstream IDs and rates", (base, suffix) => {
		const feed = normalizeProviderCatalog({ data: [model(base, "base-upstream", 123), model(`${base}-${suffix}`, "speed-upstream", 789)] }).allModels;
		const grouped = normalizeEmpirioLabsCatalog(feed);
		const preview = normalizeProviderCatalog(normalizedCatalogDocument(grouped));
		expect(preview.valid).toBe(true);
		expect(preview.allModels).toHaveLength(1);
		expect(preview.allModels[0].serviceTiers?.map((tier) => [tier.serviceTier, tier.providerModelSlug, tier.pricing[0].priceNanos])).toEqual([["standard", "base-upstream", 123], ["fast", "speed-upstream", 789]]);
		expect(feed).toHaveLength(2);
		expect(feed[0].serviceTiers).toBeUndefined();
	});
	it("does not guess that Turbo, Flash or unknown suffixes are serving tiers", () => {
		const feed = normalizeProviderCatalog({ data: [model("bytedance-seed/seed-2.1-turbo", "turbo", 123), model("acme/model-highspeed", "highspeed", 456)] }).allModels;
		expect(normalizeEmpirioLabsCatalog(feed)).toEqual(feed);
	});
	it("treats capability, parameter and modality order as immaterial", () => {
		const base = { ...model("minimax/minimax-m2.7", "base", 123), input_modalities: ["text", "image"], capabilities: [{ id: "responses", parameters: ["tools", "max_tokens"] }, { id: "chat.completions", parameters: [] }] };
		const speed = { ...base, id: "minimax/minimax-m2.7-highspeed", provider_model_slug: "fast", input_modalities: ["image", "text"], capabilities: [{ id: "chat.completions", parameters: [] }, { id: "responses", parameters: ["max_tokens", "tools"] }] };
		expect(normalizeEmpirioLabsCatalog(normalizeProviderCatalog({ data: [base, speed] }).allModels)).toHaveLength(1);
	});
	it("rejects changed capability or limit contracts rather than flattening them", () => {
		const feed = normalizeProviderCatalog({ data: [model("minimax/minimax-m2.7", "base", 123), { ...model("minimax/minimax-m2.7-highspeed", "fast", 456), context_length: 100_000 }] }).allModels;
		expect(() => normalizeEmpirioLabsCatalog(feed)).toThrow("differs in contextLength");
		expect(() => normalizeEmpirioLabsCatalog(feed.slice(1))).toThrow("requires an unambiguous standard offer");
	});
});

describe("EmpirioLabs native inference routing signal", () => {
	const list = (body: unknown, status = 200) => (async () => Response.json(body, { status })) as unknown as typeof fetch;
	it("reads boolean native_inference flags by upstream model ID", async () => {
		const flags = await fetchEmpirioLabsNativeInference(list({ data: [{ id: "muse-ember-1-1", native_inference: false }, { id: "own-model", native_inference: true }, { id: "unknown" }, { id: "odd", native_inference: "false" }] }));
		expect(flags && Object.fromEntries(flags)).toEqual({ "muse-ember-1-1": false, "own-model": true });
	});
	it("matches unambiguous advertised aliases and keeps exact IDs first", async () => {
		const flags = await fetchEmpirioLabsNativeInference(list({ data: [
			{ id: "kimi-k2-7-code-highspeed", native_inference: false, aliases: ["moonshotai/kimi-k2.7-code-highspeed", "shared", "own-model"] },
			{ id: "own-model", native_inference: true, aliases: ["shared", "acme/own-model"] },
		] }));
		expect(flags && Object.fromEntries(flags)).toEqual({ "kimi-k2-7-code-highspeed": false, "moonshotai/kimi-k2.7-code-highspeed": false, "own-model": true, "acme/own-model": true });
	});
	it("returns no signal when the list exceeds the size cap", async () => {
		const big = new ReadableStream({ start(controller) { controller.enqueue(new Uint8Array(EMPIRIOLABS_MODEL_LIST_MAX_BYTES + 1)); controller.close(); } });
		expect(await fetchEmpirioLabsNativeInference((async () => new Response(big, { status: 200 })) as unknown as typeof fetch)).toBeNull();
		const declared = new Response("{}", { status: 200, headers: { "content-length": String(EMPIRIOLABS_MODEL_LIST_MAX_BYTES + 1) } });
		expect(await fetchEmpirioLabsNativeInference((async () => declared) as unknown as typeof fetch)).toBeNull();
	});
	it.each([
		["an HTTP error", list({ error: "unavailable" }, 503)],
		["an unexpected body", list({ models: [] })],
		["no flags", list({ data: [{ id: "x" }] })],
		["a network failure", (async () => { throw new Error("offline"); }) as unknown as typeof fetch],
	])("returns no signal after %s", async (_, fetcher) => {
		expect(await fetchEmpirioLabsNativeInference(fetcher)).toBeNull();
	});
	it("attaches routing signals only for listed offers, including speed tiers", () => {
		const grouped = normalizeEmpirioLabsCatalog(normalizeProviderCatalog({ data: [model("minimax/minimax-m2.7", "base", 123), model("minimax/minimax-m2.7-highspeed", "speed", 456), model("acme/unlisted", "unlisted", 1)] }).allModels);
		const result = withEmpirioLabsRoutingSignals(grouped, new Map([["base", true], ["speed", false]]));
		expect(result[0].routingSignals).toEqual({ source: EMPIRIOLABS_MODEL_LIST_URL, nativeInference: { base: true, speed: false } });
		expect(result[1]).not.toHaveProperty("routingSignals");
		expect(withEmpirioLabsRoutingSignals(grouped, null)).toBe(grouped);
	});
});
