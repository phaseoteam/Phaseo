import { describe, expect, it } from "vitest";
import type { ProviderHealth } from "./health";
import { reduceHealth, ageHealth, TOKEN_MIX_TAU_MS } from "./health-evidence";
import {
    adaptiveHealth,
    providerPerformance,
    computeRoutingCosts,
    DEFAULT_OUTPUT_TOKENS,
    DEFAULT_PROMPT_TOKENS,
    MIN_SHARE_WEIGHT,
    modelTokenMix,
    resolveRoutingAlgorithm,
    type RoutingCostEntry,
} from "./routing-cost";

const PER_M = 1 / 1_000_000;

function health(overrides: Partial<ProviderHealth> = {}): ProviderHealth {
    return {
        endpoint: "chat.completions", provider: "p", model: "m",
        lat_ewma_10s: 800, lat_ewma_60s: 800, lat_ewma_300s: 800,
        err_ewma_10s: 0, err_ewma_60s: 0, err_ewma_300s: 0,
        rate_10s: 0, rate_60s: 0, tp_ewma_60s: 100,
        rec_ok_ew_60s: 0, rec_tot_ew_60s: 0,
        inflight: 0, current_load: 0,
        breaker: "closed", breaker_until_ms: 0, breaker_attempts: 0,
        last_ts_10s: 0, last_ts_60s: 0, last_ts_300s: 0, last_updated: 0,
        ...overrides,
    };
}

function entry(key: string, args: {
    input?: number | null; cachedRead?: number | null; output?: number | null;
    health?: Partial<ProviderHealth>; errorRate?: number; rateLimitedShare?: number;
} = {}): RoutingCostEntry {
    return {
        key,
        prices: {
            input: args.input === undefined ? 1 * PER_M : args.input,
            cachedRead: args.cachedRead ?? null,
            output: args.output === undefined ? 4 * PER_M : args.output,
        },
        health: health(args.health),
        errorRate: args.errorRate ?? 0,
        rateLimitedShare: args.rateLimitedShare ?? 0,
    };
}

