import { afterEach, describe, expect, it, vi } from "vitest";
import { executor } from "../index";
import { decodeProtocol, encodeProtocol } from "@protocols/index";
import type { Protocol } from "@protocols/detect";
import type { ExecutorExecuteArgs } from "@executors/types";
import { installFetchMock } from "../../../../../tests/helpers/mock-fetch";
import { setupRuntimeFromEnv, teardownTestRuntime } from "../../../../../tests/helpers/runtime";
import { opusMessage, opusStream, requestForProtocol, protocols, toolRoundTrip, priceOpusUsage } from "../../../../../tests/helpers/opus-55";

vi.mock("@supabase/supabase-js", () => ({ createClient: () => ({}) }));
afterEach(() => teardownTestRuntime());

function args(protocol: Protocol, stream = false, extra: Record<string, unknown> = {}): ExecutorExecuteArgs {
	setupRuntimeFromEnv({ GOOGLE_VERTEX_PROJECT: "managed-project", GOOGLE_VERTEX_ACCESS_TOKEN: "mock-managed-token" } as any);
	return {
		ir: decodeProtocol(protocol, { ...requestForProtocol(protocol, stream), ...extra }),
		requestId: "req_opus_vertex", workspaceId: "workspace", providerId: "google-vertex",
		endpoint: protocol === "anthropic.messages" ? "messages" : protocol === "openai.responses" ? "responses" : "chat.completions",
		protocol, capability: "text.generate", providerModelSlug: "claude-opus-5-5",
		capabilityParams: [{ param_id: "max_tokens" }, { param_id: "tools" }, { param_id: "tool_choice" }],
		byokMeta: [], pricingCard: null, meta: { returnUsage: true },
	} as unknown as ExecutorExecuteArgs;
}

describe.each([false, true])("Opus 5.6 Vertex Fast mode streaming=%s", stream => {
	it.each(protocols)("sends fast speed and bills the fast plan for %s", async protocol => {
		const request = args(protocol, stream, { model: "anthropic/claude-opus-5.6", service_tier: "fast" });
		request.providerModelSlug = "claude-opus-5-6";
		const mock = installFetchMock([{
			match: url => url.includes("/locations/global/publishers/anthropic/models/claude-opus-5-6:streamRawPredict"),
			response: opusStream("", "end_turn", { speed: "fast", service_tier: "standard" }),
		}]);
		try {
			const result = await executor(request);
			expect(mock.calls[0].bodyJson).toMatchObject({ speed: "fast", stream: true });
			expect(mock.calls[0].bodyJson).not.toHaveProperty("service_tier");
			expect(result.kind).toBe(stream ? "stream" : "completed");
			if (result.kind === "stream") await new Response(result.stream).text();
			const bill = result.kind === "stream" ? await result.usageFinalizer?.() : result.bill;
			expect(bill?.usage).toMatchObject({ input_tokens: 10, output_tokens: 7, service_tier: "priority" });
		} finally { mock.restore(); }
	});
});

describe.each(["opus", "sonnet"])("managed Vertex Claude %s 5.6", family => {
	it("streams native binding reports and composes all requested control headers", async () => {
		const request = args("anthropic.messages", true, {
			model: "anthropic/claude-" + family + "-5.6",
			thinking: { type: "adaptive", display: "titles", block_binding: { prefix_mismatch_behavior: "drop_block" } },
			output_config: { task_budget: { type: "tokens", total: 50000 } },
			messages: [{ role: "user", content: "Hi" }, { role: "system", content: [
				{ type: "tool_removal", tool: { type: "tool_reference", name: "lookup" } },
			] }],
		});
		request.providerModelSlug = "claude-" + family + "-5-6";
		const input_transformations = [{ type: "thinking_dropped", reason: "prefix_binding_mismatch", path: "messages.1.content.0" }];
		const frames = [{ type: "message_start", message: { id: "msg_1", input_transformations, content: [] } },
			{ type: "message_delta", delta: { stop_reason: "end_turn" }, usage: { output_tokens: 2 } }, { type: "message_stop" }];
		const mock = installFetchMock([{ match: url => url.includes(":streamRawPredict"),
			response: new Response(frames.map(frame => "data: " + JSON.stringify(frame) + "\n\n").join(""), { headers: { "Content-Type": "text/event-stream" } }) }]);
		try {
			const result = await executor(request);
			if (result.kind !== "stream") throw new Error("expected stream");
			expect(await new Response(result.stream).text()).toContain(JSON.stringify(input_transformations));
			expect(mock.calls[0].headers["anthropic-beta"].split(",")).toEqual(expect.arrayContaining([
				"thinking-display-titles-2026-12-01", "thinking-binding-controls-2026-08-01",
				"task-budgets-2026-03-13", "mid-conversation-tool-changes-2026-07-01",
			]));
		} finally { mock.restore(); }
	});
	it.each(protocols)("preserves schema failure and usage on %s", async protocol => {
		const model = "anthropic/claude-" + family + "-5.6";
		const request = args(protocol, false, { model });
		request.providerModelSlug = "claude-" + family + "-5-6";
		request.ir.responseFormat = { type: "json_schema", schema: { type: "object" } };
		const mock = installFetchMock([{
			match: url => url.includes(":streamRawPredict"),
			response: opusStream("", "schema_enforcement_failed"),
		}]);
		try {
			const result = await executor(request);
			if (result.kind !== "completed") throw new Error("expected buffered response");
			expect(result.ir?.choices[0]).toMatchObject({ finishReason: "error", finishDetail: "schema_enforcement_failed", message: { content: [] } });
			expect(result.bill.finish_reason).toBe("error");
			expect(result.ir?.usage?.outputTokens).toBe(7);
		} finally { mock.restore(); }
	});
});

