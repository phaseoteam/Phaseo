import { afterEach, expect, it, vi } from "vitest";
import { normalizeProviderCatalog } from "./provider-catalog";
import { publishPrices } from "./provider-hub-pricing";
import { syncProviderCatalog } from "./provider-catalog-sync";
import { getDataClient } from "@/data/supabase";
import type { Env } from "@/env";

vi.mock("@/data/supabase", () => ({ getDataClient: vi.fn() }));
vi.mock("./provider-catalog-sync", () => ({ syncProviderCatalog: vi.fn() }));

const before = { input: 1, output: 2, cache: null };
const version = "2026-01-01T00:00:00Z";
const change = { model: "lab/model", tier: "standard", version, before, after: { ...before, input: 0.8 } };
const pricing = ["input", "output"].map((direction, i) => ({
	meter_key: direction + "_text_tokens", unit: "token", unit_quantity: 1000000, modality: "text", direction,
	price_nanos: (i + 1) * 1e9, display_label: direction, display_unit: "1M tokens",
}));
const document = { data: [{ id: change.model, provider_model_slug: "model", name: "Model", availability: "ready",
	input_modalities: ["text"], output_modalities: ["text"], capabilities: [{ id: "text.generate", parameters: [] }], pricing }] };
const feed = normalizeProviderCatalog(document).allModels;

function setup(mode: string, conflict = false) {
	const calls: string[] = [];
	let saved: any;
	const rpc = vi.fn(async (name: string, args: any) => {
		calls.push(name);
		if (name === "get_v2_model_pricing") return { data: [{ provider: { api_provider_id: "compute" },
			pricing_rules: pricing.map((price, i) => ({ capability_id: "text.generate", meter: price.meter_key,
				currency: "USD", unit_size: 1000000, unit: "token", price_per_unit: saved && !i ? 0.8 : i + 1 })) }] };
		saved = args;
		return conflict ? { error: { message: "version_conflict" } } : {};
	});
	vi.mocked(getDataClient).mockReturnValue({ rpc, from: () => ({ select: () => ({ in: () => ({ neq: () => ({ data: pricing }) }) }) }) } as any);
	vi.mocked(syncProviderCatalog).mockResolvedValue({ status: "applied" });
	const env = { PROVIDER_EXPERIMENTS: { idFromName: String, get: () => ({ fetch: async () => { calls.push("stop"); return Response.json(null); } }) } } as unknown as Env;
	const publish = (expected = version, bindings = env) => publishPrices(bindings, {}, "compute", "actor", false, {
		source: { management_mode: mode, catalog_version: version }, catalog: document, feed_models: feed, overrides: {},
	}, { ...change, version: expected });
	return { calls, publish, saved: () => saved };
}
afterEach(() => vi.clearAllMocks());

it("stops the test before committing the approved price and verifies the new rates", async () => {
	const { publish, saved, calls } = setup("managed");
	expect(await publish()).toBe("applied");
	expect(calls).toEqual(["get_v2_model_pricing", "stop", "save_provider_managed_catalog", "get_v2_model_pricing"]);
	expect(saved()).toMatchObject({ p_expected_version: version, p_actor_id: "actor", p_actor_kind: "provider" });
	expect(saved().p_document.data[0].pricing[0].price_nanos).toBe(800000000);
});
it("publishes only the individual remote rate and exposes pending sync", async () => {
	const { publish, saved } = setup("remote");
	vi.mocked(syncProviderCatalog).mockRejectedValue(new Error("unavailable"));
	expect(await publish()).toBe("pending");
	expect(saved().p_changes).toEqual([{ model_id: change.model, field: "/pricing/input_text_tokens/$rate", value: expect.objectContaining({ priceNanos: 800000000 }) }]);
});
it("refuses a standard price write when the experiment controller is missing", async () => {
	const { publish, calls } = setup("managed");
	await expect(publish(version, {} as Env)).rejects.toThrow("experiment_unavailable");
	expect(calls).toEqual(["get_v2_model_pricing"]);
});
it("handles stale reviews and racing saves without syncing a rejected change", async () => {
	const { publish, calls } = setup("managed", true);
	expect(await publish("old")).toBe("conflict");
	expect(calls).toEqual([]);
	expect(await publish()).toBe("conflict");
	expect(syncProviderCatalog).not.toHaveBeenCalled();
});
