import { beforeEach, describe, expect, it, vi } from "vitest";

const guardAuthMock = vi.fn();
const fetchCatalogueMock = vi.fn();

vi.mock("@pipeline/before/guards", () => ({
	guardAuth: (...args: any[]) => guardAuthMock(...args),
}));

vi.mock("./models.catalogue", async () => {
	const actual = await vi.importActual<typeof import("./models.catalogue")>("./models.catalogue");
	return { ...actual, fetchCatalogue: (...args: any[]) => fetchCatalogueMock(...args) };
});

import { buildEndpointModels, endpointModelHandler, endpointModelsHandler } from "./models.by-endpoint";
import type { CatalogueModel, PricingSummary, ProviderInfo } from "./models.catalogue";

function pricing(meters: Record<string, [string, string, number]>): PricingSummary {
	return {
		pricing_plan: "standard",
		meters: Object.fromEntries(Object.entries(meters).map(([name, [provider, price, unitSize]]) => [name, {
			provider_id: provider,
			unit: "token",
			unit_size: unitSize,
			price_per_unit: price,
			currency: "USD",
		}])),
	};
}

function provider(id: string, endpoint: string, extra: Partial<ProviderInfo> = {}): ProviderInfo {
	return {
		api_provider_id: id,
		api_provider_name: id.toUpperCase(),
		execution_regions: [],
		data_regions: [],
		provider_model_slug: `${id}-slug`,
		is_active_gateway: true,
		availability_status: "active",
		availability_reason: "active",
		provider_status: "active",
		provider_routing_status: "active",
		model_routing_status: "active",
		capability_status: "active",
		effective_from: null,
		effective_to: null,
		endpoints: [endpoint as any],
		input_modalities: ["text"],
		output_modalities: ["embedding"],
		params: [],
		params_detail: {},
		service_tiers: ["standard"],
		...extra,
	};
}

function model(id: string, providers: ProviderInfo[], extra: Partial<CatalogueModel> = {}): CatalogueModel {
	const providerEndpointCapabilities: CatalogueModel["provider_endpoint_capabilities"] = {};
	for (const entry of providers) {
		providerEndpointCapabilities[entry.api_provider_id] = Object.fromEntries(
			entry.endpoints.map((endpoint) => [endpoint, { ...entry, endpoints: [endpoint] }]),
		);
	}
	return {
		model_id: id,
		base_model_id: id,
		variant_kind: "standard",
		previous_model_id: null,
		replacement_model_id: null,
		name: id.split("/")[1] ?? id,
		description: null,
		release_date: null,
		deprecation_date: null,
		retirement_date: null,
		status: "active",
		organisation_id: id.split("/")[0] ?? null,
		organisation_name: "Org",
		organisation_colour: null,
		aliases: [],
		endpoints: Array.from(new Set(providers.flatMap((entry) => entry.endpoints))),
		input_types: ["text"],
		output_types: ["text"],
		details: {},
		providers,
		provider_endpoint_capabilities: providerEndpointCapabilities,
		supported_params: [],
		supported_params_detail: {},
		top_provider: null,
		pricing: { pricing_plan: "standard", meters: {} },
		provider_pricing: {},
		provider_endpoint_pricing: {},
		availability: {
			status: "active",
			provider_count: providers.length,
			active_provider_count: providers.length,
			coming_soon_provider_count: 0,
			inactive_provider_count: 0,
		},
		...extra,
	};
}

const embedModel = model(
	"openai/text-embedding-3-small",
	[
		provider("openai", "text.embed", {
			params: ["dimensions"],
			params_detail: { dimensions: { type: "integer", min: 1, max: 1536 } },
		}),
		provider("azure", "text.embed"),
	],
	{
		aliases: ["text-embedding-3-small"],
		input_types: ["text"],
		output_types: ["embedding"],
		details: { input_context_length: 8191 },
		provider_endpoint_pricing: {
			openai: { "text.embed": pricing({ input_text_tokens: ["openai", "0.02", 1_000_000] }) },
			azure: { "text.embed": pricing({ input_text_tokens: ["azure", "0.03", 1_000_000] }) },
		},
	},
);