describe("managed Vertex Opus 5.5", () => {
	it.each(protocols)("accepts documented default sampling on %s without upstream overrides", async protocol => {
		const sampling = protocol === "openai.chat.completions" ? { temperature: 1 } : { top_p: protocol === "openai.responses" ? 0.99 : 1 };
		const mock = installFetchMock([{ match: url => url.includes(":streamRawPredict"), response: opusStream() }]);
		try {
			await executor(args(protocol, false, sampling));
			expect(mock.calls).toHaveLength(1);
			expect(mock.calls[0].bodyJson).not.toHaveProperty("temperature");
			expect(mock.calls[0].bodyJson).not.toHaveProperty("top_p");
		} finally { mock.restore(); }
	});
	it.each(protocols)("keeps summarized thinking separate from answer text on buffered %s", async protocol => {
		const mock = installFetchMock([{ match: url => url.includes(":streamRawPredict"), response: opusStream("Summary") }]);
		try {
			const result = await executor(args(protocol));
			if (result.kind !== "completed" || !result.ir) throw new Error("expected completion");
			const wire = encodeProtocol(protocol, result.ir, "req_opus_vertex");
			expect(JSON.stringify(wire)).toContain("Summary");
			if (protocol === "openai.chat.completions") {
				expect(wire.choices[0].message.content).toBe("Answer");
				expect(wire.choices[0].message.reasoning_content).toBe("Summary");
			}
		} finally { mock.restore(); }
	});
	it.each(protocols)("buffers native Messages into %s with usage and blocks", async protocol => {
		const mock = installFetchMock([{ match: url => url === "https://aiplatform.googleapis.com/v1/projects/managed-project/locations/global/publishers/anthropic/models/claude-opus-5-5:streamRawPredict", response: opusStream() }]);
		try {
			const result = await executor(args(protocol));
			expect(mock.calls).toHaveLength(1);
			expect(mock.calls[0].bodyJson).toMatchObject({ anthropic_version: "vertex-2023-10-16", stream: true });
			// No reasoning settings from the client: thinking is left to the model default.
			expect(mock.calls[0].bodyJson).not.toHaveProperty("thinking");
			expect(mock.calls[0].bodyJson).not.toHaveProperty("model");
			expect(result.keySource).toBe("gateway");
			if (result.kind !== "completed") throw new Error("expected completion");
			expect(result.ir?.choices[0].message.content).toEqual(expect.arrayContaining([{ type: "text", text: "Answer" }]));
			// The thinking block keeps its signature, tagged as Claude reasoning.
			expect(result.ir?.choices[0].message.content).toContainEqual(expect.objectContaining({
				type: "reasoning_text",
				text: "",
				thoughtSignature: opusMessage.content[0].signature,
				reasoningFormat: "anthropic-claude-v1",
			}));
			expect(result.ir?.choices[0].message.toolCalls?.[0]).toMatchObject({ id: "call_lookup", name: "lookup", arguments: '{"city":"London"}' });
			expect(result.bill.usage).toMatchObject({ input_tokens: 10, output_tokens: 7 });
			expect(priceOpusUsage(result.bill.usage, "google-vertex").cost_usd_str).toBe("0.000041000");
		} finally { mock.restore(); }
	});

	it.each(protocols)("streams %s and finalizes authoritative usage", async protocol => {
		const mock = installFetchMock([{ match: url => url.includes(":streamRawPredict"), response: opusStream() }]);
		try {
			const result = await executor(args(protocol, true));
			if (result.kind !== "stream") throw new Error("expected stream");
			const wire = await new Response(result.stream).text();
			expect(wire).toContain("Answer");
			expect(wire).toContain("lookup");
			expect(wire).toContain("call_lookup");
			if (protocol === "anthropic.messages") expect(wire).toContain("opaque-signature");
			const bill = await result.usageFinalizer?.();
			expect(bill?.usage).toMatchObject({ input_tokens: 10, output_tokens: 7 });
			expect(bill?.finish_reason).toBe("tool_calls");
			expect(priceOpusUsage(bill?.usage, "google-vertex").cost_usd_str).toBe("0.000041000");
		} finally { mock.restore(); }
	});

	it.each(protocols)("preserves the %s tool-result history", async protocol => {
		const mock = installFetchMock([{ match: url => url.includes(":streamRawPredict"), response: opusStream() }]);
		try {
			await executor(args(protocol, false, toolRoundTrip(protocol)));
			const messages = mock.calls[0].bodyJson.messages;
			expect(messages[1].content).toContainEqual(expect.objectContaining({ type: "tool_use", id: "call_lookup", name: "lookup", input: { city: "London" } }));
			expect(messages[2].content).toContainEqual(expect.objectContaining({ type: "tool_result", tool_use_id: "call_lookup" }));
			if (protocol === "anthropic.messages") expect(messages[1].content).toContainEqual(opusMessage.content[0]);
		} finally { mock.restore(); }
	});

	it.each([
		["temperature", { temperature: 0 }], ["top_p", { top_p: 0.5 }], ["top_k", { top_k: 10 }],
		["thinking", { thinking: { type: "disabled" } }],
		["tool_choice", { tool_choice: { type: "any" } }],
		["tool_choice", { tool_choice: { type: "tool", name: "lookup" } }],
		["messages", { messages: [{ role: "user", content: "Hi" }, { role: "assistant", content: "Prefill" }] }],
	] as const)("rejects unsupported %s before stripping params or fetching", async (field, extra) => {
		const mock = installFetchMock([{ match: () => true, response: Response.json(opusMessage) }]);
		try {
			await expect(executor(args("anthropic.messages", false, extra))).rejects.toThrow(field);
			expect(mock.calls).toHaveLength(0);
		} finally { mock.restore(); }
	});
});
