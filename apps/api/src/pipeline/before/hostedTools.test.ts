import { describe, expect, it, vi } from "vitest";
import { resolveHostedTools } from "./hostedTools";
import { prepareServerToolsForTextRequest } from "@pipeline/surfaces/server-tools";
import { decodeProtocol } from "@protocols/index";
import { isOpenAIHostedToolType } from "@core/nativeTools";
import { applyServerToolPlugins } from "@/plugins/server-tool-plugins";
import { normalizeGatewayPlugins } from "@/plugins/normalize";

vi.mock("@/runtime/env", () => ({
	getBindings: () => ({ EXA_API_KEY: "exa_test_key" }),
}));

function candidate(providerId: string, providerModelSlug: string | null = null): any {
	return { providerId, providerModelSlug };
}

describe("resolveHostedTools", () => {
	it.each(["video_read", "clock"])("restricts %s to GPT-6.3 Astra on OpenAI Responses", (type) => {
		const body = { model: "openai/gpt-6.3-astra", input: "hi", tools: [{ type }] };
		const result = resolveHostedTools({ endpoint: "responses", body, providers: [candidate("openai", "gpt-6.3-astra"), candidate("azure", "gpt-6.3-astra"), candidate("openai", "gpt-6.2-astra")] });
		expect(result.ok && result.providers.map((p) => p.providerModelSlug)).toEqual(["gpt-6.3-astra"]);
	});
	it("leaves requests alone when every candidate runs the hosted tools", () => {
		const body = { model: "openai/gpt-5", input: "hi", tools: [{ type: "code_interpreter", container: { type: "auto" } }] };
		const result = resolveHostedTools({
			endpoint: "responses",
			body,
			providers: [candidate("openai"), candidate("openai-eu"), candidate("azure", "gpt-5")],
		});
		expect(result).toEqual({
			ok: true,
			body,
			providers: [candidate("openai"), candidate("openai-eu"), candidate("azure", "gpt-5")],
			droppedProviderIds: [],
			webSearchMapped: false,
		});
	});

	it("treats Azure Chat routes and Azure Claude deployments as non-native", () => {
		const tools = [{ type: "web_search" }];
		const chat = resolveHostedTools({
			endpoint: "chat.completions",
			body: { model: "openai/gpt-5", messages: [], tools },
			providers: [candidate("openai"), candidate("azure", "gpt-5")],
		});
		expect(chat.ok && chat.providers.map((p) => p.providerId)).toEqual(["openai"]);

		const claude = resolveHostedTools({
			endpoint: "responses",
			body: { model: "anthropic/claude-sonnet-4-5", input: "hi", tools },
			providers: [candidate("azure", "claude-sonnet-4-5")],
		});
		expect(claude.ok && claude.webSearchMapped).toBe(true);
	});

	it.each([
		["OpenAI", "openai", { type: "web_search", max_results: 3, max_total_results: 9 }, { max_results: 3, max_total_results: 9 }],
		["xAI", "x-ai", { type: "web_search", max_uses: 2 }, { max_uses: 2 }],
		["OpenAI (caps under parameters)", "openai", { type: "web_search", max_results: 8, parameters: { max_results: 3, max_total_results: 9 } }, { max_results: 3, max_total_results: 9 }],
		["OpenAI (gateway tool)", "openai", { type: "phaseo:web_search", parameters: { engine: "native", max_results: 3 } }, { max_results: 3 }],
	])("moves a capped search on %s to Phaseo's search, which enforces the caps", (_label, providerId, tool, caps) => {
		const result = resolveHostedTools({
			endpoint: "responses",
			body: { model: "openai/gpt-5", input: "hi", tools: [tool] },
			providers: [candidate(providerId)],
		});
		if (!result.ok) throw new Error("expected ok");
		expect(result.webSearchMapped).toBe(true);
		expect(result.providers.map((p) => p.providerId)).toEqual([providerId]);
		expect(result.body.tools).toEqual([{ type: "phaseo:web_search", parameters: caps }]);
	});

	it("keeps an uncapped search native on OpenAI", () => {
		const result = resolveHostedTools({
			endpoint: "responses",
			body: { model: "openai/gpt-5", input: "hi", tools: [{ type: "web_search", search_context_size: "low" }] },
			providers: [candidate("openai")],
		});
		expect(result.ok && result.webSearchMapped).toBe(false);
	});

	it("lets xAI run web search, code interpreter and MCP, but not shell", () => {
		const ok = resolveHostedTools({
			endpoint: "responses",
			body: { model: "x-ai/grok-5", input: "hi", tools: [{ type: "web_search" }, { type: "mcp", server_label: "a" }] },
			providers: [candidate("x-ai")],
		});
		expect(ok.ok && ok.webSearchMapped).toBe(false);

		const shell = resolveHostedTools({
			endpoint: "responses",
			body: { model: "x-ai/grok-5", input: "hi", tools: [{ type: "shell" }] },
			providers: [candidate("x-ai")],
		});
		expect(shell).toEqual({ ok: false, unsupportedTools: [{ type: "shell", index: 0 }] });
	});

	it("does not run provider-native server tools for grok-5-beta", () => {
		const beta = candidate("spacex-ai", "grok-5-beta");
		const web = resolveHostedTools({
			endpoint: "responses",
			body: { model: "spacex-ai/grok-5", input: "hi", tools: [{ type: "web_search" }] },
			providers: [beta],
		});
		if (!web.ok) throw new Error("expected ok");
		expect(web.webSearchMapped).toBe(true);
		expect(web.body.tools).toEqual([{ type: "phaseo:web_search" }]);

		for (const tool of [{ type: "code_interpreter", container: { type: "auto" } }, { type: "mcp", server_label: "a" }]) {
			const result = resolveHostedTools({
				endpoint: "responses",
				body: { model: "spacex-ai/grok-5", input: "hi", tools: [tool] },
				providers: [beta],
			});
			expect(result.ok).toBe(false);
		}
	});

	it("keeps the web plugin's native engine on Phaseo search for grok-5-beta", () => {
		const added = applyServerToolPlugins({
			endpoint: "responses",
			body: { model: "spacex-ai/grok-5", input: "news?" },
			plugins: normalizeGatewayPlugins([{ id: "web", engine: "native" }]),
		});
		if (!added.ok) throw new Error("expected ok");
		const result = resolveHostedTools({
			endpoint: "responses",
			body: added.body,
			providers: [candidate("spacex-ai", "grok-5-beta")],
		});
		if (!result.ok) throw new Error("expected ok");
		expect(result.webSearchMapped).toBe(true);
		expect(result.body.tools).toEqual([{ type: "phaseo:web_search", parameters: {} }]);
	});

	it("treats the routed spacex-ai id as xAI", () => {
		const body = {
			model: "x-ai/grok-5",
			input: "hi",
			tools: [{ type: "web_search" }, { type: "code_interpreter", container: { type: "auto" } }],
		};
		const result = resolveHostedTools({ endpoint: "responses", body, providers: [candidate("spacex-ai")] });
		expect(result).toEqual({
			ok: true,
			body,
			providers: [candidate("spacex-ai")],
			droppedProviderIds: [],
			webSearchMapped: false,
		});
	});

	it("maps OpenAI's web search fields and keeps a single search tool", () => {
		const result = resolveHostedTools({
			endpoint: "responses",
			body: {
				model: "google/gemini-3-flash",
				input: "hi",
				tools: [
					{
						type: "web_search_2025_08_26",
						search_context_size: "high",
						filters: { allowed_domains: ["example.com"] },
						user_location: { type: "approximate", country: "GB" },
						engine: "native",
						max_results: 4,
					},
					{ type: "web_search_preview" },
					{ type: "function", name: "lookup", parameters: {} },
				],
				tool_choice: "web_search_preview",
			},
			providers: [candidate("google-ai-studio")],
		});
		expect(result.ok && result.body.tools).toEqual([
			{
				type: "phaseo:web_search",
				parameters: {
					search_context_size: "high",
					max_results: 4,
					allowed_domains: ["example.com"],
					user_location: { type: "approximate", country: "GB" },
				},
			},
			{ type: "function", name: "lookup", parameters: {} },
		]);
		expect(result.ok && result.body.tool_choice).toBe("phaseo:web_search");
	});

	it("never leaves a hosted tool definition for Claude or Gemini", () => {
		for (const [endpoint, protocol, body] of [
			["responses", "openai.responses", { model: "m", input: "news?", tools: [{ type: "web_search", search_context_size: "low" }] }],
			["chat.completions", "openai.chat.completions", { model: "m", messages: [{ role: "user", content: "news?" }], tools: [{ type: "web_search_preview" }] }],
		] as const) {
			for (const providerId of ["anthropic", "google-ai-studio"]) {
				const resolved = resolveHostedTools({ endpoint, body, providers: [candidate(providerId)] });
				if (!resolved.ok) throw new Error("expected ok");
				const prepared = prepareServerToolsForTextRequest(resolved.body, protocol);
				if (!prepared.ok) throw new Error(prepared.message);
				expect(prepared.config.webSearchEnabled).toBe(true);
				const ir = decodeProtocol(protocol, prepared.body);
				expect(ir.tools?.map((tool) => tool.name)).toEqual(["phaseo_web_search"]);
				expect(ir.tools?.some((tool) => isOpenAIHostedToolType(tool.type))).toBe(false);
			}
		}
	});
});

