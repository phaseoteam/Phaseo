import { resolveCacheTokenUsage } from "@core/cache-usage";
import type { HealthEvidence } from "./health-evidence";
import type { ProviderHealth } from "./health";

import { finitePositive, median, type RoutingAlgorithm } from "./routing-cost-model";
export {
    computeRoutingCosts, modelTokenMix, DEFAULT_PROMPT_TOKENS, DEFAULT_OUTPUT_TOKENS, MIN_SHARE_WEIGHT,
    type RoutingAlgorithm, type RoutingCostEntry, type RoutingCostPrices, type RoutingCostBreakdown,
} from "./routing-cost-model";

// Adapt only the cost inputs. Preserve raw measurements for diagnostics and breaker decisions.
export function adaptiveHealth(pool: ProviderHealth[], now: number) {
    const fresh = pool.filter(h => h.last_success_ms && now - h.last_success_ms < 60_000);
    const latency = median(fresh.map(h => h.lat_ewma_60s).filter(finitePositive));
    const tps = median(fresh.filter((h: ProviderHealth & Partial<HealthEvidence>) =>
        now - (h.lastTpsAt ?? h.last_success_ms ?? 0) < 60_000).map(h => h.tp_ewma_60s).filter(finitePositive));

    function estimate(stable: number, fast: number | undefined, samples: number, at: number | undefined, typical: number | null, higherIsWorse: boolean) {
        if (!at || !finitePositive(stable)) return stable;
        // Ramp up over five observations. Trust improvements more cautiously.
        const confidence = Math.min(1, Math.max(0, samples - 1) / 4);
        const worse = ((fast ?? stable) > stable) === higherIsWorse;
        const share = confidence * (worse ? 0.9 : 0.6);
        const recent = finitePositive(fast) ? stable + share * (fast - stable) : stable;
        // Give stale routes a chance to earn traffic again after a minute.
        const freshness = Math.exp(-Math.max(0, now - at - 60_000) / 60_000);
        return recent + ((typical ?? recent) - recent) * (1 - freshness);
    }

    return (h: ProviderHealth & Partial<HealthEvidence>): ProviderHealth => ({
        ...h,
        tp_ewma_60s: estimate(h.tp_ewma_60s, h.fastTps, h.fastTpsWeight ?? 0, h.lastTpsAt ?? h.last_success_ms, tps, false),
        lat_ewma_60s: estimate(h.lat_ewma_60s, h.lat_ewma_10s, h.rec_ok_ew_10s ?? 0, h.last_success_ms, latency, true),
    });
}

// v11 keeps the provider's own estimate through quiet periods. Only new
// observations move it. Age affects exploration separately via ageHealth.
export function providerPerformance(h: ProviderHealth & Partial<HealthEvidence>): ProviderHealth {
    function estimate(stable: number, count: number, history: HealthEvidence["longTps"],
        recent: number | undefined, samples: number, higherIsWorse: boolean) {
        if (!finitePositive(stable) || !history || !finitePositive(history.value)) return stable;
        // A single observation cannot displace a well-established sparse history.
        const slowShare = Math.max(0, 1 - count / 8) * Math.min(1, history.weight / 4);
        const baseline = stable + slowShare * (history.value - stable);
        if (!finitePositive(recent) || samples <= 1) return baseline;
        const worsening = (recent > baseline) === higherIsWorse;
        const confidence = Math.min(1, (samples - 1) / 4);
        return baseline + (recent - baseline) * confidence * (worsening ? 0.9 : 0.6);
    }
    return {
        ...h,
        lat_ewma_60s: estimate(h.lat_ewma_60s, h.successWeight ?? 0, h.longLatency,
            h.fastLatency?.value, h.fastLatency?.weight ?? 0, true),
        tp_ewma_60s: estimate(h.tp_ewma_60s, h.tpsWeight ?? 0, h.longTps, h.fastTps, h.fastTpsWeight ?? 0, false),
    };
}

/** Prompt size with cache reads and writes included, and the cache-read part, from any usage shape. */
export function promptTokensFromUsage(usage: any): { prompt_tokens?: number; cached_prompt_tokens?: number } {
    if (!usage || typeof usage !== "object") return {};
    const input = Number(usage.inputTokens ?? usage.input_tokens ?? usage.prompt_tokens ?? usage.input_text_tokens);
    if (!Number.isFinite(input) || input < 0) return {};
    const cache = resolveCacheTokenUsage(usage, input);
    const read = Math.max(0, cache.readTokens ?? 0);
    const write = Math.max(0, cache.writeTokens ?? 0);
    return {
        prompt_tokens: input + (cache.readSubset ? 0 : read) + (cache.writeSubset ? 0 : write),
        cached_prompt_tokens: read,
    };
}

const SWITCHBACK_BLOCK_MS = 3 * 60 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * Which algorithm ranks default text traffic. `switchback` alternates the two in 3-hour
 * UTC blocks, swapping each block's algorithm day to day so every time of day sees both.
 * The block is a pure function of time, so a comparison needs only request timestamps.
 */
export function resolveRoutingAlgorithm(setting: string | null | undefined, nowMs = Date.now()): RoutingAlgorithm {
    const value = String(setting ?? "").trim().toLowerCase();
    if (!value || value === "v11" || value === "routing-cost-v11") return "routing-cost-v11";
    if (value === "v10" || value === "routing-cost-v10") return "routing-cost-v10";
    if (value === "v8" || value === "provider-score-v8") return "provider-score-v8";
    if (value === "switchback") {
        const block = Math.floor(nowMs / SWITCHBACK_BLOCK_MS);
        const day = Math.floor(nowMs / DAY_MS);
        return (block + day) % 2 === 0 ? "routing-cost-v9" : "provider-score-v8";
    }
    // Keep explicit v9 pins and unrecognized legacy settings on the previous policy.
    return "routing-cost-v9";
}
