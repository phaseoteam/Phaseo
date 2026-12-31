import { MODEL_DISCOVERY_PROVIDERS } from "./providers";
import { afterAll, afterEach, describe, expect, it } from "vitest";
import {
	assertSafeDiscoverySnapshot,
	buildProviderApiModelSnapshotDiff,
	confirmModelRemovals,
	DEFAULT_REMOVAL_CONFIRM_MINUTES,
	MAX_REMOVAL_CONFIRM_MINUTES,
	removalConfirmAfterMs,
	collapseDiscordProviderChanges,
	createSharedProviderModelsFetcher,
	extractDiscoveredModels,
	extractListedModels,
	extractProviderApiModelSnapshot,
	fetchProviderModels,
	formatPricingSample,
	getDiscordProviderFamilyId,
	loadLatestDiscordNotificationFingerprint,
	saveDiscordNotificationFingerprint,
	resolveDiscoveryApiKey,
	resolveProviderModelsEndpoint,
} from "./helpers";
import {
	buildPrivateModelDiscoveryMessage,
	computePrivateModelDiscoveryFingerprint,
	sendPrivateModelDiscoveryNotification,
} from "./private-model-discovery-notifications";
import { installFetchMock, jsonResponse } from "../../../tests/helpers/mock-fetch";
import { setupRuntimeFromEnv, teardownTestRuntime } from "../../../tests/helpers/runtime";

const POOLSIDE_DISCOVERY_PROVIDER = {
	providerId: "poolside",
	providerName: "Poolside",
	modelsEndpoint: "https://inference.poolside.ai/v1/models",
	pathPrefix: "/v1",
	baseUrlEnv: ["POOLSIDE_BASE_URL"],
	apiKeyEnv: ["POOLSIDE_API_KEY"],
} as const;

const GOOGLE_VERTEX_DISCOVERY_PROVIDER = {
	providerId: "google-vertex",
	providerName: "Google Vertex",
	modelsEndpoint:
		"https://aiplatform.googleapis.com/v1beta1/publishers/google/models?listAllVersions=true&pageSize=300",
	apiKeyEnv: ["GOOGLE_VERTEX_ACCESS_TOKEN", "GOOGLE_VERTEX_API_KEY"],
	authStyle: "google_vertex",
} as const;

const MINIMAX_DISCOVERY_PROVIDER = {
	providerId: "minimax",
	providerName: "MiniMax",
	baseUrl: "https://api.minimax.io",
	pathPrefix: "/v1",
	apiKeyEnv: ["MINIMAX_API_KEY"],
	authStyle: "bearer",
} as const;

const TYPESAFE_DISCOVERY_PROVIDER = {
	providerId: "typesafe",
	providerName: "TypeSafe",
	modelsEndpoint: "https://api.typesafe.ai/v1/models",
	apiKeyEnv: ["TYPESAFE_API_KEY"],
	authStyle: "bearer",
} as const;

afterEach(() => {
	teardownTestRuntime();
});

afterAll(() => {
	teardownTestRuntime();
});

describe("resolveProviderModelsEndpoint", () => {
	it("resolves MiniMax's OpenAI-compatible models endpoint", () => {
		expect(resolveProviderModelsEndpoint(MINIMAX_DISCOVERY_PROVIDER)).toBe(
			"https://api.minimax.io/v1/models",
		);
	});

	it("interpolates encoded endpoint parameters from Worker bindings", () => {
		setupRuntimeFromEnv({
			CLOUDFLARE_ACCOUNT_ID: "account/id",
		} as any);

		expect(resolveProviderModelsEndpoint({
			providerId: "cloudflare",
			providerName: "Cloudflare Workers AI",
			modelsEndpoint: "https://api.cloudflare.com/client/v4/accounts/{accountId}/ai/models/search?format=openrouter",
			modelsEndpointParams: { accountId: ["CLOUDFLARE_ACCOUNT_ID"] },
		})).toBe(
			"https://api.cloudflare.com/client/v4/accounts/account%2Fid/ai/models/search?format=openrouter",
		);
	});
	it("appends the poolside openai prefix when the base url override is a root domain", () => {
		setupRuntimeFromEnv({
			POOLSIDE_BASE_URL: "https://poolside.example",
		} as any);

		expect(resolveProviderModelsEndpoint(POOLSIDE_DISCOVERY_PROVIDER)).toBe(
			"https://poolside.example/v1/models",
		);
	});

	it("appends only /models when the poolside base url override already includes /v1", () => {
		setupRuntimeFromEnv({
			POOLSIDE_BASE_URL: "https://poolside.example/v1",
		} as any);

		expect(resolveProviderModelsEndpoint(POOLSIDE_DISCOVERY_PROVIDER)).toBe(
			"https://poolside.example/v1/models",
		);
	});
});