describe("resolveHostedTools with native-engine gateway search", () => {
	const plugins = normalizeGatewayPlugins([{ id: "web", engine: "native", max_results: 3 }]);

	it("routes the web plugin's native engine to providers with their own search", () => {
		const added = applyServerToolPlugins({
			endpoint: "responses",
			body: { model: "m", input: "news?" },
			plugins: normalizeGatewayPlugins([{ id: "web", engine: "native" }]),
		});
		if (!added.ok) throw new Error("expected ok");
		const result = resolveHostedTools({
			endpoint: "responses",
			body: added.body,
			providers: [candidate("openai"), candidate("google-ai-studio")],
		});
		expect(result).toEqual({
			ok: true,
			body: added.body,
			providers: [candidate("openai")],
			droppedProviderIds: ["google-ai-studio"],
			webSearchMapped: false,
		});
	});

	it("runs a native-engine search with max_results on our own search, which enforces it", () => {
		const added = applyServerToolPlugins({ endpoint: "responses", body: { model: "m", input: "news?" }, plugins });
		if (!added.ok) throw new Error("expected ok");
		const result = resolveHostedTools({
			endpoint: "responses",
			body: added.body,
			providers: [candidate("openai"), candidate("google-ai-studio")],
		});
		if (!result.ok) throw new Error("expected ok");
		expect(result.webSearchMapped).toBe(true);
		expect(result.providers.map((p) => p.providerId)).toEqual(["openai", "google-ai-studio"]);
		expect(result.body.tools).toEqual([{ type: "phaseo:web_search", parameters: { max_results: 3 } }]);
	});

	it("falls back to our own search when no provider has native search", () => {
		for (const [endpoint, protocol, body] of [
			["responses", "openai.responses", { model: "m", input: "news?" }],
			["chat.completions", "openai.chat.completions", { model: "m", messages: [{ role: "user", content: "news?" }] }],
		] as const) {
			const added = applyServerToolPlugins({ endpoint, body, plugins });
			if (!added.ok) throw new Error("expected ok");
			const resolved = resolveHostedTools({ endpoint, body: added.body, providers: [candidate("google-ai-studio")] });
			if (!resolved.ok) throw new Error("expected ok");
			expect(resolved.webSearchMapped).toBe(true);
			expect(resolved.body.tools).toEqual([{ type: "phaseo:web_search", parameters: { max_results: 3 } }]);

			const prepared = prepareServerToolsForTextRequest(resolved.body, protocol);
			if (!prepared.ok) throw new Error(prepared.message);
			expect(prepared.config.webSearchEnabled).toBe(true);
			const ir = decodeProtocol(protocol, prepared.body);
			expect(ir.tools?.map((tool) => tool.name)).toEqual(["phaseo_web_search"]);
			expect(ir.tools?.some((tool) => isOpenAIHostedToolType(tool.type))).toBe(false);
		}
	});

	it("does the same for a client's own phaseo:web_search with engine native", () => {
		const resolved = resolveHostedTools({
			endpoint: "responses",
			body: { model: "m", input: "hi", tools: [{ type: "phaseo:web_search", engine: "native", max_results: 2 }] },
			providers: [candidate("anthropic")],
		});
		expect(resolved.ok && resolved.body.tools).toEqual([{ type: "phaseo:web_search", max_results: 2 }]);
	});
});

