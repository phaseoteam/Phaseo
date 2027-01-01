import { QueryClient, dehydrate } from "@tanstack/react-query";
import { describe, expect, it, vi } from "vitest";
import {
	settingsApiProviderHeaderQuery,
	settingsApiProviderModelsQuery,
	settingsApiProvidersQuery,
} from "./catalog.queries";

vi.mock("./presets/presetModels", () => ({ fetchPresetModels: vi.fn() }));
vi.mock("@/lib/fetchers/frontend/fetchPublicCatalog", () => ({
	fetchFrontendAPIProviders: async () => [
		{ api_provider_id: "one", api_provider_name: "One", active_models: 1, country_code: "GB" },
		{ api_provider_id: "two", api_provider_name: "Two", active_models: 0 },
	],
	fetchFrontendAPIProviderHeader: async (id: string) =>
		id === "one" ? { api_provider_name: "One", country_code: "GB" } : null,
	fetchFrontendAPIProviderModels: async () => [
		{ model_id: "a", model_name: "A", is_active_gateway: true, supported_params: ["temperature"] },
		{ model_id: "b", model_name: "B", is_active_gateway: false },
		{ model_id: "c", model_name: "", is_active_gateway: null },
		{ model_id: "d", model_name: "D" },
	],
}));

describe("settings catalogue hydration", () => {
	it("keeps only routable provider IDs and names for presets", async () => {
		const client = new QueryClient();
		await client.fetchQuery(settingsApiProvidersQuery());
		expect(dehydrate(client).queries[0].state.data).toEqual([
			{ api_provider_id: "one", api_provider_name: "One" },
		]);
	});

	it("preserves missing BYOK providers and excludes only explicitly inactive models", async () => {
		const client = new QueryClient();
		expect(await client.fetchQuery(settingsApiProviderHeaderQuery("one"))).toEqual({ api_provider_name: "One" });
		expect(await client.fetchQuery(settingsApiProviderHeaderQuery("missing"))).toBeNull();
		expect(await client.fetchQuery(settingsApiProviderModelsQuery("one"))).toEqual([
			{ model_id: "a", model_name: "A" },
			{ model_id: "c", model_name: "" },
			{ model_id: "d", model_name: "D" },
		]);
	});
});