describe("createSharedProviderModelsFetcher", () => {
	const venice = { providerId: "venice", providerName: "Venice", baseUrl: "https://api.venice.ai/api/v1", apiKeyEnv: ["VENICE_API_KEY"] };
	const veniceE2ee = { ...venice, providerId: "venice-e2ee", providerName: "Venice E2EE" };

	it("makes one upstream request for entries that share a URL and key", async () => {
		const fetchMock = installFetchMock([{
			match: (url) => url === "https://api.venice.ai/api/v1/models",
			response: () => jsonResponse({ data: [{ id: "venice-uncensored" }, { id: "qwen3-235b" }] }),
		}]);
		try {
			const fetchPayload = createSharedProviderModelsFetcher();
			const [plain, e2ee] = await Promise.all([
				fetchProviderModels(venice, "venice-key", fetchPayload),
				fetchProviderModels(veniceE2ee, "venice-key", fetchPayload),
			]);

			expect(fetchMock.calls).toHaveLength(1);
			expect(plain.map((model) => model.id)).toEqual(["qwen3-235b", "venice-uncensored"]);
			expect(e2ee.map((model) => model.id)).toEqual(["qwen3-235b", "venice-uncensored"]);
		} finally {
			fetchMock.restore();
		}
	});

	it("keeps requests separate when the key or URL differs", async () => {
		const fetchMock = installFetchMock([{
			match: (url) => url.endsWith("/models"),
			response: () => jsonResponse({ data: [{ id: "model" }] }),
		}]);
		try {
			const fetchPayload = createSharedProviderModelsFetcher();
			await fetchProviderModels(venice, "key-a", fetchPayload);
			await fetchProviderModels(veniceE2ee, "key-b", fetchPayload);
			await fetchProviderModels({ ...venice, providerId: "venice-eu", baseUrl: "https://eu.venice.ai/api/v1" }, "key-a", fetchPayload);

			expect(fetchMock.calls.map((call) => call.url)).toEqual([
				"https://api.venice.ai/api/v1/models",
				"https://api.venice.ai/api/v1/models",
				"https://eu.venice.ai/api/v1/models",
			]);
		} finally {
			fetchMock.restore();
		}
	});

	it("names each provider in a shared upstream error", async () => {
		const fetchMock = installFetchMock([{
			match: (url) => url === "https://api.venice.ai/api/v1/models",
			response: () => jsonResponse({ status_code: 1004, status_msg: "invalid api key" }),
		}]);
		try {
			const fetchPayload = createSharedProviderModelsFetcher();
			const results = await Promise.allSettled([
				fetchProviderModels(venice, "venice-key", fetchPayload),
				fetchProviderModels(veniceE2ee, "venice-key", fetchPayload),
			]);

			expect(fetchMock.calls).toHaveLength(1);
			expect(results.map((result) => result.status === "rejected" ? String(result.reason?.message).split(" response error")[0] : "ok"))
				.toEqual(["Venice (venice)", "Venice E2EE (venice-e2ee)"]);
		} finally {
			fetchMock.restore();
		}
	});
});