describe("resolveHostedTools with allowed_tools choices", () => {
	it("points a Responses allowed_tools choice at the mapped search function", () => {
		const result = resolveHostedTools({
			endpoint: "responses",
			body: {
				model: "m",
				input: "news?",
				tools: [{ type: "web_search" }, { type: "function", name: "lookup", parameters: {} }],
				tool_choice: {
					type: "allowed_tools",
					mode: "required",
					tools: [{ type: "web_search" }, { type: "web_search_preview" }, { type: "function", name: "lookup" }],
				},
			},
			providers: [candidate("google-ai-studio")],
		});
		if (!result.ok) throw new Error("expected ok");
		expect(result.body.tool_choice).toEqual({
			type: "allowed_tools",
			mode: "required",
			tools: [{ type: "function", name: "phaseo_web_search" }, { type: "function", name: "lookup" }],
		});

		const prepared = prepareServerToolsForTextRequest(result.body, "openai.responses");
		if (!prepared.ok) throw new Error(prepared.message);
		const names = decodeProtocol("openai.responses", prepared.body).tools?.map((tool) => tool.name);
		for (const entry of prepared.body.tool_choice.tools) expect(names).toContain(entry.name);
	});

	it("points a Chat Completions allowed_tools choice at the mapped search function", () => {
		const result = resolveHostedTools({
			endpoint: "chat.completions",
			body: {
				model: "m",
				messages: [{ role: "user", content: "news?" }],
				tools: [{ type: "web_search_preview" }],
				tool_choice: {
					type: "allowed_tools",
					allowed_tools: { mode: "auto", tools: [{ type: "web_search_preview" }] },
				},
			},
			providers: [candidate("anthropic")],
		});
		expect(result.ok && result.body.tool_choice).toEqual({
			type: "allowed_tools",
			allowed_tools: { mode: "auto", tools: [{ type: "function", function: { name: "phaseo_web_search" } }] },
		});
	});

	it("leaves allowed_tools alone when the providers run hosted search", () => {
		const body = {
			model: "m",
			input: "news?",
			tools: [{ type: "web_search" }],
			tool_choice: { type: "allowed_tools", mode: "required", tools: [{ type: "web_search" }] },
		};
		const result = resolveHostedTools({ endpoint: "responses", body, providers: [candidate("openai")] });
		expect(result.ok && result.body).toBe(body);
	});
});
