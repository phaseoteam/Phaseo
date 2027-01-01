import { expect, it } from "vitest";
import { adjustRates, initialDraft, simulate, trafficTotals, type Tier } from "./providerSimulation";

const rates = { input: 2, output: 4, cache: 0.5 };
const signal = { speed: 50, ttft: 500, failure: 0, capacity: 0 };
const tier: Tier = {
	tier: "standard", recent:null, demand: 125, inputTokens: 160000, outputTokens: 38000, cachedTokens: 40000, p95: 920, active: true, textActive: true, rates, signal, mix: null, cachePct1h: null,
	speed: 50, ttft: 500, share: 0.8, completed: 100, hours: [], peers: [{ ...signal, rates }], poolSize: 2,
};
const draft = initialDraft(tier, rates);

it("uses equal weights for equal offers independently of served share", () => {
	const result = simulate(tier, draft)!;
	expect(result.base).toEqual({ cost: 0.01, share: 0.5 });
	expect(result.scenario).toEqual(result.base);
	expect(simulate(tier, { ...draft, output: "40" })!.scenario.share).toBeLessThan(0.5);
	expect(simulate(tier, { ...draft, speed: "200" })!.scenario.share).toBeGreaterThan(0.5);
	expect(simulate(tier, { ...draft, ttft: "8000" })!.scenario.share).toBeLessThan(0.5);
	expect(simulate(tier, draft)!.scenario).toEqual(result.base);
});
it("holds workload constant and distinguishes a free cache from input-price fallback", () => {
	expect(initialDraft({ ...tier, cachePct1h: 32.5 }, rates).hit).toBe("32.5");
	const result = simulate(tier, { ...draft, hit: "100", cache: "0" })!;
	expect(result.base.cost).toBeCloseTo(0.004);
	expect(result.scenario.cost).toBeCloseTo(0.002);
	expect(simulate(tier, { ...draft, hit: "100", cache: "" })!.scenario.cost).toBeCloseTo(0.01);
});
it.each([{ input: "-1" }, { hit: "101" }, { prompt: "1.5" }, { speed: "" }, { ttft: "Infinity" }, { output: "" }])
	("rejects invalid edits %j", change => expect(simulate(tier, { ...draft, ...change })).toBeNull());
it("supports price-only scenarios without complete comparable data", () => {
	for (const change of [{ poolSize: 3 }, { signal: null }, { textActive: false }, { peers: [] }]) {
		expect(simulate({ ...tier, ...change }, draft)?.scenario).toEqual({ cost: 0.01, share: null });
	}
	expect(trafficTotals([]).success).toBeNull();
});

it("scales flat rates in basis points from the original offer without inventing a cache price", () => {
	expect(adjustRates(draft, -1250)).toEqual({ input: "1.75", output: "3.5", cache: "0.4375" });
	expect(adjustRates({ ...draft, input: "0.29", output: "1e-7", cache: "" }, -1000))
		.toEqual({ input: "0.261", output: "9e-8", cache: "" });
	expect(adjustRates(draft, -10000)).toEqual({ input: "0", output: "0", cache: "0" });
	expect(adjustRates(draft, -10001)).toBeNull();
});