describe("fetchProviderModels", () => {
	it("keeps Inworld discovery on public documentation without forwarding chat credentials", async () => {
		const providers = MODEL_DISCOVERY_PROVIDERS.filter((entry) => entry.providerId === "inworld");
		expect(providers).toHaveLength(1);
		expect(providers[0].authStyle).toBe("none");
		const mock = installFetchMock([
			{ match: (url) => url === "https://docs.inworld.ai/tts/tts-models.md", response: new Response("\x60inworld-tts-2\x60") },
			{ match: (url) => url === "https://docs.inworld.ai/stt/overview.md", response: new Response("\x60inworld/inworld-stt-1\x60") },
		]);
		try {
			const models = await fetchProviderModels(providers[0], "Basic encoded");
			expect(models.map((model) => model.id)).toContain("inworld-tts-2");
			expect(mock.calls).toHaveLength(2);
			for (const call of mock.calls) expect(call.headers.Authorization).toBeUndefined();
		} finally {
			mock.restore();
		}
	});

	it("fetches MiniMax's OpenAI-compatible model list with bearer auth", async () => {
		const fetchMock = installFetchMock([{
			match: (url) => url === "https://api.minimax.io/v1/models",
			response: jsonResponse({
				object: "list",
				data: [
					{ id: "MiniMax-M3", object: "model", owned_by: "minimax" },
					{ id: "MiniMax-H3-Max", object: "model", owned_by: "minimax" },
				],
			}),
		}]);
		try {
			const models = await fetchProviderModels(MINIMAX_DISCOVERY_PROVIDER, "test-minimax-key");
			expect(models.map((model) => model.id)).toEqual(["MiniMax-H3-Max", "MiniMax-M3"]);
			expect(fetchMock.calls[0]?.headers.Authorization).toBe("Bearer test-minimax-key");
		} finally {
			fetchMock.restore();
		}
	});

	it("fetches TypeSafe's native model list with bearer auth", async () => {
		const fetchMock = installFetchMock([{
			match: (url) => url === "https://api.typesafe.ai/v1/models",
			response: jsonResponse({
				models: [
					{ name: "jev-latest", version: "jev-1.13.0" },
					{ name: "jev-1.13.0", version: "jev-1.13.0" },
				],
			}),
		}]);
		try {
			const models = await fetchProviderModels(TYPESAFE_DISCOVERY_PROVIDER, "test-typesafe-key");
			expect(models.map((model) => model.id)).toEqual(["jev-1.13.0", "jev-latest"]);
			expect(fetchMock.calls[0]?.headers.Authorization).toBe("Bearer test-typesafe-key");
		} finally {
			fetchMock.restore();
		}
	});

	it("uses Reka's bearer token for model discovery", async () => {
		const fetchMock = installFetchMock([{
			match: (url) => url === "https://api.reka.ai/v1/models",
			response: jsonResponse({ data: [{ id: "reka-flash" }, { id: "reka-edge-2603" }] }),
		}]);
		try {
			const models = await fetchProviderModels({
				providerId: "reka",
				providerName: "Reka",
				modelsEndpoint: "https://api.reka.ai/v1/models",
				authStyle: "bearer",
			}, "test-reka-key");
			expect(models.map((model) => model.id)).toEqual(["reka-edge-2603", "reka-flash"]);
			expect(fetchMock.calls[0]?.headers["X-Api-Key"]).toBeUndefined();
			expect(fetchMock.calls[0]?.headers.Authorization).toBe("Bearer test-reka-key");
		} finally {
			fetchMock.restore();
		}
	});

	it("uses DigitalOcean model_id instead of the internal catalog UUID", async () => {
		const fetchMock = installFetchMock([{
			match: (url) => url.includes("/v2/gen-ai/models/catalog"),
			response: jsonResponse({
				data: [{ id: "00000000-0000-0000-0000-000000000029", model_id: "deepseek-v3.2" }],
			}),
		}]);

		try {
			const models = await fetchProviderModels({
				providerId: "digitalocean",
				providerName: "DigitalOcean",
				modelsEndpoint: "https://api.digitalocean.com/v2/gen-ai/models/catalog?limit=200",
				authStyle: "none",
			});
			expect(models.map((model) => model.id)).toEqual(["deepseek-v3.2"]);
		} finally {
			fetchMock.restore();
		}
	});

	it("uses the resolved poolside models endpoint and extracts standard openai model ids", async () => {
		setupRuntimeFromEnv({
			POOLSIDE_API_KEY: "test-poolside-key",
			POOLSIDE_BASE_URL: "https://poolside.example/v1",
		} as any);

		const fetchMock = installFetchMock([
			{
				match: (url) => url === "https://poolside.example/v1/models",
				response: jsonResponse({
					data: [
						{ id: "poolside/laguna-m.1", created: 123 },
						{ id: "poolside/laguna-xs.2", created: 456 },
					],
				}),
			},
		]);

		try {
			const models = await fetchProviderModels(POOLSIDE_DISCOVERY_PROVIDER, "test-poolside-key");

			expect(models.map((model) => model.id)).toEqual([
				"poolside/laguna-m.1",
				"poolside/laguna-xs.2",
			]);
			expect(fetchMock.calls).toHaveLength(1);
			expect(fetchMock.calls[0]?.headers.Authorization).toBe("Bearer test-poolside-key");
		} finally {
			fetchMock.restore();
		}
	});

	it("throws when the provider returns an error envelope in a successful HTTP response", async () => {
		setupRuntimeFromEnv({
			POOLSIDE_API_KEY: "test-poolside-key",
			POOLSIDE_BASE_URL: "https://poolside.example/v1",
		} as any);

		const fetchMock = installFetchMock([
			{
				match: (url) => url === "https://poolside.example/v1/models",
				response: jsonResponse({
					error: {
						message: "upstream provider reported a failure",
					},
				}),
			},
		]);

		try {
			await expect(fetchProviderModels(POOLSIDE_DISCOVERY_PROVIDER, "test-poolside-key")).rejects.toThrow(
				"upstream provider reported a failure",
			);
		} finally {
			fetchMock.restore();
		}
	});

	it("accepts a provider success envelope with a nested zero error code", async () => {
		setupRuntimeFromEnv({
			POOLSIDE_API_KEY: "test-poolside-key",
			POOLSIDE_BASE_URL: "https://poolside.example/v1",
		} as any);

		const fetchMock = installFetchMock([
			{
				match: (url) => url === "https://poolside.example/v1/models",
				response: jsonResponse({
					error: { code: 0, message: "success" },
					data: [{ id: "poolside/laguna-m.1" }],
				}),
			},
		]);

		try {
			const models = await fetchProviderModels(POOLSIDE_DISCOVERY_PROVIDER, "test-poolside-key");
			expect(models.map((model) => model.id)).toEqual(["poolside/laguna-m.1"]);
		} finally {
			fetchMock.restore();
		}
	});

	it("still rejects a provider error envelope with a non-zero nested code", async () => {
		setupRuntimeFromEnv({
			POOLSIDE_API_KEY: "test-poolside-key",
			POOLSIDE_BASE_URL: "https://poolside.example/v1",
		} as any);

		const fetchMock = installFetchMock([
			{
				match: (url) => url === "https://poolside.example/v1/models",
				response: jsonResponse({
					error: { code: 429, message: "rate limited" },
				}),
			},
		]);

		try {
			await expect(fetchProviderModels(POOLSIDE_DISCOVERY_PROVIDER, "test-poolside-key")).rejects.toThrow(
				"rate limited",
			);
		} finally {
			fetchMock.restore();
		}
	});

	it("merges google and anthropic publisher models for google-vertex discovery", async () => {
		setupRuntimeFromEnv({
			GOOGLE_VERTEX_ACCESS_TOKEN: "test-vertex-token",
		} as any);

		const fetchMock = installFetchMock([
			{
				match: (url) =>
					url ===
					"https://aiplatform.googleapis.com/v1beta1/publishers/google/models?listAllVersions=true&pageSize=300",
				response: jsonResponse({
					publisherModels: [
						{
							name: "publishers/google/models/gemini-3.5-flash",
							versionId: "default",
						},
					],
				}),
			},
			{
				match: (url) =>
					url ===
					"https://aiplatform.googleapis.com/v1beta1/publishers/anthropic/models?listAllVersions=true&pageSize=300",
				response: jsonResponse({
					publisherModels: [
						{
							name: "publishers/anthropic/models/claude-sonnet-4-6",
							versionId: "20260219",
						},
					],
				}),
			},
		]);

		try {
			const models = await fetchProviderModels(GOOGLE_VERTEX_DISCOVERY_PROVIDER, "test-vertex-token");

			expect(models.map((model) => model.id)).toEqual([
				"claude-sonnet-4-6@20260219",
				"gemini-3.5-flash",
			]);
			expect(fetchMock.calls).toHaveLength(2);
			expect(fetchMock.calls[0]?.headers.Authorization).toBe("Bearer test-vertex-token");
			expect(fetchMock.calls[1]?.headers.Authorization).toBe("Bearer test-vertex-token");
		} finally {
			fetchMock.restore();
		}
	});
});

describe("extractProviderApiModelSnapshot", () => {
	it("retains media pricing alongside normalized token rates", () => {
		const snapshot = extractProviderApiModelSnapshot(
			"deepinfra",
			{
				metadata: {
					pricing: {
						input_tokens: 0.2,
						output_tokens: 1,
						per_image_unit: 0.04,
					},
				},
			},
			{ metadata: { pricing: { input_tokens: 0.2, output_tokens: 1, per_image_unit: 0.04 } } },
		);

		expect(snapshot.pricingDetails).toEqual({
			normalized: {
				currency: "USD",
				unit: "per_1m_tokens",
				meters: { input_text_tokens: 0.2, output_text_tokens: 1 },
			},
			sourcePricing: { metadata: { pricing: { input_tokens: 0.2, output_tokens: 1, per_image_unit: 0.04 } } },
		});
	});
});