const chatAndTranscribeModel = model(
	"openai/gpt-4o-transcribe",
	[
		provider("openai", "audio.transcription", {
			input_modalities: ["audio"],
			output_modalities: ["text"],
			params: ["language", "prompt"],
			params_detail: { language: { type: "string" } },
			endpoints: ["audio.transcription" as any, "chat.completions" as any],
		}),
	],
	{
		input_types: ["text", "audio"],
		output_types: ["text"],
		provider_endpoint_pricing: {
			openai: {
				"audio.transcription": pricing({ input_audio_tokens: ["openai", "2.5", 1_000_000] }),
				"chat.completions": pricing({ input_text_tokens: ["openai", "2.5", 1_000_000] }),
			},
		},
	},
);
// The per-endpoint map gives transcription audio input only; chat stays text in, text out.
chatAndTranscribeModel.provider_endpoint_capabilities.openai["chat.completions"] = {
	...chatAndTranscribeModel.providers[0],
	endpoints: ["chat.completions" as any],
	input_modalities: ["text"],
	params: ["temperature"],
	params_detail: { temperature: { type: "number" } },
};

const imageModel = model(
	"google/nano-banana",
	[
		provider("google", "image.generate", { input_modalities: ["text", "image"], output_modalities: ["image"] }),
		provider("fal", "images.edits", { input_modalities: ["text", "image"], output_modalities: ["image"] }),
	],
	{ input_types: ["text", "image"], output_types: ["image"] },
);

const speechModel = model("openai/tts-1", [
	provider("openai", "audio.speech", { input_modalities: ["text"], output_modalities: ["audio"], params: ["voice"] }),
]);

const rerankModel = model("cohere/rerank-v3.5", [
	provider("cohere", "text.rerank", { output_modalities: ["text"] }),
]);

const catalogue = [embedModel, chatAndTranscribeModel, imageModel, speechModel, rerankModel];

describe("buildEndpointModels", () => {
	it("lists only models with a provider serving the endpoint", () => {
		expect(buildEndpointModels(catalogue, "embeddings").map((m) => m.id)).toEqual(["openai/text-embedding-3-small"]);
		expect(buildEndpointModels(catalogue, "rerank").map((m) => m.id)).toEqual(["cohere/rerank-v3.5"]);
		expect(buildEndpointModels(catalogue, "audio.speech").map((m) => m.id)).toEqual(["openai/tts-1"]);
		expect(buildEndpointModels(catalogue, "audio.transcriptions").map((m) => m.id)).toEqual(["openai/gpt-4o-transcribe"]);
		expect(buildEndpointModels(catalogue, "images").map((m) => m.id)).toEqual(["google/nano-banana"]);
	});

	it("returns per-endpoint pricing, limits, parameters and the cheapest price per meter", () => {
		const [item] = buildEndpointModels(catalogue, "embeddings");
		expect(item).toMatchObject({
			id: "openai/text-embedding-3-small",
			model: "openai/text-embedding-3-small",
			object: "model",
			endpoints: ["/v1/embeddings"],
			input_modalities: ["text"],
			output_modalities: ["embedding"],
			limits: { input_tokens: 8191, output_tokens: null },
			supported_params: ["dimensions"],
			pricing: { meters: { input_text_tokens: { provider_id: "openai", price_per_unit: "0.02" } } },
		});
		expect(item.supported_params_detail.dimensions).toMatchObject({ providers: ["openai"] });
		expect(item.parameter_specs).toHaveProperty("dimensions");
		expect(item.providers.map((p) => [p.id, p.pricing.meters.input_text_tokens?.price_per_unit])).toEqual([
			["openai", "0.02"],
			["azure", "0.03"],
		]);
	});

	it("uses the endpoint's own modalities, parameters and pricing, not the model's other endpoints", () => {
		const [item] = buildEndpointModels(catalogue, "audio.transcriptions");
		expect(item.endpoints).toEqual(["/v1/audio/transcriptions"]);
		expect(item.input_modalities).toEqual(["audio"]);
		expect(item.supported_params).toEqual(["language", "prompt"]);
		expect(Object.keys(item.pricing.meters)).toEqual(["input_audio_tokens"]);
	});

	it("covers both image generation and edits", () => {
		const [item] = buildEndpointModels(catalogue, "images");
		expect(item.endpoints).toEqual(["/v1/images/edits", "/v1/images/generations"]);
		expect(item.providers.map((p) => [p.id, p.endpoints])).toEqual([
			["google", ["/v1/images/generations"]],
			["fal", ["/v1/images/edits"]],
		]);
		expect(item.input_modalities).toEqual(["image", "text"]);
		expect(item.output_modalities).toEqual(["image"]);
	});

	it("filters providers by supported parameter", () => {
		expect(buildEndpointModels(catalogue, "embeddings", ["dimensions"])[0].providers.map((p) => p.id)).toEqual(["openai"]);
		expect(buildEndpointModels(catalogue, "embeddings", ["voice"])).toEqual([]);
	});

	it("leaves pricing empty when the endpoint has no price, instead of showing another endpoint's", () => {
		const chatPriceOnly = {
			...chatAndTranscribeModel,
			provider_pricing: { openai: pricing({ input_text_tokens: ["openai", "2.5", 1_000_000] }) },
			provider_endpoint_pricing: {
				openai: { "chat.completions": pricing({ input_text_tokens: ["openai", "2.5", 1_000_000] }) },
			},
		};
		const [item] = buildEndpointModels([chatPriceOnly], "audio.transcriptions");
		expect(item.providers[0].pricing).toEqual({ pricing_plan: "standard", meters: {} });
		expect(item.pricing).toEqual({ pricing_plan: "standard", meters: {} });
	});

	it("falls back to provider-wide pricing for cached catalogues without the per-endpoint map", () => {
		const legacy = {
			...embedModel,
			provider_pricing: { openai: pricing({ input_text_tokens: ["openai", "0.02", 1_000_000] }) },
			provider_endpoint_pricing: undefined,
		} as unknown as typeof embedModel;
		const [item] = buildEndpointModels([legacy], "embeddings");
		expect(item.providers.find((p) => p.id === "openai")?.pricing.meters.input_text_tokens?.price_per_unit).toBe("0.02");
	});
});

