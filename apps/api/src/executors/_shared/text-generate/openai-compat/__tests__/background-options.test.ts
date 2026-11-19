import { describe, expect, it } from "vitest";
import type { IRChatRequest } from "@core/ir";
import { irToOpenAIResponses } from "../transform";

function ir(extra: Partial<IRChatRequest>): IRChatRequest {
	return {
		model: "openai/gpt-6.2-sol",
		messages: [{ role: "user", content: [{ type: "text", text: "hi" }] }],
		background: true,
		...extra,
	} as IRChatRequest;
}

describe("Responses background_options on the wire", () => {
	it("sends the window and forces Standard processing for a discounted window", () => {
		const request = irToOpenAIResponses(
			ir({ serviceTier: "auto", backgroundOptions: { completionWindow: "8h", continuationId: "run-1" } }),
			"gpt-6.2-sol",
			"openai",
		);
		expect(request.background).toBe(true);
		expect(request.background_options).toEqual({ completion_window: "8h", continuation_id: "run-1" });
		expect(request.service_tier).toBe("default");
	});

	it("leaves service_tier alone for soonest", () => {
		const request = irToOpenAIResponses(ir({ backgroundOptions: { completionWindow: "soonest" } }), "gpt-6.2-sol", "openai");
		expect(request.background_options).toEqual({ completion_window: "soonest" });
		expect(request.service_tier).toBeUndefined();
	});

	it("never forwards the gateway-only webhook", () => {
		const request = irToOpenAIResponses(
			ir({
				backgroundOptions: { completionWindow: "2h" },
				rawRequest: { background: true, webhook: { endpoint_id: "we_1", events: ["response.completed"] } },
			} as Partial<IRChatRequest>),
			"gpt-6.2-sol",
			"openai",
		);
		expect(request.background).toBe(true);
		expect(request).not.toHaveProperty("webhook");
	});

	it("never sends background_options to another provider", () => {
		const request = irToOpenAIResponses(ir({ backgroundOptions: { completionWindow: "2h" } }), "gpt-6.2-sol", "azure");
		expect(request.background_options).toBeUndefined();
	});
});
