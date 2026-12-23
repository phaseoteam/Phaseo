import { expect, it, vi } from "vitest";
import { attemptSummary } from "./provider-hub-report";
import { recentAttempts } from "./provider-hub-attempts";

it("only returns aggregate attempt positions for a sufficiently observed tier", () => {
	const rows = Array.from({ length: 18 }, (_, i) => ({
		attempt_number: i % 3 ? 1 : 2,
		success: i % 2 === 0,
		v2_request_facts: { service_tier_slug: i < 12 ? null : "fast" },
		private: "omitted",
	}));
	expect(attemptSummary(rows, "fast")).toBeNull();
	expect(attemptSummary(rows, "standard")).toEqual({ first: 8, firstOk: 4, retries: 4, retryOk: 2 });
});
it("restricts the attempt sample to public managed routes and returns no data on query errors", async () => {
	const query: any = {};
	for (const key of ["from", "select", "eq", "or", "in", "order", "gte", "lt"]) query[key] = vi.fn(() => query);
	query.limit = vi
		.fn()
		.mockResolvedValueOnce({ data: [{ provider_model_id: "route-1" }] })
		.mockResolvedValueOnce({ error: true });
	expect(await recentAttempts(query, "ours", "lab/model", 3600000)).toEqual([]);
	expect(query.eq).toHaveBeenCalledWith("provider_slug", "ours");
	expect(query.eq).toHaveBeenCalledWith("is_stealth", false);
	expect(query.eq).toHaveBeenCalledWith("access_scope", "public");
	expect(query.eq).toHaveBeenCalledWith("v2_request_facts.public_reporting_allowed", true);
	expect(query.eq).toHaveBeenCalledWith("v2_request_facts.byok", false);
	expect(query.in).toHaveBeenCalledWith("provider_model_id", ["route-1"]);
	expect(query.limit).toHaveBeenLastCalledWith(500);
});