describe("endpoint model routes", () => {
	beforeEach(() => {
		guardAuthMock.mockReset();
		fetchCatalogueMock.mockReset();
		guardAuthMock.mockResolvedValue({ ok: true, value: { workspaceId: "ws_test", apiKeyId: "key_test" } });
		fetchCatalogueMock.mockImplementation(async () => structuredClone(catalogue));
	});

	it("reads the same cached catalogue entry as an unfiltered model list", async () => {
		const response = await endpointModelsHandler("embeddings")(new Request("https://api.example.com/v1/embeddings/models"));
		expect(response.status).toBe(200);
		expect(fetchCatalogueMock).toHaveBeenCalledTimes(1);
		expect(fetchCatalogueMock).toHaveBeenCalledWith({ availability: "active" });
		expect(response.headers.get("Cache-Control")).toBe("private, max-age=300, stale-while-revalidate=300");
		expect(response.headers.get("ETag")).toMatch(/^W\//);
		const body = await response.json();
		expect(body.object).toBe("list");
		expect(body.data.map((m: any) => m.id)).toEqual(["openai/text-embedding-3-small"]);
	});

	it("answers If-None-Match with 304", async () => {
		const first = await endpointModelsHandler("rerank")(new Request("https://api.example.com/v1/rerank/models"));
		const etag = first.headers.get("ETag")!;
		const second = await endpointModelsHandler("rerank")(new Request("https://api.example.com/v1/rerank/models", {
			headers: { "If-None-Match": etag },
		}));
		expect(second.status).toBe(304);
	});

	it("passes through auth failures without reading the catalogue", async () => {
		guardAuthMock.mockResolvedValue({ ok: false, response: new Response("no", { status: 401 }) });
		const response = await endpointModelsHandler("embeddings")(new Request("https://api.example.com/v1/embeddings/models"));
		expect(response.status).toBe(401);
		expect(fetchCatalogueMock).not.toHaveBeenCalled();
	});

	it("rejects keys without models:read", async () => {
		guardAuthMock.mockResolvedValue({ ok: true, value: { workspaceId: "ws", apiKeyId: "k", scopes: ["credits:read"] } });
		const response = await endpointModelsHandler("embeddings")(new Request("https://api.example.com/v1/embeddings/models"));
		expect(response.status).toBe(403);
	});

	it("returns one model by Phaseo id or alias, always with the Phaseo id", async () => {
		const handler = endpointModelHandler("embeddings");
		const byId = await handler(new Request("https://api.example.com/v1/embeddings/models/openai/text-embedding-3-small"));
		expect(byId.status).toBe(200);
		expect((await byId.json()).id).toBe("openai/text-embedding-3-small");

		embedModel.aliases = ["openai/embed-small"];
		const byAlias = await handler(new Request("https://api.example.com/v1/embeddings/models/openai/embed-small"));
		embedModel.aliases = ["text-embedding-3-small"];
		expect(byAlias.status).toBe(200);
		expect((await byAlias.json()).id).toBe("openai/text-embedding-3-small");
	});

	it("returns 404 for a model that does not serve the endpoint", async () => {
		const response = await endpointModelHandler("audio.transcriptions")(
			new Request("https://api.example.com/v1/audio/transcriptions/models/openai/tts-1"),
		);
		expect(response.status).toBe(404);
		expect(await response.json()).toMatchObject({ error: "not_found" });
	});
});
