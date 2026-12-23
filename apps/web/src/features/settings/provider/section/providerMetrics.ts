import { trafficTotals, type Tier } from "./providerSimulation";

export function diagnostics(tier: Tier) {
	const { inputTokens, outputTokens, rates, cachePct1h, peers } = tier;
	const cached =
		tier.cachedTokens ?? (inputTokens != null && cachePct1h != null ? (inputTokens * cachePct1h) / 100 : null);
	const value =
		!rates ||
		inputTokens == null ||
		outputTokens == null ||
		(rates.cache != null && cached == null && inputTokens > 0) ||
		(cached ?? 0) > inputTokens
			? null
			: (inputTokens * rates.input +
					(cached ?? 0) * ((rates.cache ?? rates.input) - rates.input) +
					outputTokens * rates.output) /
				1e6;
	function median(read: (peer: Tier["peers"][number]) => number) {
		const values = peers.map(read).sort((a, b) => a - b);
		const n = values.length;
		return n ? (values[Math.floor((n - 1) / 2)] + values[Math.floor(n / 2)]) / 2 : null;
	}
	const recent = trafficTotals(tier.hours.slice(-6));
	return {
		value,
		recent,
		capacity: recent.eligible ? recent.capacity / recent.eligible : null,
		peers: {
			ttft: median((p) => p.ttft),
			speed: median((p) => p.speed),
			success: median((p) => 1 - p.failure),
			input: median((p) => p.rates.input),
			output: median((p) => p.rates.output),
		},
	};
}
