import { describe, expect, it } from "vitest";
import { realtimeRouting, permitsRealtimeProvider, responseForError } from "./realtime-sessions";

describe("realtime session create errors", () => {
	it("honours provider restrictions after alias resolution", () => {
		const routing = realtimeRouting.parse({ only: ["google", "x-ai"], ignore: ["xai"] });
		expect(permitsRealtimeProvider(routing, "google-ai-studio")).toBe(true);
		expect(permitsRealtimeProvider(routing, "spacex-ai")).toBe(false);
		expect(permitsRealtimeProvider(routing, "openai")).toBe(false);
		expect(permitsRealtimeProvider({ order: ["openai"], allow_fallbacks: false }, "spacex-ai")).toBe(false);
		expect(realtimeRouting.safeParse({ endpoint: "custom" }).success).toBe(false);
	});
	it.each(["workspace_monthly_cost_budget_reached", "department_daily_cost_budget_reached"])(
		"answers %s from the hold RPC with a 429 naming the budget",
		async (reason) => {
			const response = responseForError(new Error(reason), "req_1", "ws_1");
			expect(response.status).toBe(429);
			expect(await response.json()).toMatchObject({ error: { code: "key_limit_exceeded", metadata: { reason } }, reason, request_id: "req_1", workspace_id: "ws_1" });
		},
	);
});