describe("computeRoutingCosts", () => {
    it("prices the model's measured token mix, so a cheap input price cannot hide expensive output", () => {
        // Output-heavy traffic: 1,000 prompt tokens produce 4,000 output tokens.
        const mix = { prompt_tok_ewma: 1_000, out_tok_ewma: 4_000, tok_weight: 5 };
        const costs = computeRoutingCosts([
            entry("cheap-input", { input: 0.5 * PER_M, output: 10 * PER_M, health: mix }),
            entry("honest", { input: 1 * PER_M, output: 4 * PER_M, health: mix }),
        ]);
        expect(costs.get("cheap-input")!.effectivePrice!).toBeCloseTo(0.0405, 6);
        expect(costs.get("honest")!.effectivePrice!).toBeCloseTo(0.017, 6);
        expect(costs.get("honest")!.shareWeight).toBe(1);
        expect(costs.get("cheap-input")!.shareWeight).toBeLessThan(0.1);
    });

    it("bills cache reads at each provider's measured hit rate, not its advertised cache price", () => {
        const costs = computeRoutingCosts([
            // Advertises a very cheap cache read but never hits it.
            entry("no-hits", { input: 2 * PER_M, cachedRead: 0.1 * PER_M, output: 8 * PER_M,
                health: { prompt_tok_ewma: 100_000, cached_tok_ewma: 0, out_tok_ewma: 4_000, tok_weight: 10 } }),
            // Charges more for cache reads but serves 60% of prompts from cache.
            entry("hits", { input: 2 * PER_M, cachedRead: 0.5 * PER_M, output: 8 * PER_M,
                health: { prompt_tok_ewma: 100_000, cached_tok_ewma: 60_000, out_tok_ewma: 4_000, tok_weight: 10 } }),
        ]);
        expect(costs.get("hits")!.cacheHitRate).toBeCloseTo(0.6);
        // 40K uncached at $2/M + 60K cached at $0.50/M + 4K output at $8/M.
        expect(costs.get("hits")!.effectivePrice!).toBeCloseTo(0.142, 6);
        expect(costs.get("no-hits")!.effectivePrice!).toBeCloseTo(0.232, 6);
        expect(costs.get("hits")!.shareWeight).toBeGreaterThan(costs.get("no-hits")!.shareWeight);
    });

    it("lets a faster provider charge more and still win", () => {
        const costs = computeRoutingCosts([
            entry("cheap-slow", { input: 1 * PER_M, output: 4 * PER_M, health: { lat_ewma_60s: 3_000, tp_ewma_60s: 20 } }),
            entry("pricier-fast", { input: 1.2 * PER_M, output: 4.8 * PER_M, health: { lat_ewma_60s: 400, tp_ewma_60s: 150 } }),
        ]);
        expect(costs.get("pricier-fast")!.routingCost!).toBeLessThan(costs.get("cheap-slow")!.routingCost!);
        expect(costs.get("pricier-fast")!.shareWeight).toBe(1);
        expect(costs.get("cheap-slow")!.shareWeight).toBeLessThan(0.2);
    });

    it("charges provider errors about eight times their rate and rate limits far less", () => {
        const base = computeRoutingCosts([entry("a"), entry("b")]).get("a")!.routingCost!;
        const failing = computeRoutingCosts([entry("a", { errorRate: 0.01 }), entry("b")]).get("a")!.routingCost!;
        const limited = computeRoutingCosts([entry("a", { errorRate: 0.01, rateLimitedShare: 0.01 }), entry("b")]).get("a")!.routingCost!;
        expect(failing / base).toBeCloseTo(1.08, 2);
        expect(limited / base).toBeGreaterThan(1.02);
        expect(limited / base).toBeLessThan(failing / base);
    });

    it("splits traffic between near-equal providers and keeps a trickle for the rest", () => {
        const costs = computeRoutingCosts([
            entry("best"),
            entry("close", { input: 1.03 * PER_M, output: 4.12 * PER_M }),
            entry("double", { input: 2 * PER_M, output: 8 * PER_M }),
        ]);
        expect(costs.get("close")!.shareWeight).toBeGreaterThan(0.95);
        expect(costs.get("double")!.shareWeight).toBeLessThan(0.1);
    });

    it("keeps unpriced routes behind priced peers and ranks unpriced pools on waiting alone", () => {
        const mixed = computeRoutingCosts([entry("priced"), entry("unpriced", { input: null })]);
        expect(mixed.get("unpriced")!.routingCost).toBeNull();
        expect(mixed.get("unpriced")!.shareWeight).toBe(MIN_SHARE_WEIGHT);

        const unpriced = computeRoutingCosts([
            entry("fast", { input: null, output: null, health: { lat_ewma_60s: 300 } }),
            entry("slow", { input: null, output: null, health: { lat_ewma_60s: 3_000, tp_ewma_60s: 20 } }),
        ]);
        expect(unpriced.get("fast")!.shareWeight).toBe(1);
        expect(unpriced.get("slow")!.shareWeight).toBe(MIN_SHARE_WEIGHT);
    });

    it("does not divide by zero for free providers", () => {
        const costs = computeRoutingCosts([entry("free", { input: 0, output: 0 }), entry("paid")]);
        expect(costs.get("free")!.shareWeight).toBe(1);
        expect(Number.isFinite(costs.get("paid")!.shareWeight)).toBe(true);
    });
});

describe("modelTokenMix", () => {
    it("falls back to a default request until the model has traffic", () => {
        expect(modelTokenMix([health(), health()])).toEqual({
            promptTokens: DEFAULT_PROMPT_TOKENS,
            outputTokens: DEFAULT_OUTPUT_TOKENS,
        });
    });

    it("weights each provider's measured mix by its traffic", () => {
        const mix = modelTokenMix([
            health({ prompt_tok_ewma: 10_000, out_tok_ewma: 100, tok_weight: 3 }),
            health({ prompt_tok_ewma: 2_000, out_tok_ewma: 500, tok_weight: 1 }),
        ]);
        expect(mix.promptTokens).toBe(8_000);
        expect(mix.outputTokens).toBe(200);
    });
});