describe("extractDiscoveredModels", () => {
	it("strips latency metrics from nested provider pricing snapshots", () => {
		const [model] = extractDiscoveredModels("unknown-provider", {
			data: [{ id: "model-a", pricing: { providers: [
				{ first_token_latency_ms: 273.6, pricing: { input: 1.25, output: 2.5 } },
				{ first_token_latency_ms: 981.2, pricing: { input: 1.25, output: 2.5 } },
			] } }],
		});

		expect(JSON.stringify(model?.pricingDetails)).not.toContain("latency");
		expect(model?.pricingDetails).toEqual({ pricing: { providers: [
			{ pricing: { input: 1.25, output: 2.5 } },
			{ pricing: { input: 1.25, output: 2.5 } },
		] } });
	});

	it("reads Liquid AI's decision models by name", () => {
		const models = extractListedModels("liquid-ai", { models: [
			{ name: "d1.2-ultra", description: "", release_date: "2026-11-11", input_modalities: ["text", "image", "audio"] },
			{ name: "d1-ultra", description: "", release_date: "2026-10-14", input_modalities: ["text", "image"] },
		] });

		expect(models.map((model) => model.id)).toEqual(["d1-ultra", "d1.2-ultra"]);
	});

	it("extracts model pricing from top-level array responses", () => {
		const models = extractDiscoveredModels("together", [
			{
				id: "meta-llama/Llama-3.3-70B-Instruct-Turbo",
				pricing: { input: 0.88, output: 0.88 },
			},
		]);

		expect(models).toHaveLength(1);
		expect(models[0]).toMatchObject({
			id: "meta-llama/Llama-3.3-70B-Instruct-Turbo",
			pricingDetails: { pricing: { input: 0.88, output: 0.88 } },
		});
	});

	it("keeps only Prime Intellect's self-hosted models, not resold gateway ones", () => {
		const models = extractDiscoveredModels("prime-intellect", {
			object: "list",
			data: [
				{ id: "anthropic/claude-fable-5", serving: "gateway" },
				{ id: "thinkingmachines/inkling-2-mini", serving: "hosted" },
				{ id: "qwen/qwen3.8-27b" },
			],
		});

		expect(models.map((model) => model.id).sort()).toEqual(["qwen/qwen3.8-27b", "thinkingmachines/inkling-2-mini"]);
	});

	it("keeps AtlasCloud text models now that its /models omits categories", () => {
		const models = extractDiscoveredModels("atlascloud", {
			code: 200,
			msg: "success",
			data: [
				{ id: "deepseek-ai/DeepSeek-V3.2-Exp", input_modalities: ["text"], output_modalities: ["text"] },
				{ id: "black-forest-labs/flux-dev", input_modalities: ["text"], output_modalities: ["image"] },
			],
		});

		expect(models.map((model) => model.id)).toEqual(["deepseek-ai/DeepSeek-V3.2-Exp"]);
	});

	it("still honours AtlasCloud categories when they are sent", () => {
		const models = extractDiscoveredModels("atlascloud", {
			data: [
				{ id: "llm-model", categories: ["LLM"], output_modalities: ["text"] },
				{ id: "video-model", categories: ["Video"], output_modalities: ["text"] },
			],
		});

		expect(models.map((model) => model.id)).toEqual(["llm-model"]);
	});

	it("reads AtlasCloud modalities from an OpenRouter-style architecture block", () => {
		const models = extractDiscoveredModels("atlascloud", {
			data: [
				{ id: "text-model", architecture: { output_modalities: ["text"] } },
				{ id: "vision-model", architecture: { modality: "text+image->text" } },
				{ id: "image-model", architecture: { modality: "text->image" } },
			],
		});

		expect(models.map((model) => model.id)).toEqual(["text-model", "vision-model"]);
	});

	it("keeps AtlasCloud entries that carry no category or modality, as its keyed list is chat-only", () => {
		const models = extractDiscoveredModels("atlascloud", {
			data: [
				{ id: "deepseek-ai/deepseek-v4.1-flash", pricing: { prompt: "0.0000003", completion: "0.0000012" } },
				{ id: "qwen/qwen4-max", categories: [], context_length: 262144 },
			],
		});

		expect(models.map((model) => model.id)).toEqual(["deepseek-ai/deepseek-v4.1-flash", "qwen/qwen4-max"]);
	});
});

describe("confirmModelRemovals", () => {
	const HOUR = 3_600_000;
	const policy = { nowMs: Date.parse("2026-11-07T12:00:00.000Z"), confirmAfterMs: 6 * HOUR };
	const since = (hoursAgo: number) => policy.nowMs - hoursAgo * HOUR;

	it("starts the clock for a model that is newly missing", () => {
		expect(confirmModelRemovals(["new-miss"], new Map(), policy)).toEqual({
			confirmed: [],
			provisional: ["new-miss"],
			waiting: [],
		});
	});

	it("keeps waiting while the absence is shorter than the window, without restarting the clock", () => {
		expect(confirmModelRemovals(["flapping"], new Map([["flapping", since(5.9)]]), policy)).toEqual({
			confirmed: [],
			provisional: [],
			waiting: ["flapping"],
		});
	});

	it("confirms a removal once the model has been missing for the whole window", () => {
		expect(confirmModelRemovals(
			["gone", "exactly-at-window", "just-short"],
			new Map([["gone", since(7)], ["exactly-at-window", since(6)], ["just-short", since(6) + 1]]),
			policy,
		)).toEqual({
			confirmed: ["gone", "exactly-at-window"],
			provisional: [],
			waiting: ["just-short"],
		});
	});

	it("restarts a pending row whose timestamp cannot be used rather than waiting on it forever", () => {
		expect(confirmModelRemovals(
			["no-stamp", "bad-stamp"],
			new Map<string, number | null>([["no-stamp", null], ["bad-stamp", Number.NaN]]),
			policy,
		)).toEqual({ confirmed: [], provisional: ["no-stamp", "bad-stamp"], waiting: [] });
	});

	it("with a zero window confirms on the second missed sweep, as before", () => {
		expect(confirmModelRemovals(
			["first-miss", "second-miss"],
			new Map([["second-miss", since(0.25)]]),
			{ ...policy, confirmAfterMs: 0 },
		)).toEqual({ confirmed: ["second-miss"], provisional: ["first-miss"], waiting: [] });
	});
});

