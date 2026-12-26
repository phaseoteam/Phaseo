import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";

vi.mock("agents/mcp/server", () => ({ createMcpHandler: vi.fn() }));

let worker: typeof import("../src/index").default;
let createServer: typeof import("../src/index").createServer;
let normaliseControlPlaneResult: typeof import("../src/index").normaliseControlPlaneResult;

const env = {
	PHASEO_API_BASE_URL: "https://api.phaseo.app",
	PHASEO_WEB_BASE_URL: "https://phaseo.app",
	PHASEO_MCP_RESOURCE_SERVER_SECRET: "s".repeat(64),
};

const connectedClients: Client[] = [];

beforeAll(async () => {
	({ default: worker, createServer, normaliseControlPlaneResult } = await import("../src/index"));
});

it("keeps spend separate from wallet movement even with an older credits API", () => {
	const credits = { thirty_day_usage: 100 };
	for (const spend of [undefined, null, 0, 25]) {
		expect(normaliseControlPlaneResult("credits_get", {
			credits: { ...credits, thirty_day_spend_nanos: spend },
		})).toMatchObject({ credits: { thirtyDayUsageNanos: 100, thirtyDaySpendNanos: spend ?? null } });
	}
});

afterEach(async () => {
	await Promise.all(connectedClients.splice(0).map((client) => client.close()));
	vi.unstubAllGlobals();
});