describe("ageHealth", () => {
    it("ages the rate-limit count and token-mix weight with their windows", () => {
        const now = 1_000_000_000;
        const aged = ageHealth(health({
            last_ts_10s: now - 20_000, rec_tot_ew_10s: 10, rec_ok_ew_10s: 0, rec_rate_limited_ew_10s: 2,
            last_tok_ms: now - TOKEN_MIX_TAU_MS, tok_weight: 4,
        }), now);
        // The 429 share of recent failures is unchanged by idle time.
        expect(aged.rec_rate_limited_ew_10s! / (aged.rec_tot_ew_10s! - aged.rec_ok_ew_10s!)).toBeCloseTo(0.2);
        expect(aged.tok_weight).toBeCloseTo(4 / Math.E);
    });
});

describe("resolveRoutingAlgorithm", () => {
    const HOUR = 60 * 60 * 1000;
    const day0 = Date.UTC(2026, 10, 2);

    it("keeps v9 live unless explicitly changed", () => {
        expect(resolveRoutingAlgorithm(undefined)).toBe("routing-cost-v9");
        expect(resolveRoutingAlgorithm("  ")).toBe("routing-cost-v9");
        expect(resolveRoutingAlgorithm("v9-shadow-v11")).toBe("routing-cost-v9");
        expect(resolveRoutingAlgorithm("routing-cost-v9")).toBe("routing-cost-v9");
        expect(resolveRoutingAlgorithm("v9")).toBe("routing-cost-v9");
        expect(resolveRoutingAlgorithm("v8")).toBe("provider-score-v8");
    });

    it("alternates 3-hour blocks and swaps each time slot from one day to the next", () => {
        const first = resolveRoutingAlgorithm("switchback", day0 + 1 * HOUR);
        expect(resolveRoutingAlgorithm("switchback", day0 + 2.9 * HOUR)).toBe(first);
        expect(resolveRoutingAlgorithm("switchback", day0 + 4 * HOUR)).not.toBe(first);
        expect(resolveRoutingAlgorithm("switchback", day0 + 25 * HOUR)).not.toBe(first);
        const perDay = Array.from({ length: 8 }, (_, block) => resolveRoutingAlgorithm("switchback", day0 + (block * 3 + 1) * HOUR));
        expect(perDay.filter((version) => version === "routing-cost-v9")).toHaveLength(4);
    });
});