describe("removalConfirmAfterMs", () => {
	it("defaults to six hours when unset, blank or not a number", () => {
		const expected = DEFAULT_REMOVAL_CONFIRM_MINUTES * 60_000;
		expect(DEFAULT_REMOVAL_CONFIRM_MINUTES).toBe(360);
		for (const raw of [undefined, null, "", "  ", "soon", "-5", "NaN"]) {
			expect(removalConfirmAfterMs(raw)).toBe(expected);
		}
	});

	it("reads minutes, allows zero, and caps the wait inside the retention window", () => {
		expect(removalConfirmAfterMs("90")).toBe(90 * 60_000);
		expect(removalConfirmAfterMs("0")).toBe(0);
		expect(removalConfirmAfterMs("999999")).toBe(MAX_REMOVAL_CONFIRM_MINUTES * 60_000);
	});
});

describe("buildPrivateModelDiscoveryMessage", () => {
	it("collapses regional and endpoint variants into provider families", () => {
		const collapsed = collapseDiscordProviderChanges([
			{ providerId: "nebius-token-factory", providerName: "Nebius", previousCount: 1, currentCount: 2, added: ["model-a"], removed: [] },
			{ providerId: "nebius-token-factory-eu-north-1", providerName: "Nebius EU", previousCount: 1, currentCount: 2, added: ["model-a"], removed: [] },
			{ providerId: "nebius-token-factory-fast", providerName: "Nebius Fast", previousCount: 1, currentCount: 2, added: ["model-b"], removed: [] },
		]);

		expect(collapsed).toHaveLength(1);
		expect(collapsed[0]).toMatchObject({ providerName: "Nebius Token Factory", added: ["model-a", "model-b"] });
		expect(getDiscordProviderFamilyId("nebius-token-factory-us-central-1")).toBe("nebius-token-factory");
	});

	it.each([
		["mistral", "mistral-eu", "Mistral"],
		["minimax", "minimax-lightning", "MiniMax"],
	])("posts one line for %s and %s, which list identical models", (primary, twin, name) => {
		const collapsed = collapseDiscordProviderChanges([
			{ providerId: primary, providerName: primary, previousCount: 1, currentCount: 2, added: ["model-a"], removed: [] },
			{ providerId: twin, providerName: twin, previousCount: 1, currentCount: 2, added: ["model-a"], removed: [] },
		]);
		expect(collapsed).toEqual([expect.objectContaining({ providerId: primary, providerName: name, added: ["model-a"] })]);
	});

	it("preserves pricing update counts while deduplicating visible samples", () => {
		const message = buildPrivateModelDiscoveryMessage({
			modelChanges: [],
			pricing: {
				updatesDetected: 10,
				providerChanges: [
					{ providerId: "nebius-token-factory", updates: 6, samples: ["shared price"] },
					{ providerId: "nebius-token-factory-eu-north-1", updates: 4, samples: ["shared price"] },
				],
			},
			providerApiPricing: { updatesDetected: 0, providerChanges: [] },
			pricingTable: { updatesDetected: 0, providerChanges: [], errors: [] },
			configuredModelCoverage: { updatesDetected: 0, providerChanges: [] },
		} as any);

		expect(message).toContain("10 updated rules across 1 provider");
		expect(message.match(/shared price/g)).toHaveLength(1);
	});

	it("ignores performance and token-limit metadata changes", () => {
		expect(buildProviderApiModelSnapshotDiff(
			{ contextLength: 32_000, maxCompletionTokens: 4_096, pricingDetails: { input: 1 }, pricingFingerprint: "same" },
			{ contextLength: 128_000, maxCompletionTokens: 16_384, pricingDetails: { input: 1 }, pricingFingerprint: "same" },
		)).toEqual([]);
	});

	it("includes pricing-only changes", () => {
		setupRuntimeFromEnv({} as any);
		expect(buildPrivateModelDiscoveryMessage({
			modelChanges: [],
			pricing: { updatesDetected: 1, providerChanges: [{ providerId: "groq", updates: 1, samples: ["llama-3.3 | price changed"] }] },
			providerApiPricing: { updatesDetected: 1, providerChanges: [{ providerId: "deepinfra", updates: 1, samples: ["model | price changed"] }] },
			pricingTable: { updatesDetected: 0, providerChanges: [], errors: [] },
			configuredModelCoverage: { updatesDetected: 0, providerChanges: [] },
		} as any)).toContain("Pricing monitor detected 1 updated rule");
	});

	it("does not notify for pricing source failures without a pricing change", () => {
		setupRuntimeFromEnv({} as any);
		expect(buildPrivateModelDiscoveryMessage({
			modelChanges: [],
			pricing: { updatesDetected: 0, providerChanges: [] },
			providerApiPricing: { updatesDetected: 0, providerChanges: [] },
			pricingTable: {
				updatesDetected: 0,
				providerChanges: [],
				errors: ["Alibaba pricing source returned no prices"],
			},
			configuredModelCoverage: { updatesDetected: 0, providerChanges: [] },
		} as any)).toBe("");
	});

	it("reports pricing page changes with added and removed price lines", () => {
		setupRuntimeFromEnv({} as any);
		const message = buildPrivateModelDiscoveryMessage({
			modelChanges: [],
			pricing: { updatesDetected: 0, providerChanges: [] },
			providerApiPricing: { updatesDetected: 0, providerChanges: [] },
			pricingTable: {
				updatesDetected: 1,
				providerChanges: [{
					providerId: "cohere",
					providerName: "Cohere",
					sourceUrl: "https://cohere.com/pricing",
					fingerprint: "next",
					tableCount: 3,
					pricingSamples: [],
					contentLines: ["Command A input $2.00 / 1M tokens"],
					addedSamples: ["Command A input $2.00 / 1M tokens"],
					removedSamples: ["Command A input $2.50 / 1M tokens"],
				}],
				errors: [],
			},
			configuredModelCoverage: { updatesDetected: 0, providerChanges: [] },
		} as any);

		expect(message).toContain("Pricing page monitor detected 1 changed provider source.");
		expect(message).toContain("Cohere (https://cohere.com/pricing) — 1 added, 1 removed:");
		expect(message).toContain("+ Command A input $2.00 / 1M tokens");
		expect(message).toContain("- Command A input $2.50 / 1M tokens");
		expect(message).not.toContain("price-bearing section");
	});

	it("prefers an explicit catalog endpoint over the gateway base URL", () => {
		expect(resolveProviderModelsEndpoint({
			providerId: "catalog",
			providerName: "Catalog",
			modelsEndpoint: "https://catalog.example/models.json",
			baseUrl: "https://gateway.example/v1",
			authStyle: "none",
		})).toBe("https://catalog.example/models.json");
	});
});

