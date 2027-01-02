import { describe, expect, it } from "vitest";
import { validateProviderDocsCompliance } from "./providerDocsValidation";

function candidate(providerId: string): any {
	return { providerId };
}

describe("validateProviderDocsCompliance", () => {
	describe.each(["openai/gpt-5", "anthropic/claude-sonnet-4", "anthropic/claude-opus-5.5", "anthropic/claude-sonnet-5.6", "anthropic/claude-opus-5.6"])("Messages controls on %s", model => {
		it.each([
			{ output_config: { task_budget: { type: "tokens", total: 20000 } } },
			{ thinking: { type: "adaptive", block_binding: { prefix_mismatch_behavior: "error" } } },
		])("rejects unsupported models and filters incompatible providers for %o", controls => {
			const result = validateProviderDocsCompliance({
				endpoint: "messages", model, requestId: "req_test", workspaceId: "team_test",
				body: { model, max_tokens: 100, messages: [{ role: "user", content: "Hello" }], ...controls },
				providers: [candidate("openai"), candidate("anthropic")], requestedParams: ["max_tokens"],
			});
			expect(result.ok).toBe(model.endsWith("5.6"));
			if (result.ok) expect(result.providers).toEqual([candidate("anthropic")]);
			else expect(result.response.status).toBe(400);
		});
	});

	it("does not reject out-of-range numeric params at preflight (normalized later)", () => {
		const result = validateProviderDocsCompliance({
			endpoint: "responses",
			body: {
				model: "anthropic/claude-sonnet-4",
				temperature: 1.8,
				input: "hello",
			},
			requestId: "req_test",
			workspaceId: "team_test",
			model: "anthropic/claude-sonnet-4",
			providers: [candidate("anthropic")],
			requestedParams: ["temperature"],
		});

		expect(result.ok).toBe(true);
		if (result.ok) {
			expect(result.providers.map((p) => p.providerId)).toEqual(["anthropic"]);
		}
	});

	it("keeps anthropic provider when service_tier is requested", () => {
		const result = validateProviderDocsCompliance({
			endpoint: "responses",
			body: {
				model: "anthropic/claude-sonnet-4",
				service_tier: "priority",
				input: "hello",
			},
			requestId: "req_test",
			workspaceId: "team_test",
			model: "anthropic/claude-sonnet-4",
			providers: [candidate("anthropic")],
			requestedParams: ["service_tier"],
		});

		expect(result.ok).toBe(true);
		if (result.ok) {
			expect(result.providers.map((p) => p.providerId)).toEqual(["anthropic"]);
		}
	});

	it("keeps xai alias when /responses includes instructions (advisory only)", () => {
		const result = validateProviderDocsCompliance({
			endpoint: "responses",
			body: {
				model: "x-ai/grok-4",
				instructions: "be concise",
				input: "hello",
			},
			requestId: "req_test",
			workspaceId: "team_test",
			model: "x-ai/grok-4",
			providers: [candidate("xai"), candidate("openai")],
			requestedParams: ["instructions"],
		});

		expect(result.ok).toBe(true);
		if (result.ok) {
			expect(result.providers.map((p) => p.providerId)).toEqual(["xai", "openai"]);
		}
	});

	it("does not return validation_error when xai is the only provider and instructions are present", async () => {
		const result = validateProviderDocsCompliance({
			endpoint: "responses",
			body: {
				model: "x-ai/grok-4",
				instructions: "be concise",
				input: "hello",
			},
			requestId: "req_test",
			workspaceId: "team_test",
			model: "x-ai/grok-4",
			providers: [candidate("xai")],
			requestedParams: ["instructions"],
		});

		expect(result.ok).toBe(true);
		if (result.ok) {
			expect(result.providers.map((p) => p.providerId)).toEqual(["xai"]);
		}
	});

	describe("allowed_tools naming a tool the request does not define", () => {
		const body = {
			model: "gpt-5",
			messages: [{ role: "user", content: "hi" }],
			tools: [{ type: "function", function: { name: "get_weather", parameters: {} } }],
			tool_choice: {
				type: "allowed_tools",
				allowed_tools: { mode: "required", tools: [{ type: "function", function: { name: "missing" } }] },
			},
		};
		const validate = (providers: string[], requestBody: any = body) => validateProviderDocsCompliance({
			endpoint: "chat.completions",
			body: requestBody,
			requestId: "req_test",
			workspaceId: "team_test",
			model: "openai/gpt-5",
			providers: providers.map(candidate),
			requestedParams: ["tool_choice"],
		});

		it("keeps only the providers sent allowed_tools itself", () => {
			const result = validate(["anthropic", "openai", "groq"]);
			expect(result.ok).toBe(true);
			if (result.ok) expect(result.providers.map((p) => p.providerId)).toEqual(["openai"]);
		});

		it("returns a 400 when no provider can enforce it", async () => {
			const result = validate(["anthropic"]);
			expect(result.ok).toBe(false);
			if (!result.ok) {
				expect(result.response.status).toBe(400);
				const payload = await result.response.json();
				expect(payload.code).toBe("validation_error");
				expect(payload.error.code).toBe("validation_error");
				expect(payload.description).toContain("\"missing\"");
			}
		});

		it("keeps every provider when each allowed tool is defined (Responses)", () => {
			const result = validateProviderDocsCompliance({
				endpoint: "responses",
				body: {
					model: "gpt-5",
					input: "hi",
					tools: [{ type: "function", name: "get_weather", parameters: {} }, { type: "function", name: "search", parameters: {} }],
					tool_choice: { type: "allowed_tools", mode: "auto", tools: [{ type: "function", name: "get_weather" }] },
				},
				requestId: "req_test",
				workspaceId: "team_test",
				model: "openai/gpt-5",
				providers: [candidate("anthropic"), candidate("openai")],
				requestedParams: ["tool_choice"],
			});
			expect(result.ok).toBe(true);
			if (result.ok) expect(result.providers.map((p) => p.providerId)).toEqual(["anthropic", "openai"]);
		});
	});

	describe("xAI Grok 5 beta contracts", () => {
		const grok5 = () => ({
			providerId: "x-ai",
			providerModelSlug: "grok-5-beta",
		});
		const run = (
			body: Record<string, unknown>,
			providers: any[] = [grok5()],
			endpoint: "chat.completions" | "responses" = "chat.completions",
		) => validateProviderDocsCompliance({
			endpoint,
			body: { model: "spacex-ai/grok-5", ...body },
			requestId: "req_test",
			workspaceId: "team_test",
			model: "spacex-ai/grok-5",
			providers,
			requestedParams: Object.keys(body),
		});
		const messages = [{ role: "user", content: "hi" }];

		it.each(["low", "medium", "high", "max"])("accepts reasoning effort %s", (effort) => {
			const result = run({ messages, reasoning_effort: effort });
			expect(result.ok).toBe(true);
		});

		it.each([
			["none", { messages, reasoning_effort: "none" }],
			["minimal", { messages, reasoning_effort: "minimal" }],
			["xhigh", { messages, reasoning_effort: "xhigh" }],
			["instant", { messages, reasoning_effort: "instant" }],
			["enabled false", { messages, reasoning: { enabled: false } }],
		])("rejects unsupported reasoning %s with a clear 400", async (_label, body) => {
			const result = run(body);
			expect(result.ok).toBe(false);
			if (result.ok) return;
			expect(result.response.status).toBe(400);
			const payload = await result.response.json() as any;
			expect(payload.code).toBe("validation_error");
			expect(JSON.stringify(payload)).toContain("Grok 5 beta");
		});

		it("rejects Responses reasoning effort none", async () => {
			const result = run({ input: "hi", reasoning: { effort: "none" } }, [grok5()], "responses");
			expect(result.ok).toBe(false);
			if (!result.ok) expect(result.response.status).toBe(400);
		});

		it("rejects n > 1 and accepts n = 1", async () => {
			const rejected = run({ messages, n: 2 });
			expect(rejected.ok).toBe(false);
			if (!rejected.ok) {
				expect(rejected.response.status).toBe(400);
				expect(JSON.stringify(await rejected.response.json())).toContain("n must be 1");
			}
			expect(run({ messages, n: 1 }).ok).toBe(true);
		});

		it("does not apply the Grok 5 beta limits to Grok 4.7", () => {
			const result = run(
				{ messages, reasoning_effort: "xhigh", n: 2 },
				[{ providerId: "x-ai", providerModelSlug: "grok-4.7" }],
			);
			expect(result.ok).toBe(true);
		});

		it.each([
			"web_search",
			"web_search_preview",
			"x_search",
			"code_interpreter",
			"code_execution",
			"mcp",
			"image_generation",
		])("rejects provider-native server tool %s for the initial beta release", async (type) => {
			for (const endpoint of ["chat.completions", "responses"] as const) {
				const body = endpoint === "responses"
					? { input: "hi", tools: [{ type }] }
					: { messages, tools: [{ type }] };
				const result = run(body, [grok5()], endpoint);
				expect(result.ok).toBe(false);
				if (result.ok) continue;
				expect(result.response.status).toBe(400);
				const payload = await result.response.json() as any;
				expect(JSON.stringify(payload)).toContain(type);
				expect(JSON.stringify(payload)).toContain("server-side tool");
			}
		});

		it("allows function tools and Phaseo gateway tools", () => {
			for (const tools of [
				[{ type: "function", function: { name: "lookup", parameters: {} } }],
				[{ type: "function", name: "lookup", parameters: {} }],
				[{ type: "phaseo:web_search" }],
				[{ type: "gateway:web_search" }],
			]) {
				expect(run({ messages, tools }).ok).toBe(true);
			}
		});

		it("rejects provider-native web_search_options", async () => {
			const result = run({ messages, web_search_options: { search_context_size: "low" } });
			expect(result.ok).toBe(false);
			if (!result.ok) {
				expect(result.response.status).toBe(400);
				expect(JSON.stringify(await result.response.json())).toContain("web_search_options");
			}
		});

		it.each(["none", "minimal", "xhigh"])(
			"rejects unsupported per-message Messages effort marker %s",
			async (effort) => {
				const result = run({
					max_tokens: 100,
					messages: [
						{ role: "user", content: "hi" },
						{ role: "system", content: [], output_config: { effort } },
					],
				}, [grok5()], "messages");
				expect(result.ok).toBe(false);
				if (result.ok) return;
				expect(result.response.status).toBe(400);
				expect(JSON.stringify(await result.response.json())).toContain("Grok 5 beta");
			},
		);

		it.each(["low", "max"])(
			"accepts supported per-message Messages effort marker %s",
			(effort) => {
				const result = run({
					max_tokens: 100,
					messages: [
						{ role: "user", content: "hi" },
						{ role: "system", content: [], output_config: { effort } },
					],
				}, [grok5()], "messages");
				expect(result.ok).toBe(true);
			},
		);
	});

	it("rejects a forced tool choice for Sonnet 5.5 and Fable and Mythos 5.1 and 5.2 with a clear 400", async () => {
		const tools = [{ name: "get_weather", input_schema: { type: "object", properties: {} } }];
		for (const [model, label] of [
			["anthropic/claude-sonnet-5.5", "Sonnet 5.5"],
			["anthropic/claude-fable-5.1", "Fable 5.1"],
			["anthropic/claude-mythos-5.1", "Mythos 5.1"],
			["anthropic/claude-fable-5.2", "Fable 5.2"],
			["anthropic/claude-mythos-5.2", "Mythos 5.2"],
		]) {
			for (const toolChoice of [{ type: "any" }, { type: "tool", name: "get_weather" }]) {
				const result = validateProviderDocsCompliance({
					endpoint: "messages",
					body: { model, max_tokens: 64, messages: [{ role: "user", content: "Weather?" }], tools, tool_choice: toolChoice },
					requestId: "req_test",
					workspaceId: "team_test",
					model,
					providers: [candidate("anthropic"), candidate("amazon-bedrock"), candidate("google-vertex")],
					requestedParams: ["tool_choice"],
				});
				expect(result.ok).toBe(false);
				if (!result.ok) {
					expect(result.response.status).toBe(400);
					const body = await result.response.json() as any;
					expect(JSON.stringify(body)).toContain(`${label}: forced tool choice is not supported`);
				}
			}
			const auto = validateProviderDocsCompliance({
				endpoint: "messages",
				body: { model, max_tokens: 64, messages: [{ role: "user", content: "Weather?" }], tools, tool_choice: { type: "auto" }, temperature: 0.2 },
				requestId: "req_test",
				workspaceId: "team_test",
				model,
				providers: [candidate("anthropic")],
				requestedParams: ["tool_choice", "temperature"],
			});
			expect(auto.ok).toBe(true);
		}
		// Sonnet 5 and Fable 5 still accept forced tool use.
		for (const model of ["anthropic/claude-sonnet-5", "anthropic/claude-fable-5"]) {
			expect(validateProviderDocsCompliance({
				endpoint: "messages",
				body: { model, max_tokens: 64, messages: [{ role: "user", content: "Weather?" }], tools, tool_choice: { type: "any" } },
				requestId: "req_test",
				workspaceId: "team_test",
				model,
				providers: [candidate("anthropic")],
				requestedParams: ["tool_choice"],
			}).ok).toBe(true);
		}
	});
});