describe("adaptive performance", () => {
    it("selects v11 explicitly and preserves the v8/v9 switchback", () => {
        expect(resolveRoutingAlgorithm("v11")).toBe("routing-cost-v11");
        expect(resolveRoutingAlgorithm("routing-cost-v11")).toBe("routing-cost-v11");
        expect(resolveRoutingAlgorithm("switchback", 0)).toBe("routing-cost-v9");
    });

    it("keeps old snapshots usable and separates uncertainty from the prediction", () => {
        const old = health({ last_success_ms: 1000 });
        expect(providerPerformance(old)).toEqual(old);
        const sparse = { ...old, longTps: { value: 50, weight: 6 }, tpsWeight: 2,
            fastTps: 200, fastTpsWeight: 1, rec_ok_ew_60s: 2, last_ts_60s: 1000 };
        expect(providerPerformance(sparse).tp_ewma_60s).toBeCloseTo(62.5);
        expect(providerPerformance(ageHealth(sparse, 601000)).tp_ewma_60s).toBeCloseTo(62.5);
        expect(sparse.tp_ewma_60s).toBe(100);
    });

    it("reacts to sustained changes and discounts out-of-order observations", () => {
        const event = { endpoint: "chat.completions", provider: "p", model: "m", id: "1", ok: true,
            limited: false, probe: false, startedAt: 1, observedAt: 20000, tps: 100, latencyMs: 100 } as const;
        const early = { ...event, id: "2", observedAt: 10000, latencyMs: 900, tps: 20 };
        const late = reduceHealth(reduceHealth(undefined, event), early);
        const ordered = reduceHealth(reduceHealth(undefined, early), event);
        expect(late.fastLatency?.value).toBeCloseTo(ordered.fastLatency!.value);
        expect(late.longTps?.value).toBeCloseTo(ordered.longTps!.value);
        expect(late.longLatency?.value).toBeCloseTo(ordered.longLatency!.value);
        const failed = reduceHealth(late, { ...event, id: "3", ok: false, tps: null });
        expect(failed.longTps).toEqual(late.longTps);
        expect(failed.fastLatency).toEqual(late.fastLatency);
        let h = ordered;
        for (let i = 1; i <= 80; i++) {
            h = reduceHealth(h, { ...event, id: String(3 + i), observedAt: 20000 + i * 1000,
                tps: i > 60 ? 20 : 100, latencyMs: i > 60 ? 900 : 100 });
        }
        const prediction = providerPerformance(h);
        expect(prediction.tp_ewma_60s).toBeLessThan(h.tp_ewma_60s);
        expect(prediction.lat_ewma_60s).toBeGreaterThan(h.lat_ewma_60s);
    });

    it("narrows shares only when the premium and evidence justify it", () => {
        const weight = (price: number, successes: number, v11 = true, errorRate = 0) => {
            const entries = [entry("a", { input: 1, output: 1 }),
                entry("b", { input: price, output: price, errorRate, health: { rec_ok_ew_60s: successes } })];
            return computeRoutingCosts(entries, v11 ? "routing-cost-v11" : "routing-cost-v9").get("b")!.shareWeight;
        };
        expect(weight(1.2, 60)).toBeCloseTo(weight(1.2, 60, false));
        expect(weight(1.8, 0)).toBeCloseTo(weight(1.8, 0, false));
        expect(weight(1.8, 60)).toBeLessThan(weight(1.8, 60, false));
        expect(weight(1.8, 60)).toBeGreaterThanOrEqual(MIN_SHARE_WEIGHT);
        expect(weight(1.2, 60, true, 0.02)).toBeCloseTo(weight(1.2, 60, false, 0.02));
    });

    it("requires explicit v10 selection", () => {
        expect(resolveRoutingAlgorithm("v10")).toBe("routing-cost-v10");
        expect(resolveRoutingAlgorithm("routing-cost-v10")).toBe("routing-cost-v10");
        expect(resolveRoutingAlgorithm("unknown")).toBe("routing-cost-v9");
    });

    it("weights concurrent and late completions without changing the stable signal", () => {
        const event = { endpoint: "chat.completions", model: "m", provider: "p", id: "1", observedAt: 20000,
            startedAt: 1, latencyMs: 300, tps: 100, ok: true, limited: false, probe: false } as const;
        const first = reduceHealth(undefined, event);
        const second = reduceHealth(first, { ...event, id: "2", tps: 20 });
        expect(second.fastTps).toBeCloseTo(60);
        const late = reduceHealth(second, { ...event, id: "3", observedAt: 10000, tps: 20 });
        expect(late.fastTps).toBeCloseTo((120 + 20 / Math.E) / (2 + 1 / Math.E));
        expect(late.tp_ewma_60s).toBeCloseTo((120 + 20 * Math.exp(-1/6)) / (2 + Math.exp(-1/6)));
    });

    it("preserves old snapshots and resists one noisy observation", () => {
        const h = health({ last_success_ms: 1000 });
        const adapt = adaptiveHealth([h], 1000);
        expect(adapt(h)).toEqual(h);
        expect(adapt({ ...h, fastTps: 20, fastTpsWeight: 1 }).tp_ewma_60s).toBe(100);
        expect(adapt({ ...h, fastTps: 20, fastTpsWeight: 5 }).tp_ewma_60s).toBeCloseTo(28);
        expect(h.tp_ewma_60s).toBe(100);
    });

    it("uses fresh peers only when aging stale readings", () => {
        const stale = health({ last_success_ms: 1000, tp_ewma_60s: 10 });
        const peer = health({ last_success_ms: 121000 });
        expect(adaptiveHealth([stale, peer], 121000)(stale).tp_ewma_60s).toBeCloseTo(100 - 90 / Math.E);
        expect(adaptiveHealth([stale], 121000)(stale)).toEqual(stale);
    });
});
