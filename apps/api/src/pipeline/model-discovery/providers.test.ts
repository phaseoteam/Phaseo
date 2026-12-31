import { describe, expect, it } from "vitest";
import { MODEL_DISCOVERY_PROVIDERS } from "./providers";

describe("MODEL_DISCOVERY_PROVIDERS", () => {
	it("discovers Inference.net's public catalog without inference credentials", () => {
		const provider = MODEL_DISCOVERY_PROVIDERS.find((entry) => entry.providerId === "inference-net");

		expect(provider).toMatchObject({
			modelsEndpoint: "https://api.inference.net/v1/models",
			authStyle: "none",
		});
	});

	it("includes the newly supported self-serve providers with model APIs", () => {
		const providerIds = new Set(MODEL_DISCOVERY_PROVIDERS.map((provider) => provider.providerId));

		expect(providerIds.has("avian")).toBe(true);
		expect(providerIds.has("baidu")).toBe(true);
		expect(providerIds.has("darkbloom")).toBe(true);
		expect(providerIds.has("ambient")).toBe(true);
		expect(providerIds.has("featherless")).toBe(true);
		expect(providerIds.has("inference-net")).toBe(true);
		expect(providerIds.has("doubleword")).toBe(true);
		expect(providerIds.has("mancer")).toBe(true);
		expect(providerIds.has("mara")).toBe(true);
		expect(providerIds.has("minimax")).toBe(true);
		expect(providerIds.has("reka")).toBe(true);
		expect(providerIds.has("switchpoint")).toBe(true);
		expect(providerIds.has("upstage")).toBe(true);
		expect(providerIds.has("wafer")).toBe(true);
		expect(providerIds.has("typesafe")).toBe(true);
		expect(providerIds.has("streamlake")).toBe(false);
	});

	it("uses native discovery entries for vertex regions", () => {
		const providerIds = new Set(MODEL_DISCOVERY_PROVIDERS.map((provider) => provider.providerId));

		expect(providerIds.has("voyage")).toBe(true);
		expect(providerIds.has("google-vertex")).toBe(true);
		expect(providerIds.has("google-vertex-eu")).toBe(true);
	});

	it("does not include known alias-only provider ids", () => {
		const providerIds = new Set(MODEL_DISCOVERY_PROVIDERS.map((provider) => provider.providerId));

		expect(providerIds.has("arcee")).toBe(false);
		expect(providerIds.has("atlas-cloud")).toBe(false);
		expect(providerIds.has("liquid")).toBe(false);
		expect(providerIds.has("moonshot-ai")).toBe(false);
		expect(providerIds.has("novitaai")).toBe(false);
		expect(providerIds.has("tensorx")).toBe(false);
		expect(providerIds.has("tensorix")).toBe(true);
		expect(providerIds.has("voyageai")).toBe(false);
		expect(providerIds.has("x-ai")).toBe(false);
		expect(providerIds.has("xai")).toBe(false);
		expect(providerIds.has("zai")).toBe(false);
	});

	it("watches Fastino separately from the retired Pioneer provider", () => {
		const fastino = MODEL_DISCOVERY_PROVIDERS.find((provider) => provider.providerId === "fastino");

		expect(fastino).toMatchObject({ providerName: "Fastino", modelsEndpoint: "https://api.fastino.ai/v1/models", authStyle: "none" });
		expect(MODEL_DISCOVERY_PROVIDERS.some((provider) => provider.providerId === "pioneer")).toBe(false);
	});

	it("does not poll Clarifai while its API host does not resolve", () => {
		const providerIds = new Set(MODEL_DISCOVERY_PROVIDERS.map((provider) => provider.providerId));

		expect(providerIds.has("clarifai")).toBe(false);
	});

	it("does not include external aggregators in routable discovery", () => {
		const providerIds = new Set(MODEL_DISCOVERY_PROVIDERS.map((provider) => provider.providerId));

		expect(providerIds.has("openrouter")).toBe(false);
	});

	it("accepts deployed credential aliases for linked providers", () => {
		const providers = new Map(MODEL_DISCOVERY_PROVIDERS.map((provider) => [provider.providerId, provider]));

		expect(providers.get("gmicloud")?.apiKeyEnv).toContain("GMI_CLOUD_API_KEY");
		expect(providers.get("nebius-token-factory")?.apiKeyEnv).toContain("NEBIUS_TOKEN_FACTORY_API_KEY");
		expect(providers.get("amazon-bedrock")?.apiKeyEnv).toContain("AMAZON_BEDROCK_MANTLE_API_KEY");
	});

	it("lists each provider id once so seen-model upserts never repeat a conflict key", () => {
		const counts = new Map<string, number>();
		for (const provider of MODEL_DISCOVERY_PROVIDERS) {
			counts.set(provider.providerId, (counts.get(provider.providerId) ?? 0) + 1);
		}
		const duplicates = Array.from(counts).filter(([, count]) => count > 1).map(([providerId]) => providerId);

		expect(duplicates).toEqual([]);
	});

	it("prefers the native discovery entry when a provider is also OpenAI-compatible", () => {
		const empiriolabs = MODEL_DISCOVERY_PROVIDERS.filter((provider) => provider.providerId === "empiriolabs");

		expect(empiriolabs).toHaveLength(1);
		expect(empiriolabs[0]).toMatchObject({
			modelsEndpoint: "https://api.empiriolabs.ai/v1/models",
			authStyle: "none",
		});
	});

	it("watches Liquid AI's decision models list with the gateway key", () => {
		const liquid = MODEL_DISCOVERY_PROVIDERS.filter((provider) => provider.providerId === "liquid-ai");

		expect(liquid).toHaveLength(1);
		expect(liquid[0]).toMatchObject({
			modelsEndpoint: "https://api.liquid.ai/decisions/v1/models",
			apiKeyEnv: ["LIQUID_AI_API_KEY"],
			authStyle: "bearer",
		});
	});

	it("includes models.dev parity aggregator and public catalog endpoints", () => {
		const providers = new Map(MODEL_DISCOVERY_PROVIDERS.map((provider) => [provider.providerId, provider]));
		for (const providerId of ["crossmodel", "digitalocean", "empiriolabs", "llmgateway", "ovhcloud", "fastino", "vercel"]) {
			expect(providers.has(providerId), providerId).toBe(true);
		}
		for (const providerId of ["huggingface", "kilo", "nano-gpt", "fastrouter", "requesty"]) {
			expect(providers.has(providerId), providerId).toBe(false);
		}
		expect(providers.get("ambient")).toMatchObject({
			modelsEndpoint: "https://api.ambient.xyz/v1/models",
			authStyle: "none",
		});
		expect(providers.get("cerebras")).toMatchObject({
			modelsEndpoint: "https://api.cerebras.ai/public/v1/models",
			authStyle: "none",
		});
		expect(providers.get("cloudflare")).toMatchObject({
			modelsEndpoint: expect.stringContaining("{accountId}"),
			modelsEndpointParams: {
				accountId: ["CLOUDFLARE_WORKERS_AI_SYNC_ACCOUNT_ID", "CLOUDFLARE_ACCOUNT_ID"],
			},
		});
		expect(providers.get("novita")).toMatchObject({
			modelsEndpoint: "https://api.novita.ai/openai/v1/models",
			authStyle: "optional_bearer",
		});
		expect(providers.get("ovhcloud")).toMatchObject({
			modelsEndpoint: "https://catalog.endpoints.ai.ovh.net/rest/v2/openrouter",
			authStyle: "none",
		});
		expect(providers.get("together")).toMatchObject({
			modelsEndpoint: "https://api.together.ai/v1/models",
		});
		expect(providers.get("io-net")).toMatchObject({
			baseUrl: "https://api.intelligence.io.solutions/api/v1",
			authStyle: "optional_bearer",
		});
		expect(providers.get("prime-intellect")).toMatchObject({
			providerName: "Prime Intellect",
			baseUrl: "https://api.pinference.ai",
			pathPrefix: "/api/v1",
			apiKeyEnv: ["PRIME_INTELLECT_API_KEY"],
			authStyle: "optional_bearer",
		});
		expect(providers.get("tenstorrent")).toMatchObject({
			modelsEndpoint: "https://console.tenstorrent.com/v1/openrouter/models",
			authStyle: "none",
		});
		// Public lists are checked without a key; a bundled key is sent when present.
		for (const [providerId, baseUrl, apiKeyEnv] of [
			["pareto-inference", "https://api.paretoinference.com", "PARETO_INFERENCE_API_KEY"],
			["nearai", "https://cloud-api.near.ai", "NEAR_AI_API_KEY"],
			["inceptron", "https://api.inceptron.io", "INCEPTRON_API_KEY"],
		]) {
			expect(providers.get(providerId), providerId).toMatchObject({ baseUrl, pathPrefix: "/v1", apiKeyEnv: [apiKeyEnv], authStyle: "optional_bearer" });
		}
		expect(providers.get("assemblyai")).toMatchObject({ modelsEndpoint: "https://tts.us.assemblyai.com/v1/openai/models", authStyle: "none" });
		expect(providers.get("speechify")).toMatchObject({ modelsEndpoint: "https://api.speechify.ai/v1/audio/models", apiKeyEnv: ["SPEECHIFY_API_KEY"], authStyle: "bearer" });
		// DigitalOcean keeps its native public catalogue watcher rather than the keyed /v1/models.
		expect(providers.get("digitalocean")).toMatchObject({ authStyle: "none" });
		for (const [providerId, apiKeyEnv] of [
			["kt", "KT_TOKEN_FACTORY_API_KEY"],
			["dekallm", "DEKALLM_API_KEY"],
			["river", "RIVER_API_KEY"],
			["pearl-research", "PEARL_RESEARCH_API_KEY"],
			["ant-digital", "ANT_DIGITAL_API_KEY"],
			["modal", "MODAL_API_KEY"],
			["subquadratic", "SUBQ_API_KEY"],
		]) {
			expect(providers.get(providerId), providerId).toMatchObject({ apiKeyEnv: [apiKeyEnv], authStyle: "bearer" });
		}
		expect(providers.get("subquadratic")).toMatchObject({ providerName: "Subquadratic", baseUrl: "https://api.subq.ai", pathPrefix: "/v1" });
		expect(providers.get("typesafe")).toMatchObject({
			providerName: "TypeSafe",
			modelsEndpoint: "https://api.typesafe.ai/v1/models",
			apiKeyEnv: ["TYPESAFE_API_KEY"],
			authStyle: "bearer",
		});
		expect(providers.get("minimax")).toMatchObject({
			baseUrl: "https://api.minimax.io",
			pathPrefix: "/v1",
			apiKeyEnv: ["MINIMAX_API_KEY"],
		});
		expect(providers.get("stepfun")?.baseUrl).toBe("https://api.stepfun.ai");
		expect(providers.get("reka")).toMatchObject({
			baseUrl: "https://api.reka.ai",
			pathPrefix: "/v1",
			authStyle: "bearer",
		});
	});
});