describe("Phaseo MCP server metadata", () => {
	it("advertises least-privilege OAuth scopes and exact output schemas", async () => {
		const server = createServer(env, {
			accessToken: "upstream-token",
			workspaceId: "workspace_1",
			scopes: [
				"models:read", "providers:read", "pricing:read", "credits:read",
				"activity:read", "analytics:read", "generations:read",
				"me:read", "keys:read", "workspaces:read", "presets:read",
				"settings:read", "guardrails:read", "management_keys:read", "oauth_clients:read",
			],
		});
		const client = new Client({ name: "phaseo-mcp-test", version: "1.0.0" });
		connectedClients.push(client);
		const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
		await server.connect(serverTransport);
		await client.connect(clientTransport);

		expect(client.getServerVersion()).toMatchObject({
			name: "Phaseo",
			title: "Phaseo",
			version: "0.4.2",
			websiteUrl: "https://phaseo.app",
			icons: [
				{
					src: "https://phaseo.app/png_logo_light.png",
					mimeType: "image/png",
					sizes: ["1024x1024"],
				},
			],
		});

		const result = await client.listTools();
		const tools = Object.fromEntries(result.tools.map((tool) => [tool.name, tool]));

		expect(Object.keys(tools)).toEqual([
			"open_model_explorer",
			"models_list",
			"model_get",
			"benchmark_rankings",
			"providers_list",
			"cost_estimate",
			"credits_get",
			"activity_list",
			"analytics_get",
			"generation_get",
			"logs_list",
			"log_get",
			"inference_quote",
			"inference_run",
		]);
		expect(tools.models_list?.outputSchema).toMatchObject({
			type: "object",
			properties: {
				models: {
					type: "array",
					items: {
						type: "object",
						properties: {
							releaseDate: { type: ["string", "null"] },
							inputPricePerMillion: { anyOf: [{ type: "number", minimum: 0 }, { type: "null" }] },
							outputPricePerMillion: { anyOf: [{ type: "number", minimum: 0 }, { type: "null" }] },
							inputPriceProviderId: { type: ["string", "null"] },
							outputPriceProviderId: { type: ["string", "null"] },
							hasFreeProvider: { type: "boolean" },
							providerSupport: {
								type: "array",
								items: {
									type: "object",
									properties: {
										pricing: {
											type: "object",
											properties: {
												inputPricePerToken: { type: ["string", "null"] },
												outputPricePerToken: { type: ["string", "null"] },
												inputPricePerMillion: { anyOf: [{ type: "number", minimum: 0 }, { type: "null" }] },
												outputPricePerMillion: { anyOf: [{ type: "number", minimum: 0 }, { type: "null" }] },
												currency: { type: ["string", "null"] },
												isFree: { type: "boolean" },
											},
											required: [
												"inputPricePerToken", "outputPricePerToken",
												"inputPricePerMillion", "outputPricePerMillion",
												"currency", "isFree",
											],
										},
									},
									required: [
										"providerId", "providerName", "providerModelId", "status",
										"routable", "supportedParameters", "pricing",
									],
								},
							},
						},
						required: expect.arrayContaining(["releaseDate"]),
					},
				},
			},
			required: ["models"],
		});
		expect(tools.model_get?.outputSchema).toMatchObject({
			type: "object",
			properties: {
				model: {
					type: "object",
					properties: {
						releaseDate: { type: ["string", "null"] },
						providerSupport: {
							type: "array",
							items: {
								type: "object",
								properties: { pricing: { type: "object" } },
								required: [
									"providerId", "providerName", "providerModelId", "status",
									"routable", "supportedParameters", "pricing",
								],
							},
						},
					},
					required: expect.arrayContaining(["releaseDate"]),
				},
			},
			required: ["model"],
		});
		expect(tools.models_list?._meta?.securitySchemes).toEqual([
			{ type: "oauth2", scopes: ["models:read", "pricing:read"] },
		]);
		expect(tools.models_list?._meta?.ui).toMatchObject({
			resourceUri: "ui://phaseo/model-explorer.html", visibility: ["model", "app"],
		});
		// Entry points make hosts open the tool fullscreen, so models_list declares none.
		expect(tools.models_list?._meta?.["openai/ui"]).toBeUndefined();
		// The launcher carries them instead: ChatGPT's sidebar and thread panel, and
		// Claude's Artifacts page. Claude also needs ui.resourceUri and model visibility.
		const launcher = tools.open_model_explorer;
		expect(launcher?._meta?.["openai/ui"]).toEqual({ entrypoints: [{ type: "global" }, { type: "thread" }] });
		expect(launcher?._meta?.ui).toMatchObject({
			resourceUri: "ui://phaseo/model-explorer.html", visibility: ["model", "app"],
		});
		expect(launcher?._meta?.securitySchemes).toEqual([
			{ type: "oauth2", scopes: ["models:read", "pricing:read"] },
		]);
		expect(launcher?.title?.length).toBeLessThanOrEqual(60);
		expect(launcher?.name).not.toMatch(/__|\.\.|\._|_\./);
		expect(launcher?.inputSchema.required ?? []).toEqual([]);
		const icon = tools.models_list?.icons?.[0];
		expect(icon?.mimeType).toBe("image/svg+xml");
		const svg = atob(icon!.src.split(",")[1]!);
		expect(svg).toContain('viewBox="0 0 20 20"');
		expect(svg).toContain('fill="currentColor"');
		const resources = await client.listResources();
		expect(resources.resources.map((resource) => resource.uri)).toContain("ui://phaseo/model-explorer.html");
		const view = await client.readResource({ uri: "ui://phaseo/model-explorer.html" });
		expect(view.contents[0]).toMatchObject({
			mimeType: "text/html;profile=mcp-app",
			_meta: {
				// ChatGPT defaults to fullscreen when both modes are available unless inline is preferred.
				"openai/ui": { availableDisplayModes: ["inline", "fullscreen"], preferredDisplayMode: "inline" },
				ui: { csp: { resourceDomains: ["https://phaseo.app"] } },
				"openai/widgetCSP": { resource_domains: ["https://phaseo.app"] },
			},
		});
		expect((view.contents[0] as { text: string }).text).toContain("<!doctype html>");
		// Results render inline; the explorer never asks for fullscreen by itself.
		expect((view.contents[0] as { text: string }).text).not.toContain("Montserrat");
		for (const name of ["cost_estimate", "credits_get"]) {
			expect(tools[name]?._meta?.ui).toMatchObject({ resourceUri: "ui://phaseo/model-explorer.html" });
			expect(tools[name]?._meta?.["openai/ui"]).toBeUndefined();
		}
		expect(tools.activity_list?._meta?.ui).toBeUndefined();
		expect(tools.generation_get?.outputSchema).toMatchObject({
			type: "object",
			properties: { generation: { type: "object" } },
			required: ["generation"],
		});
		expect(Object.values(tools).filter((tool) => tool.name !== "inference_run").every((tool) => tool.annotations?.readOnlyHint === true)).toBe(true);
		expect(Object.values(tools).every((tool) => tool.annotations?.destructiveHint === false)).toBe(true);
		expect(Object.values(tools).filter((tool) => tool.name !== "inference_run").every((tool) => tool.annotations?.openWorldHint === false)).toBe(true);
		expect(tools.inference_run?._meta?.ui).toEqual({ visibility: ["app"] });
		expect(tools.inference_run?.annotations?.readOnlyHint).toBe(false);
		expect(Object.keys(tools).some((name) => /(?:create|update|delete|remove)$/.test(name))).toBe(false);
	});

	it("normalizes every account-data result to the reviewed public schema", () => {
		const sensitive = {
			workspace_id: "workspace_private",
			user_id: "user_private",
			key_id: "key_private",
			prompt: "private prompt",
			output: "private output",
		};
		const results = [
			normaliseControlPlaneResult("credits_get", { credits: { balance_nanos: 4, ...sensitive } }),
			normaliseControlPlaneResult("activity_list", { activity: [{ request_id: "req_1", ...sensitive }] }),
			normaliseControlPlaneResult("analytics_get", { data: [{ date: "2026-07-26", requests: 1, ...sensitive }] }),
			normaliseControlPlaneResult("generation_get", { request_id: "req_1", ...sensitive }),
			normaliseControlPlaneResult("logs_list", { data: [{ request_id: "req_1", ...sensitive }] }),
			normaliseControlPlaneResult("log_get", { data: { request_id: "req_1", ...sensitive } }),
		];
		const serialized = JSON.stringify(results);
		for (const forbidden of ["workspace_private", "user_private", "key_private", "private prompt", "private output"]) {
			expect(serialized).not.toContain(forbidden);
		}
	});

	it("normalizes generation metadata without returning payloads or internal identifiers", async () => {
		const fetchMock = vi.fn().mockResolvedValue(Response.json({
			request_id: "req_123",
			created_at: "2026-07-26T12:00:00.000Z",
			provider: "openai",
			model_id: "openai/gpt-5.6-sol",
			endpoint: "responses",
			status_code: 200,
			success: true,
			usage: {
				input_tokens: 12,
				output_tokens: 4,
				total_tokens: 16,
				input_tokens_details: { cached_tokens: 3 },
				output_tokens_details: { reasoning_tokens: 2 },
			},
			cost_nanos: 250_000_000,
			workspace_id: "workspace_1",
			user_id: "user_private",
			key_id: "key_private",
			replay_request: { input: "private prompt" },
			io_log: { bucket: "private-bucket", payload: { response: "private output" } },
		}));
		vi.stubGlobal("fetch", fetchMock);
		const server = createServer(env, {
			accessToken: "upstream-token",
			workspaceId: "workspace_1",
			scopes: ["generations:read"],
		});
		const client = new Client({ name: "phaseo-mcp-test", version: "1.0.0" });
		connectedClients.push(client);
		const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
		await server.connect(serverTransport);
		await client.connect(clientTransport);

		const result = await client.callTool({ name: "generation_get", arguments: { requestId: "req_123" } });
		expect(result.structuredContent).toMatchObject({
			generation: {
				requestId: "req_123",
				provider: "openai",
				model: "openai/gpt-5.6-sol",
				inputTokens: 12,
				outputTokens: 4,
				cachedTokens: 3,
				reasoningTokens: 2,
				totalTokens: 16,
				costUsd: 0.25,
			},
		});
		const serialized = JSON.stringify(result.structuredContent);
		expect(serialized).not.toContain("workspace_1");
		expect(serialized).not.toContain("user_private");
		expect(serialized).not.toContain("key_private");
		expect(serialized).not.toContain("private prompt");
		expect(serialized).not.toContain("private output");
		const request = fetchMock.mock.calls[0]?.[0] as Request;
		expect(request.url).toBe("https://api.phaseo.app/v1/generations?id=req_123");
		expect(request.headers.get("authorization")).toBe("Bearer upstream-token");
	});

	it("returns the cheapest matching models in price order with factual Gateway availability", async () => {
		const model = (id: string, price: string, routable: boolean, releaseDate: string | null) => ({
			id,
			name: id,
			description: null,
			organization: { id: "lab", name: "Example Lab", color: null },
			lifecycle: {
				status: "active", released_at: releaseDate, deprecated_at: null,
				retires_at: null, replacement_id: null, message: null,
			},
			modalities: { input: ["text"], output: ["text"] },
			limits: { input_tokens: 128_000, output_tokens: 8_000 },
			capabilities: { endpoints: ["responses"], parameters: ["tools"], parameter_details: {} },
			availability: { status: "active", provider_count: 1, active_provider_count: 1, coming_soon_provider_count: 0, inactive_provider_count: 0 },
			pricing: { pricing_plan: "standard", meters: {
				input_tokens: { unit: "token", unit_size: 1_000_000, price_per_unit: price, currency: "USD", provider_id: "provider" },
				output_tokens: { unit: "token", unit_size: 1_000_000, price_per_unit: "10", currency: "USD", provider_id: "provider" },
			} },
			offers: [{
				provider: { id: "provider", name: "Provider" }, model: id, status: "active", routable,
				capabilities: { parameters: [], parameter_details: {} }, pricing: { pricing_plan: "standard", meters: {
					input_tokens: { unit: "token", unit_size: 1_000_000, price_per_unit: price, currency: "USD", provider_id: "provider" },
					output_tokens: { unit: "token", unit_size: 1_000_000, price_per_unit: "10", currency: "USD", provider_id: "provider" },
				} },
			}, ...(routable ? [{
				provider: { id: "free-provider", name: "Free Provider" }, model: id, status: "active", routable: true,
				capabilities: { parameters: [], parameter_details: {} }, pricing: { pricing_plan: "standard", meters: {
					input_tokens: { unit: "token", unit_size: 1_000_000, price_per_unit: "0", currency: "USD", provider_id: "free-provider" },
					output_tokens: { unit: "token", unit_size: 1_000_000, price_per_unit: "0", currency: "USD", provider_id: "free-provider" },
				} },
			}] : [])],
		});
		const models = [
			model("lab/cheap", "1", false, null),
			{ ...model("lab/expensive", "5", true, "2026-08-25T00:00:00Z"), organization: { id: "openai", name: "OpenAI", color: null } },
		];
		const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
			const request = input instanceof Request ? input : new Request(input);
			return Response.json({
				ok: true,
				models: request.url.includes("id=lab%2Fexpensive") ? [models[1]] : models,
			});
		});
		vi.stubGlobal("fetch", fetchMock);
		const server = createServer({ ...env, PHASEO_WEB_BASE_URL: "https://preview.phaseo.test" }, {
			accessToken: "upstream-token", workspaceId: "workspace_1", scopes: ["models:read", "pricing:read"],
		});
		const client = new Client({ name: "phaseo-mcp-test", version: "1.0.0" });
		connectedClients.push(client);
		const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
		await server.connect(serverTransport);
		await client.connect(clientTransport);

		const result = await client.callTool({ name: "models_list", arguments: { sortBy: "input_price", limit: 2 } });
		// Hosts that ignore structuredContent read the same data from the second text block.
		const text = result.content as Array<{ type: string; text: string }>;
		expect(text).toHaveLength(2);
		expect(text[0]).toMatchObject({ type: "text", text: "Found 2 matching Phaseo models." });
		expect(JSON.parse(text[1]!.text)).toEqual(result.structuredContent);
		expect(fetchMock).toHaveBeenCalledTimes(1);
		expect((fetchMock.mock.calls[0]?.[0] as Request).url).toBe(
			"https://api.phaseo.app/v1/models?limit=250",
		);
		expect(result.structuredContent).toMatchObject({ models: [
			{
				id: "lab/cheap",
				releaseDate: null,
				modelUrl: "https://preview.phaseo.test/models/lab/cheap",
				// No website logo for this organisation, so the card falls back to its initial.
				logo: null,
				gatewayAvailable: false,
				gatewayModelId: null,
				providerSupport: [{
					providerId: "provider",
					providerName: "Provider",
					providerModelId: "lab/cheap",
					status: "active",
					routable: false,
					supportedParameters: [],
				}],
			},
			{
				id: "lab/expensive",
				releaseDate: "2026-08-25T00:00:00Z",
				inputPricePerToken: "0.000005",
				outputPricePerToken: "0.00001",
				inputPricePerMillion: 5,
				outputPricePerMillion: 10,
				inputPriceProviderId: "provider",
				outputPriceProviderId: "provider",
				hasFreeProvider: true,
				modelUrl: "https://preview.phaseo.test/models/lab/expensive",
				logo: {
					light: "https://preview.phaseo.test/logos/openai_light.svg",
					dark: "https://preview.phaseo.test/logos/openai_dark.svg",
				},
				gatewayAvailable: true,
				gatewayModelId: "lab/expensive",
				availableProviders: ["provider", "free-provider"],
				providerSupport: [{
					providerId: "provider",
					providerName: "Provider",
					providerModelId: "lab/expensive",
					status: "active",
					routable: true,
					supportedParameters: [],
					pricing: {
						inputPricePerMillion: 5,
						outputPricePerMillion: 10,
						isFree: false,
					},
				}, {
					providerId: "free-provider",
					providerName: "Free Provider",
					providerModelId: "lab/expensive",
					status: "active",
					routable: true,
					supportedParameters: [],
					pricing: {
						inputPricePerMillion: 0,
						outputPricePerMillion: 0,
						isFree: true,
					},
				}],
			},
		] });
		const priceFiltered = await client.callTool({
			name: "models_list",
			arguments: { maximumInputPricePerMillion: 2, sortBy: "input_price", limit: 2 },
		});
		expect((priceFiltered.structuredContent as { models: Array<{ id: string }> }).models.map((item) => item.id))
			.toEqual(["lab/cheap"]);
		// The launcher opens on the explorer's own first page of the catalogue.
		const launched = await client.callTool({ name: "open_model_explorer", arguments: {} });
		expect((launched.structuredContent as { models: Array<{ id: string }> }).models.map((item) => item.id))
			.toEqual(["lab/cheap", "lab/expensive"]);
		const detail = await client.callTool({ name: "model_get", arguments: { modelId: "lab/expensive" } });
		expect(detail.structuredContent).toMatchObject({ model: {
			id: "lab/expensive",
			releaseDate: "2026-08-25T00:00:00Z",
		} });

		const estimate = await client.callTool({
			name: "cost_estimate",
			arguments: { modelId: "lab/expensive", inputTokens: 1_000_000, cachedInputTokens: 0, outputTokens: 1_000_000 },
		});
		expect(estimate.structuredContent).toMatchObject({ estimate: {
			modelId: "lab/expensive",
			modelName: "lab/expensive",
			providerId: "provider",
			providerName: "Provider",
			isFree: false,
			inputCostUSD: 5,
			outputCostUSD: 10,
			totalCostUSD: 15,
		} });

		// The cheapest model is the only entry on page two.
		const firstPage = Array.from({ length: 250 }, (_, index) => model(`lab/model-${index}`, "5", false, null));
		fetchMock.mockImplementation(async (input) => {
			const url = new URL(input instanceof Request ? input.url : input);
			return Response.json({ ok: true, total: 251, models: url.searchParams.get("offset") === "250" ? [models[0]] : firstPage });
		});
		for (const options of [{ sortBy: "input_price" }, { maximumInputPricePerMillion: 2 }]) {
			const page = await client.callTool({ name: "models_list", arguments: { ...options, limit: 1 } });
			expect(page.structuredContent).toMatchObject({ models: [{ id: "lab/cheap" }] });
		}
	});

	it("filters by output type, required parameters, release date and lifecycle without borrowing prices", async () => {
		const meters = (providerId: string, input: string) => ({
			input_tokens: { unit: "token", unit_size: 1_000_000, price_per_unit: input, currency: "USD", provider_id: providerId },
			output_tokens: { unit: "token", unit_size: 1_000_000, price_per_unit: "10", currency: "USD", provider_id: providerId },
		});
		const offer = (providerId: string, input: string, parameters: string[], parameterDetails: Record<string, Record<string, unknown>> = {}) => ({
			provider: { id: providerId, name: providerId }, model: providerId, status: "active", routable: true,
			capabilities: { parameters, parameter_details: parameterDetails },
			pricing: { pricing_plan: "standard", meters: meters(providerId, input) },
		});
		const model = (
			id: string,
			releasedAt: string | null,
			status: "active" | "deprecated" | "retired",
			offers: ReturnType<typeof offer>[],
			aggregateProvider: string,
		) => ({
			id, name: id, description: null,
			organization: { id: "lab", name: "Example Lab", color: null },
			lifecycle: { status, released_at: releasedAt, deprecated_at: null, retires_at: null, replacement_id: null, message: null },
			modalities: { input: ["text"], output: ["text"] },
			limits: { input_tokens: 128_000, output_tokens: 16_000 },
			capabilities: { endpoints: ["responses"], parameters: ["tools", "response_format"], parameter_details: {} },
			availability: { status: "active", provider_count: offers.length, active_provider_count: offers.length, coming_soon_provider_count: 0, inactive_provider_count: 0 },
			// The aggregate meter names the cheapest provider overall, which may not support the request.
			pricing: { pricing_plan: "standard", meters: meters(aggregateProvider, "0.5") },
			offers,
		});
		const models = [
			// The cheap provider lacks response_format; only the dearer provider supports both parameters.
			model("lab/both", "2026-09-01", "active", [
				offer("cheap", "0.5", ["tools"]),
				offer("full", "3", ["tools"], { response_format: { type: "json_schema" } }),
			], "cheap"),
			model("lab/tools-only", "2026-10-01", "active", [offer("cheap", "0.5", ["tools"])], "cheap"),
			model("lab/undated", null, "active", [offer("full", "1", ["tools", "response_format"])], "full"),
			model("lab/old", "2026-10-15", "deprecated", [offer("full", "1", ["tools", "response_format"])], "full"),
		];
		const fetchMock = vi.fn(async () => Response.json({ ok: true, models }));
		vi.stubGlobal("fetch", fetchMock);
		const server = createServer(env, { accessToken: "upstream-token", workspaceId: "workspace_1", scopes: ["models:read", "pricing:read"] });
		const client = new Client({ name: "phaseo-mcp-test", version: "1.0.0" });
		connectedClients.push(client);
		const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
		await server.connect(serverTransport);
		await client.connect(clientTransport);

		const ids = (result: Awaited<ReturnType<typeof client.callTool>>) =>
			(result.structuredContent as { models: Array<{ id: string }> }).models.map((item) => item.id);

		const both = await client.callTool({
			name: "models_list",
			arguments: { outputModality: "embeddings", requiredParameters: ["tools", "response_format"], sortBy: "input_price" },
		});
		const url = new URL((fetchMock.mock.calls[0] as unknown as [Request])[0].url);
		expect(url.searchParams.get("output_types")).toBe("embeddings,embedding");
		expect(url.searchParams.get("supported_parameters")).toBe("tools,response_format");
		expect(ids(both)).toEqual(["lab/old", "lab/undated", "lab/both"]);
		const bothModel = (both.structuredContent as { models: Array<Record<string, unknown>> }).models[2];
		// The price comes from the provider that supports both parameters, not the cheaper one that does not.
		expect(bothModel).toMatchObject({
			inputPricePerMillion: 3,
			inputPriceProviderId: "full",
			availableProviders: ["full"],
			lifecycleStatus: "active",
			maxOutputTokens: 16_000,
		});

		const recent = await client.callTool({
			name: "models_list",
			arguments: { releasedAfter: "2026-09-15", hideDeprecated: true, sortBy: "release_date" },
		});
		// The undated model is left out rather than assumed recent, and the deprecated one is hidden.
		expect(ids(recent)).toEqual(["lab/tools-only"]);

		const newestFirst = await client.callTool({ name: "models_list", arguments: { sortBy: "release_date" } });
		expect(ids(newestFirst)).toEqual(["lab/old", "lab/tools-only", "lab/both", "lab/undated"]);
	});

	it("finds required-parameter matches by alias and beyond the first page of results", async () => {
		const model = (id: string, parameters: string[], parameterDetails: Record<string, Record<string, unknown>>) => ({
			id, name: id, description: null,
			organization: { id: "lab", name: "Example Lab", color: null },
			lifecycle: { status: "active", released_at: "2026-09-01", deprecated_at: null, retires_at: null, replacement_id: null, message: null },
			modalities: { input: ["text"], output: ["video"] },
			limits: { input_tokens: null, output_tokens: null },
			capabilities: { endpoints: ["video.generations"], parameters, parameter_details: parameterDetails },
			availability: { status: "active", provider_count: 1, active_provider_count: 1, coming_soon_provider_count: 0, inactive_provider_count: 0 },
			pricing: { pricing_plan: "standard", meters: {} },
			offers: [{
				provider: { id: "provider", name: "Provider" }, model: id, status: "active", routable: true,
				capabilities: { parameters, parameter_details: parameterDetails },
				pricing: { pricing_plan: "standard", meters: {} },
			}],
		});
		// 250 models on the first page support only one of the two parameters.
		const firstPage = Array.from({ length: 250 }, (_, index) => model(`lab/partial-${index}`, ["prompt"], {}));
		// The only full match is on the second page, and supports duration through its alias duration_seconds.
		const secondPage = [model("lab/full", ["prompt"], { duration: { aliases: ["duration_seconds"] } })];
		const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
			const url = new URL((input instanceof Request ? input : new Request(input)).url);
			const models = url.searchParams.get("offset") === "250" ? secondPage : firstPage;
			return Response.json({ ok: true, models, total: 251 });
		});
		vi.stubGlobal("fetch", fetchMock);
		const server = createServer(env, { accessToken: "upstream-token", workspaceId: "workspace_1", scopes: ["models:read", "pricing:read"] });
		const client = new Client({ name: "phaseo-mcp-test", version: "1.0.0" });
		connectedClients.push(client);
		const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
		await server.connect(serverTransport);
		await client.connect(clientTransport);

		const result = await client.callTool({
			name: "models_list",
			arguments: { requiredParameters: ["prompt", "duration_seconds"] },
		});
		expect((result.structuredContent as { models: Array<{ id: string }> }).models.map((item) => item.id)).toEqual(["lab/full"]);
		expect(fetchMock).toHaveBeenCalledTimes(2);
		expect(new URL((fetchMock.mock.calls[1] as unknown as [Request])[0].url).searchParams.get("offset")).toBe("250");
	});

	it("keeps benchmark order neutral while reporting Gateway availability", async () => {
		const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
			const request = input instanceof Request ? input : new Request(input);
			if (request.url.includes("/api/_web/rankings/benchmarks")) return Response.json({ benchmarks: [{
				benchmark_id: "coding-v1", name: "Coding Index", category: "coding", benchmark_type: "numerical",
				lower_is_better: false, total_models: 2, entries: [
					{ model_id: "lab/first", model_name: "First", organisation_id: "lab", organisation_name: "Lab", score: 90, rank: 1, source_link: "https://example.com/source", updated_at: "2026-09-19T00:00:00Z" },
					{ model_id: "lab/second", model_name: "Second", organisation_id: "lab", organisation_name: "Lab", score: 80, rank: 2, source_link: null, updated_at: null },
				],
			}] });
			return Response.json({ ok: true, models: [{
				id: "lab/second", name: "Second", description: null,
				organization: { id: "lab", name: "Lab", color: null },
				modalities: { input: ["text"], output: ["text"] }, limits: { input_tokens: 1, output_tokens: 1 },
				capabilities: { endpoints: [], parameters: [], parameter_details: {} },
				availability: { status: "active", provider_count: 1, active_provider_count: 1, coming_soon_provider_count: 0, inactive_provider_count: 0 },
				pricing: { pricing_plan: "standard", meters: {} }, offers: [{
					provider: { id: "provider", name: "Provider" }, model: "lab/second", status: "active", routable: true,
					capabilities: { parameters: [], parameter_details: {} }, pricing: { pricing_plan: "standard", meters: {} },
				}],
			}] });
		});
		vi.stubGlobal("fetch", fetchMock);
		const server = createServer(env, {
			accessToken: "upstream-token", workspaceId: "workspace_1", scopes: ["models:read", "pricing:read"],
		});
		const client = new Client({ name: "phaseo-mcp-test", version: "1.0.0" });
		connectedClients.push(client);
		const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
		await server.connect(serverTransport);
		await client.connect(clientTransport);

		const result = await client.callTool({ name: "benchmark_rankings", arguments: { focus: "coding", limit: 2 } });
		expect(fetchMock).toHaveBeenCalledTimes(2);
		const catalogueRequest = fetchMock.mock.calls[1]?.[0] as Request;
		expect(catalogueRequest.url).toBe(
			"https://api.phaseo.app/v1/models?model_id=lab%2Ffirst%2Clab%2Fsecond&limit=2",
		);
		expect(result.structuredContent).toMatchObject({ benchmark: { entries: [
			{ rank: 1, modelId: "lab/first", gatewayAvailable: false },
			{ rank: 2, modelId: "lab/second", gatewayAvailable: true, gatewayModelId: "lab/second" },
		] } });
	});

	it("bounds benchmark availability lookup while scanning past the first 250 models", async () => {
		const entries = Array.from({ length: 501 }, (_, index) => ({
			model_id: `lab/model-${index}`,
			model_name: `Model ${index}`,
			organisation_id: "lab",
			organisation_name: "Lab",
			score: 1_000 - index,
			rank: index + 1,
			source_link: null,
			updated_at: null,
		}));
		const routableModel = {
			id: "lab/model-499", name: "Model 499", description: null,
			organization: { id: "lab", name: "Lab", color: null },
			modalities: { input: ["text"], output: ["text"] }, limits: { input_tokens: 1, output_tokens: 1 },
			capabilities: { endpoints: [], parameters: [], parameter_details: {} },
			availability: { status: "active", provider_count: 1, active_provider_count: 1, coming_soon_provider_count: 0, inactive_provider_count: 0 },
			pricing: { pricing_plan: "standard", meters: {} }, offers: [{
				provider: { id: "provider", name: "Provider" }, model: "lab/model-499", status: "active", routable: true,
				capabilities: { parameters: [], parameter_details: {} }, pricing: { pricing_plan: "standard", meters: {} },
			}],
		};
		const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
			const request = input instanceof Request ? input : new Request(input);
			if (request.url.includes("/api/_web/rankings/benchmarks")) return Response.json({ benchmarks: [{
				benchmark_id: "coding-v1", name: "Coding Index", category: "coding", benchmark_type: "numerical",
				lower_is_better: false, total_models: 501, entries,
			}] });
			const ids = new URL(request.url).searchParams.get("model_id")?.split(",") ?? [];
			return Response.json({ ok: true, models: ids.includes("lab/model-499") ? [routableModel] : [] });
		});
		vi.stubGlobal("fetch", fetchMock);
		const server = createServer(env, {
			accessToken: "upstream-token", workspaceId: "workspace_1", scopes: ["models:read", "pricing:read"],
		});
		const client = new Client({ name: "phaseo-mcp-test", version: "1.0.0" });
		connectedClients.push(client);
		const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
		await server.connect(serverTransport);
		await client.connect(clientTransport);

		const result = await client.callTool({
			name: "benchmark_rankings",
			arguments: { focus: "coding", gatewayAvailableOnly: true, limit: 1 },
		});

		expect(fetchMock).toHaveBeenCalledTimes(3);
		expect(result.structuredContent).toMatchObject({ benchmark: { entries: [
			{ rank: 500, modelId: "lab/model-499", gatewayAvailable: true },
		] } });
	});
});

