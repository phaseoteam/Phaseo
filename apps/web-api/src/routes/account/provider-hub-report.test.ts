import { describe, expect, it } from "vitest";
import { hubReport, textRates } from "./provider-hub-report";

const now = Date.parse("2026-04-20T12:15Z");
const rule = { capability_id: "text.generate", currency: "USD", unit: "token", unit_size: 1000, price_per_unit: 0.003 };
const rules = [{ ...rule, meter: "input_text_tokens", price_per_unit: 0 }, { ...rule, meter: "output_text_tokens" }];
const ids = ["ours", "other-id", "stealth", "small", "paused"];
const pricing = ids.map(api_provider_id => ({
	provider: { api_provider_id }, pricing_rules: rules,
	provider_models: [{ endpoint: "text.generate", capability_status: "active", is_active_gateway: api_provider_id !== "paused" }],
}));
const health = ids.map(provider_id => ({
	provider_id, service_tier: "standard", requests: 15, success_requests: 12, percentile_throughput: 30,
	percentile_latency_ms: 250, input_tokens: 1500, input_tokens_1h: 100, cached_read_tokens_1h: 31, output_tokens: 300, error_code_counts: { secret: 1 },
	buckets: [{ start: "2026-04-20T11:00Z", success_requests: 2 }, { start: "2026-04-20T12:00Z", success_requests: 6 }],
}));
const attempts = ids.map(provider_id => ({
	provider_id, service_tier: "standard", eligible_attempts: provider_id === "small" ? 4 : 20,
	success_attempts: 18, capacity_failures: 1, buckets: [{ start: "2026-04-20T11:00Z", eligible_attempts: 4, capacity_failures: 1 }],
}));

describe("provider hub", () => {
	it("splits final responses from attempts, drops partial UTC hours and scopes peer signals", () => {
		const report = hubReport("ours", pricing, [...health, { ...health[0], service_tier: "priority" }], attempts, now);
		const [tier] = report.tiers;
		expect(tier.hours).toHaveLength(48);
		expect(tier.hours.at(-1)).toMatchObject({ completed: 2, eligible: 4, capacity: 1 });
		expect(tier.hours[0].completed).toBe(0);
		expect(tier.share).toBe(0.2);
		expect(tier.cachePct1h).toBe(31);
		expect(tier.mix).toEqual({ prompt: 100, output: 20 });
		expect(tier.peers).toHaveLength(1);
		expect(tier.peers[0]).toMatchObject({ failure: 0.1, capacity: 0.05 });
		expect(JSON.stringify(report)).not.toMatch(/other-id|secret|stealth|eligible_attempts/);
	});
	it("keeps unknown share and low evidence distinct from zero", () => {
		expect(hubReport("ours", pricing, [], [], now).tiers[0]).toMatchObject({ share: null, signal: null, recent: null, peers: [] });
		expect(hubReport("ours", pricing, health.slice(1), attempts, now).tiers[0].share).toBe(0);
		expect(hubReport("absent", pricing, health, attempts, now).tiers).toEqual([]);
	});
	it("converts USD units, preserves free rates and ignores expired rules", () => {
		expect(textRates([...rules, { ...rules[1], price_per_unit: 3, effective_to: new Date(now).toISOString() }], "standard", now))
			.toEqual({ input: 0, output: 3, cache: null });
	});
	it.each([{ unit_size: 0 }, { currency: "GBP" }, { match: [{}] }, { price_per_unit: null }, { price_per_unit: 123 }, { time_windows: [{}] }])
		("rejects ambiguous or incompatible pricing %j", change => {
			expect(textRates([...rules, { ...rules[1], ...change }], "standard", now)).toBeNull();
		});
});