describe("extractProviderApiModelSnapshot pricing comparisons", () => {
	it("ignores volatile raw metadata when canonical prices are unchanged", () => {
		const previous = extractProviderApiModelSnapshot(
			"chutes",
			{ price: { input: { usd: 0.2 }, output: { usd: 0.8 } } },
			{ price: { input: { usd: 0.2 }, output: { usd: 0.8 } }, refreshed_at: "first" },
		);
		const current = extractProviderApiModelSnapshot(
			"chutes",
			{ price: { input: { usd: 0.2 }, output: { usd: 0.8 } } },
			{ price: { input: { usd: 0.2 }, output: { usd: 0.8 } }, refreshed_at: "second" },
		);

		expect(current.pricingFingerprint).toBe(previous.pricingFingerprint);
		expect(current.pricingDetails).not.toEqual(previous.pricingDetails);
	});

	it("detects a changed canonical provider price", () => {
		const previous = extractProviderApiModelSnapshot(
			"chutes",
			{ price: { input: { usd: 0.2 }, output: { usd: 0.8 } } },
			null,
		);
		const current = extractProviderApiModelSnapshot(
			"chutes",
			{ price: { input: { usd: 0.25 }, output: { usd: 0.8 } } },
			null,
		);

		expect(current.pricingFingerprint).not.toBe(previous.pricingFingerprint);
		expect(buildProviderApiModelSnapshotDiff(previous, current)).toEqual([
			"input: $0.2 → $0.25 / 1M tokens",
		]);
	});

	it("detects Novita decimal pricing changes from the public models feed", () => {
		const previous = extractProviderApiModelSnapshot(
			"novita",
			{
				input_token_price_per_m: 1500,
				output_token_price_per_m: 5000,
				pricing: {
					prompt: { price_per_m_decimal: "0.15" },
					completion: { price_per_m_decimal: "0.5" },
					input_cache_read: { price_per_m: 300, price_per_m_decimal: "0.03" },
				},
			},
			null,
		);
		const current = extractProviderApiModelSnapshot(
			"novita",
			{
				input_token_price_per_m: 2000,
				output_token_price_per_m: 5000,
				pricing: {
					prompt: { price_per_m_decimal: "0.2" },
					completion: { price_per_m_decimal: "0.5" },
					input_cache_read: { price_per_m: 400, price_per_m_decimal: "0.04" },
				},
			},
			null,
		);

		expect(buildProviderApiModelSnapshotDiff(previous, current)).toEqual([
			"cached input: $0.03 → $0.04 / 1M tokens",
			"input: $0.15 → $0.2 / 1M tokens",
		]);
	});

	it("formats multiple canonical meter changes without raw provider payloads", () => {
		const previous = extractProviderApiModelSnapshot(
			"openrouter",
			{ pricing: { prompt: 0.0000005306, completion: 0.0000016676, input_cache_read: 0.00000009854 } },
			null,
		);
		const current = extractProviderApiModelSnapshot(
			"openrouter",
			{ pricing: { prompt: 0.0000005166, completion: 0.0000016236, input_cache_read: 0.00000009594 } },
			null,
		);

		expect(buildProviderApiModelSnapshotDiff(previous, current)).toEqual([
			"cached input: $0.09854 → $0.09594 / 1M tokens",
			"input: $0.5306 → $0.5166 / 1M tokens",
			"output: $1.6676 → $1.6236 / 1M tokens",
		]);
	});

	it("ignores unrelated benchmark changes in provider pricing payloads", () => {
		const previous = extractProviderApiModelSnapshot(
			"openrouter",
			{
				pricing: { prompt: 0.0000002, completion: 0.0000008 },
				benchmarks: { design_arena: [{ win_rate: 40 }] },
			},
			{
				pricing: { prompt: 0.0000002, completion: 0.0000008 },
				benchmarks: { design_arena: [{ win_rate: 40 }] },
			},
		);
		const current = extractProviderApiModelSnapshot(
			"openrouter",
			{
				pricing: { prompt: 0.0000002, completion: 0.0000008 },
				benchmarks: { design_arena: [{ win_rate: 41 }] },
			},
			{
				pricing: { prompt: 0.0000002, completion: 0.0000008 },
				benchmarks: { design_arena: [{ win_rate: 41 }] },
			},
		);

		expect(current.pricingFingerprint).toBe(previous.pricingFingerprint);
		expect(buildProviderApiModelSnapshotDiff(previous, current)).toEqual([]);
	});

	it("detects supplemental non-token price changes", () => {
		const previous = extractProviderApiModelSnapshot(
			"deepinfra",
			{ metadata: { pricing: { input_tokens: 0.2, output_tokens: 0.8, per_image_unit: 0.04 } } },
			{ metadata: { pricing: { input_tokens: 0.2, output_tokens: 0.8, per_image_unit: 0.04 } } },
		);
		const current = extractProviderApiModelSnapshot(
			"deepinfra",
			{ metadata: { pricing: { input_tokens: 0.2, output_tokens: 0.8, per_image_unit: 0.05 } } },
			{ metadata: { pricing: { input_tokens: 0.2, output_tokens: 0.8, per_image_unit: 0.05 } } },
		);

		expect(current.pricingFingerprint).not.toBe(previous.pricingFingerprint);
		expect(buildProviderApiModelSnapshotDiff(previous, current)).toEqual([
			"per image unit: $0.04 → $0.05",
		]);
	});

	it("ignores Hugging Face provider offer ordering and duplicate entries", () => {
		const previous = extractProviderApiModelSnapshot(
			"huggingface",
			{
				providers: [
					{ provider: "together", pricing: { input: 1.74, output: 3.48 } },
					{ provider: "novita", pricing: { input: 1.6, output: 3.2 } },
				],
			},
			null,
		);
		const current = extractProviderApiModelSnapshot(
			"huggingface",
			{
				providers: [
					{ provider: "novita", pricing: { input: 1.6, output: 3.2 } },
					{ provider: "together", pricing: { input: 1.74, output: 3.48 } },
					{ provider: "together", pricing: { input: 1.74, output: 3.48 } },
				],
			},
			null,
		);

		expect(current.pricingFingerprint).toBe(previous.pricingFingerprint);
		expect(buildProviderApiModelSnapshotDiff(previous, current)).toEqual([]);
	});

	it("silently migrates legacy anonymous Hugging Face pricing snapshots", () => {
		const current = extractProviderApiModelSnapshot(
			"huggingface",
			{
				providers: [
					{ provider: "novita", pricing: { input: 1.6, output: 3.2 } },
					{ provider: "together", pricing: { input: 1.74, output: 3.48 } },
				],
			},
			null,
		);
		const legacy = {
			contextLength: null,
			maxCompletionTokens: null,
			pricingDetails: {
				providers: [
					{ pricing: { input: 1.6, output: 3.2 } },
					{ pricing: { input: 1.74, output: 3.48 } },
				],
			},
			pricingFingerprint: "legacy-fingerprint",
		};

		expect(buildProviderApiModelSnapshotDiff(legacy, current)).toEqual([]);
	});

	it("labels Hugging Face backend additions, removals, and price changes", () => {
		const previous = extractProviderApiModelSnapshot(
			"huggingface",
			{
				providers: [
					{ provider: "deepinfra", pricing: { input: 1.3, output: 2.6 } },
					{ provider: "together", pricing: { input: 1.74, output: 3.48 } },
				],
			},
			null,
		);
		const current = extractProviderApiModelSnapshot(
			"huggingface",
			{
				providers: [
					{ provider: "novita", pricing: { input: 0.14, output: 0.4 } },
					{ provider: "together", pricing: { input: 1.74, output: 3.5 } },
				],
			},
			null,
		);

		expect(buildProviderApiModelSnapshotDiff(previous, current)).toEqual([
			"deepinfra: removed (input $1.3, output $2.6 / 1M tokens)",
			"novita: added (input $0.14, output $0.4 / 1M tokens)",
			"together output: $3.48 → $3.5 / 1M tokens",
		]);
	});
});

