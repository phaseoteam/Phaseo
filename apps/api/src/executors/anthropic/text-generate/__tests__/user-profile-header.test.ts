import { afterEach, describe, expect, it, vi } from "vitest";

const profileHeaders = vi.hoisted(() => vi.fn());
vi.mock("@core/anthropic-user-profiles", () => ({ anthropicUserProfileHeaders: profileHeaders }));

import { executeAnthropic } from "../index";
import { setupRuntimeFromEnv, teardownTestRuntime } from "../../../../../tests/helpers/runtime";

afterEach(() => {
	vi.unstubAllGlobals();
	profileHeaders.mockReset();
	teardownTestRuntime();
});

const message = { id: "msg_test", type: "message", role: "assistant", model: "claude-opus-5-5", content: [{ type: "text", text: "OK." }], stop_reason: "end_turn", usage: { input_tokens: 14, output_tokens: 5 } };
const sse = `event: message_start\ndata: ${JSON.stringify({ type: "message_start", message })}\n\nevent: message_stop\ndata: {"type":"message_stop"}\n\n`;

async function run(byokMeta: unknown[]) {
	setupRuntimeFromEnv({ ANTHROPIC_API_KEY: "sk-ant-gateway" } as any);
	const fetchMock = vi.fn().mockResolvedValue(new Response(sse, { headers: { "Content-Type": "text/event-stream" } }));
	vi.stubGlobal("fetch", fetchMock);
	await executeAnthropic({
		ir: { model: "anthropic/claude-opus-5.5", messages: [{ role: "user", content: [{ type: "text", text: "Reply OK." }] }], stream: false, maxTokens: 16 },
		protocol: "anthropic.messages", endpoint: "messages", requestId: "req_profile", workspaceId: "workspace-1",
		providerId: "anthropic", providerModelSlug: "claude-opus-5-5", capability: "text.generate", byokMeta, pricingCard: null, meta: {},
	} as any);
	return fetchMock.mock.calls[0][1].headers as Record<string, string>;
}

describe("Anthropic user profile header", () => {
	it("adds the workspace's profile to gateway-key Claude API requests", async () => {
		profileHeaders.mockResolvedValue({ "anthropic-user-profile-id": "uprof_abc123" });
		const headers = await run([]);
		expect(profileHeaders).toHaveBeenCalledWith({ providerId: "anthropic", keySource: "gateway", workspaceId: "workspace-1" });
		expect(headers["anthropic-user-profile-id"]).toBe("uprof_abc123");
		expect(headers["x-api-key"]).toBe("sk-ant-gateway");
		expect(headers["anthropic-version"]).toBe("2023-06-01");
	});

	it("tells the helper when the request uses the customer's own key", async () => {
		profileHeaders.mockResolvedValue({});
		const headers = await run([{ id: "byok_1", key: "sk-ant-customer" }]);
		expect(profileHeaders).toHaveBeenCalledWith({ providerId: "anthropic", keySource: "byok", workspaceId: "workspace-1" });
		expect(headers["anthropic-user-profile-id"]).toBeUndefined();
	});
});
