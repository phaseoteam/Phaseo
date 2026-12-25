import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ExecutorExecuteArgs } from "@executors/types";
import { createUpstreamTimingTracker } from "@executors/_shared/timing/upstream";
import { setupRuntimeFromEnv, teardownTestRuntime } from "../../../../tests/helpers/runtime";
import { executor } from "./index";

const { send, session, channel } = vi.hoisted(() => ({ send: vi.fn(), session: vi.fn(), channel: { ended: "" } }));
vi.mock("@providers/confidential-ai/holder", () => ({
	openSession: async () => ({ fetch: send, close: vi.fn(), get ended() { return channel.ended; } }),
}));
vi.mock("@supabase/supabase-js", () => ({ createClient: () => ({}) }));

function args(stream: boolean) {
	return {
		providerId: "confidential-ai", endpoint: "chat/completions", capability: "text.generate",
		protocol: "openai.chat.completions", requestId: "req_test", workspaceId: "ws_test",
		providerModelSlug: "test/model", byokMeta: [], pricingCard: { rules: [] }, meta: {},
		ir: { model: "test/model", stream, messages: [{ role: "user", content: [{ type: "text", text: "hello" }] }] },
		upstreamTiming: createUpstreamTimingTracker(undefined, { applyHeadersDeadline: true }).timing,
	} as ExecutorExecuteArgs;
}

describe("Confidential AI text transport", () => {
	beforeEach(() => {
		vi.stubGlobal("fetch", vi.fn(() => { throw new Error("plaintext fallback"); }));
		channel.ended = "";
		session.mockImplementation(async () => Response.json({ sessionId: "fixture-channel" }));
		setupRuntimeFromEnv({
			CONFIDENTIAL_AI_API_KEY: "fixture",
			CONFIDENTIAL_AI_SESSIONS: { idFromName: vi.fn(), get: () => ({ fetch: session }) } as any,
			GATEWAY_UPSTREAM_HEADERS_TIMEOUT_MS: "5000",
		});
	});
	afterEach(() => {
		teardownTestRuntime();
		vi.unstubAllGlobals();
		vi.resetAllMocks();
	});

	it("keeps credentials and prompt inside the tunnel and accounts for usage", async () => {
		send.mockResolvedValue({
			status: 200, headersList: [["content-type", "application/json"]],
			body: Response.json({
				id: "chatcmpl_test", model: "test/model", object: "chat.completion",
				choices: [{ index: 0, message: { role: "assistant", content: "ok" }, finish_reason: "stop" }],
				usage: { prompt_tokens: 7, completion_tokens: 1, total_tokens: 8 },
			}).body,
		});
		const result = await executor(args(false));
		expect(result.kind).toBe("completed");
		expect(result.bill.usage).toMatchObject({ input_tokens: 7, output_tokens: 1 });
		expect(send.mock.calls[0][0]).toBe("/v1/chat/completions");
		expect(send.mock.calls[0][1].headers).toContainEqual(["authorization", "Bearer fixture"]);
		expect(send.mock.calls[0][1].body).toContain("hello");
		expect(session.mock.calls[0][1].body).toBeUndefined();
		expect(globalThis.fetch).not.toHaveBeenCalled();
	});

	it("preserves streaming and the upstream deadline", async () => {
		send.mockResolvedValue({
			status: 200, headersList: [["content-type", "text/event-stream"]],
			body: new Response('data: {"choices":[{"delta":{"content":"ok"}}]}\n\ndata: [DONE]\n\n').body,
		});
		const result = await executor(args(true));
		expect(result.kind).toBe("stream");
		expect(send.mock.calls[0][1].signal).toBeDefined();
		expect(JSON.parse(send.mock.calls[0][1].body)).toMatchObject({ stream: true, stream_options: { include_usage: true } });
		expect(globalThis.fetch).not.toHaveBeenCalled();
	});

	it("retires a failed channel without replaying the prompt", async () => {
		channel.ended = "channel_error";
		send.mockRejectedValueOnce(new Error("channel_error"));
		await expect(executor(args(false))).rejects.toThrow("channel_error");
		expect(send).toHaveBeenCalledTimes(1);
		expect(session.mock.calls[1][1]).toEqual({ method: "POST", body: "fixture-channel" });
		expect(globalThis.fetch).not.toHaveBeenCalled();
	});

	it("never sends the prompt when a session cannot be obtained", async () => {
		session.mockResolvedValue(new Response(null, { status: 503 }));
		await expect(executor(args(false))).rejects.toThrow("confidential_ai_session_unavailable");
		expect(send).not.toHaveBeenCalled();
		expect(globalThis.fetch).not.toHaveBeenCalled();
	});
});