describe("computePrivateModelDiscoveryFingerprint", () => {
	it("is stable for an identical notification and changes with its payload", async () => {
		setupRuntimeFromEnv({} as any);
		const input = {
			modelChanges: [],
			pricing: { updatesDetected: 0, providerChanges: [] },
			providerApiPricing: { updatesDetected: 1, providerChanges: [{ providerId: "openrouter", updates: 1, samples: ["model | price changed"] }] },
			pricingTable: { updatesDetected: 0, providerChanges: [], errors: [] },
			configuredModelCoverage: { updatesDetected: 0, providerChanges: [] },
		} as any;

		const first = await computePrivateModelDiscoveryFingerprint(input);
		const repeated = await computePrivateModelDiscoveryFingerprint(input);
		const changed = await computePrivateModelDiscoveryFingerprint({
			...input,
			providerApiPricing: { updatesDetected: 2, providerChanges: [{ providerId: "openrouter", updates: 2, samples: ["two prices changed"] }] },
		});

		expect(first).toMatch(/^[0-9a-f]{64}$/);
		expect(repeated).toBe(first);
		expect(changed).not.toBe(first);
	});
});

describe("sendPrivateModelDiscoveryNotification", () => {
	it("sends a text-only operator alert even when models were added", async () => {
		const webhookUrl = "https://discord.example/private-discovery";
		setupRuntimeFromEnv({
			DISCORD_WEBHOOK_URL: webhookUrl,
			DISCORD_ROLE_ID: "public-role",
			DISCORD_PRIVATE_MODEL_DISCOVERY_ROLE_ID: "dev-role",
			DISCORD_USER_ID: "user-1",
		} as any);
		const fetchMock = installFetchMock([{
			match: (url) => url === webhookUrl,
			response: new Response(null, { status: 204 }),
		}]);

		try {
			const summary = await sendPrivateModelDiscoveryNotification({
				modelChanges: [{
					providerId: "novita",
					providerName: "Novita",
					previousCount: 0,
					currentCount: 1,
					added: ["novita/new-model"],
					removed: [],
				}],
				pricing: { updatesDetected: 0, providerChanges: [] },
				providerApiPricing: { updatesDetected: 0, providerChanges: [] },
				pricingTable: { updatesDetected: 0, providerChanges: [], errors: [] },
				configuredModelCoverage: { updatesDetected: 0, providerChanges: [] },
			} as any);

			expect(summary).toMatchObject({ delivered: true, skipped: false });
			expect(fetchMock.calls).toHaveLength(1);
			expect(fetchMock.calls[0]?.bodyJson).toMatchObject({
				username: "Phaseo Private Model Discovery",
				content: expect.stringContaining("novita/new-model"),
			});
			expect(fetchMock.calls[0]?.bodyJson.embeds).toBeUndefined();
			expect(fetchMock.calls[0]?.bodyJson.allowed_mentions.roles).toEqual(["dev-role"]);
			expect(fetchMock.calls[0]?.bodyJson.content).toContain("<@&dev-role>");
			expect(fetchMock.calls[0]?.bodyJson.content).not.toContain("<@&public-role>");
		} finally {
			fetchMock.restore();
		}
	});
});