describe("Phaseo MCP OAuth discovery", () => {
	it("serves exactly one configured OpenAI domain-verification token", async () => {
		const missing = await worker.fetch(
			new Request("https://mcp.phaseo.app/.well-known/openai-apps-challenge"),
			env,
			{} as ExecutionContext,
		);
		expect(missing.status).toBe(404);

		const configured = await worker.fetch(
			new Request("https://mcp.phaseo.app/.well-known/openai-apps-challenge"),
			{ ...env, OPENAI_APPS_CHALLENGE_TOKEN: "  openai-review-token-123  " },
			{} as ExecutionContext,
		);
		expect(configured.status).toBe(200);
		expect(configured.headers.get("content-type")).toContain("text/plain");
		expect(configured.headers.get("cache-control")).toBe("no-store");
		expect(await configured.text()).toBe("openai-review-token-123");

		const head = await worker.fetch(
			new Request("https://mcp.phaseo.app/.well-known/openai-apps-challenge", { method: "HEAD" }),
			{ ...env, OPENAI_APPS_CHALLENGE_TOKEN: "openai-review-token-123" },
			{} as ExecutionContext,
		);
		expect(head.status).toBe(200);
		expect(await head.text()).toBe("");

		const post = await worker.fetch(
			new Request("https://mcp.phaseo.app/.well-known/openai-apps-challenge", { method: "POST" }),
			{ ...env, OPENAI_APPS_CHALLENGE_TOKEN: "openai-review-token-123" },
			{} as ExecutionContext,
		);
		expect(post.status).toBe(405);
		expect(post.headers.get("allow")).toBe("GET, HEAD");
	});

	it("serves the configured Google Connected Apps verification file as JSON", async () => {
		const path = "https://mcp.phaseo.app/.well-known/google-connected-apps";
		const missing = await worker.fetch(new Request(path), env, {} as ExecutionContext);
		expect(missing.status).toBe(404);

		const file = '{"verification":"google-review-token-123"}';
		const configured = await worker.fetch(
			new Request(path),
			{ ...env, GOOGLE_CONNECTED_APPS_VERIFICATION: `  ${file}\n` },
			{} as ExecutionContext,
		);
		expect(configured.status).toBe(200);
		expect(configured.headers.get("content-type")).toContain("application/json");
		expect(configured.headers.get("cache-control")).toBe("no-store");
		expect(await configured.text()).toBe(file);

		const head = await worker.fetch(
			new Request(path, { method: "HEAD" }),
			{ ...env, GOOGLE_CONNECTED_APPS_VERIFICATION: file },
			{} as ExecutionContext,
		);
		expect(head.status).toBe(200);
		expect(await head.text()).toBe("");

		const invalid = await worker.fetch(
			new Request(path),
			{ ...env, GOOGLE_CONNECTED_APPS_VERIFICATION: "not json" },
			{} as ExecutionContext,
		);
		expect(invalid.status).toBe(503);

		const post = await worker.fetch(
			new Request(path, { method: "POST" }),
			{ ...env, GOOGLE_CONNECTED_APPS_VERIFICATION: file },
			{} as ExecutionContext,
		);
		expect(post.status).toBe(405);
	});

	it("enforces the body limit even when Content-Length is absent", async () => {
		const oversized = new Uint8Array(1024 * 1024 + 1);
		const body = new ReadableStream<Uint8Array>({
			start(controller) {
				controller.enqueue(oversized);
				controller.close();
			},
		});
		const response = await worker.fetch(
			new Request("https://mcp.phaseo.app/mcp", {
				method: "POST",
				body,
				duplex: "half",
			} as RequestInit & { duplex: "half" }),
			env,
			{} as ExecutionContext,
		);
		expect(response.status).toBe(413);
	});

	it("challenges unauthenticated clients without requesting gateway spend access", async () => {
		const response = await worker.fetch(
			new Request("https://mcp.phaseo.app/mcp", { method: "POST" }),
			env,
			{} as ExecutionContext,
		);

		expect(response.status).toBe(401);
		expect(response.headers.get("cache-control")).toBe("no-store");
		const challenge = response.headers.get("www-authenticate") ?? "";
		expect(challenge).toContain("models:read providers:read pricing:read credits:read activity:read analytics:read generations:read");
		expect(challenge).not.toContain("gateway:access");
		expect(challenge).not.toContain("keys:read");
		expect(challenge).not.toContain("oauth_clients:read");
	});

	it("publishes only the scopes required by the enabled MCP tools", async () => {
		const response = await worker.fetch(
			new Request("https://mcp.phaseo.app/.well-known/oauth-protected-resource/mcp", {
				headers: { Origin: "http://localhost:6284" },
			}),
			env,
			{} as ExecutionContext,
		);
		const metadata = await response.json<{ resource: string; scopes_supported: string[] }>();

		expect(metadata.resource).toBe("https://mcp.phaseo.app/mcp");
		expect(metadata.scopes_supported).toEqual([
			"models:read",
			"providers:read",
			"pricing:read",
			"credits:read",
			"activity:read",
			"analytics:read",
			"generations:read",
			"gateway:access",
		]);
		expect(response.headers.get("x-content-type-options")).toBe("nosniff");
		expect(response.headers.get("access-control-allow-origin")).toBe("*");
		expect(response.headers.get("access-control-expose-headers")).toContain("WWW-Authenticate");
	});

	it("supports browser OAuth metadata discovery and preflight requests", async () => {
		const preflight = await worker.fetch(
			new Request("https://mcp.phaseo.app/.well-known/oauth-protected-resource/mcp", {
				method: "OPTIONS",
				headers: {
					Origin: "http://localhost:6284",
					"Access-Control-Request-Method": "GET",
					"Access-Control-Request-Headers": "authorization",
				},
			}),
			env,
			{} as ExecutionContext,
		);

		expect(preflight.status).toBe(204);
		expect(preflight.headers.get("access-control-allow-origin")).toBe("*");
		expect(preflight.headers.get("access-control-allow-methods")).toContain("GET");
		expect(preflight.headers.get("access-control-allow-headers")).toContain("Authorization");

		const fallback = await worker.fetch(
			new Request("https://mcp.phaseo.app/.well-known/oauth-protected-resource", {
				headers: { Origin: "http://localhost:6284" },
			}),
			env,
			{} as ExecutionContext,
		);
		const metadata = await fallback.json<{ resource: string; authorization_servers: string[] }>();

		expect(fallback.status).toBe(200);
		expect(fallback.headers.get("access-control-allow-origin")).toBe("*");
		expect(metadata.resource).toBe("https://mcp.phaseo.app/mcp");
		expect(metadata.authorization_servers).toEqual(["https://api.phaseo.app/oauth"]);
	});

});