describe("W&B provider catalog extraction", () => {
	it("extracts models from the provider-owned nested catalog", () => {
		expect(extractDiscoveredModels("weights-and-biases", {
			coreweave: {
				models: {
					"openai/gpt-oss-120b": {
						id: "openai/gpt-oss-120b",
						name: "OpenAI: gpt-oss-120b",
						cost: { input: 0.03, output: 0.17, cache_read: 0.03 },
					},
				},
			},
		})).toEqual([expect.objectContaining({ id: "openai/gpt-oss-120b" })]);
	});
});

describe("pricing samples", () => {
	it("formats the model from the v2 legacy pricing projection", () => {
		expect(formatPricingSample({
			rule_id: "rule-1",
			provider_id: "openai",
			api_model_id: "openai/gpt-5.4",
			capability_id: "text.generate",
			pricing_plan: "standard",
			meter: "input_text_tokens",
			price_per_unit: 2.5,
			currency: "USD",
			effective_from: null,
			effective_to: null,
			updated_at: "2026-07-26T00:00:00Z",
		})).toContain("openai/gpt-5.4");
	});
});

describe("assertSafeDiscoverySnapshot", () => {
	it("rejects empty and catastrophic provider snapshots", () => {
		expect(() => assertSafeDiscoverySnapshot("provider", ["a"], [])).toThrow("returned zero models");
		expect(() => assertSafeDiscoverySnapshot("provider", ["a", "b", "c", "d", "e", "f", "g", "h"], ["a"])).toThrow(
			"refusing a destructive snapshot",
		);
	});

	it("accepts normal provider churn", () => {
		expect(() => assertSafeDiscoverySnapshot("provider", ["a", "b", "c", "d", "e"], ["a", "b", "c", "f"])).not.toThrow();
	});

	it("accepts zero models only from an explicitly empty model list", () => {
		expect(extractListedModels("ai21", { data: [] })).toEqual([]);
		expect(extractListedModels("provider", [])).toEqual([]);
		expect(() => extractListedModels("provider", { object: "list" })).toThrow("has no recognisable model list");
		expect(() => extractListedModels("provider", "<html>maintenance</html>")).toThrow("has no recognisable model list");
		// A filter that drops every listed entry is a discovery bug, not an empty provider.
		expect(() => extractListedModels("atlascloud", { data: [{ id: "video-model", categories: ["Video"] }] }))
			.toThrow("atlascloud listed 1 entries but none were usable models");
	});

	it("accepts an empty list when there is no previous snapshot to lose", () => {
		// AI21's /models returns {"data":[]}; that is a provider state, not a failed check.
		expect(() => assertSafeDiscoverySnapshot("ai21", [], [])).not.toThrow();
	});
});

describe("resolveDiscoveryApiKey", () => {
	it("prefers the provider's configured binding", () => {
		setupRuntimeFromEnv({ MISTRAL_NON_ZDR_API_KEY: "primary", MISTRAL_AI_API_KEY: "alias" } as any);

		expect(resolveDiscoveryApiKey({ providerId: "mistral", apiKeyEnv: ["MISTRAL_NON_ZDR_API_KEY"] })).toBe("primary");
	});

	it("falls back to the gateway's binding aliases so routable providers stay watched", () => {
		setupRuntimeFromEnv({ MISTRAL_AI_API_KEY: "mistral-alias", META_MODEL_API_KEY: "meta-alias" } as any);

		expect(resolveDiscoveryApiKey({ providerId: "mistral", apiKeyEnv: ["MISTRAL_API_KEY"] })).toBe("mistral-alias");
		expect(resolveDiscoveryApiKey({ providerId: "mistral-eu", apiKeyEnv: ["MISTRAL_API_KEY"] })).toBe("mistral-alias");
		expect(resolveDiscoveryApiKey({ providerId: "meta", apiKeyEnv: ["MODEL_API_KEY"] })).toBe("meta-alias");
	});

	it("returns null when neither discovery nor the gateway has a key", () => {
		setupRuntimeFromEnv({ MISTRAL_API_KEY: "your-mistral-key" } as any);

		expect(resolveDiscoveryApiKey({ providerId: "mistral", apiKeyEnv: ["MISTRAL_API_KEY"] })).toBeNull();
		expect(resolveDiscoveryApiKey({ providerId: "not-a-provider", apiKeyEnv: ["NOT_A_PROVIDER_KEY"] })).toBeNull();
	});
});

describe("Discord delivery receipts", () => {
	it("retains delivery receipts from runs whose later state writes failed", async () => {
		setupRuntimeFromEnv({} as any);
		const fetchMock = installFetchMock([{
			match: (url) => url.includes("/rest/v1/model_discovery_runs"),
			response: jsonResponse([{ status: "failed", summary: { notificationFingerprint: "delivered" } }]),
		}]);
		try {
			expect(await loadLatestDiscordNotificationFingerprint("cron")).toBe("delivered");
			const query = new URL(fetchMock.calls[0].url).searchParams;
			expect(query.get("status")).toContain("failed");
			expect(query.get("status")).toContain("running");
			expect(query.get("source")).toBe("eq.cron");
		} finally {
			fetchMock.restore();
		}
	});

	it("records delivery independently of subsequent snapshot persistence", async () => {
		setupRuntimeFromEnv({} as any);
		const fetchMock = installFetchMock([{
			match: (url) => url.includes("/rest/v1/model_discovery_runs"),
			response: new Response(null, { status: 204 }),
		}]);
		try {
			await saveDiscordNotificationFingerprint("run-id", "delivered");
			expect(fetchMock.calls[0].method).toBe("PATCH");
			expect(fetchMock.calls[0].bodyJson).toEqual({ summary: { notificationFingerprint: "delivered" } });
			expect(new URL(fetchMock.calls[0].url).searchParams.get("id")).toBe("eq.run-id");
		} finally {
			fetchMock.restore();
		}
	});

});
