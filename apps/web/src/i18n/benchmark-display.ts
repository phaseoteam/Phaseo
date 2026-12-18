type Translator = { (key: never): string };

export const BENCHMARK_CONFIGURATION_KEYS: Record<string, string> = {
	default: "Common.ui.chatComposer.default",
	none: "Catalogue.benchmarks.nonReasoning",
	minimal: "Common.ui.requestBuilder.minimal",
	low: "Common.ui.requestBuilder.low",
	medium: "Common.ui.requestBuilder.medium",
	high: "Common.ui.requestBuilder.high",
	xhigh: "Common.ui.requestBuilder.extraHigh",
	max: "Common.ui.requestBuilder.max",
	reasoning: "Common.ui.chatComposer.reasoning",
	thinking: "Common.ui.chatComposer.reasoning",
	fast: "Catalogue.models.detail.quickstart.tierFast",
	standard: "Common.ui.chatComposer.standard",
	slow: "Catalogue.rankings.intelligenceValue.slow",
	speed: "Catalogue.rankings.intelligenceValue.speed",
};

export const CAPABILITY_METRICS = [
	{ id: "aa-capability-finance-and-accounting-index", key: "financeAndAccounting" },
	{ id: "aa-capability-strategy-and-ops-index", key: "strategyAndOps" },
	{ id: "aa-capability-legal-index", key: "legal" },
	{ id: "aa-capability-healthcare-and-medical-index", key: "healthcareAndMedical" },
	{ id: "aa-capability-engineering-index", key: "engineering" },
	{ id: "aa-capability-economics-index", key: "economics" },
] as const;

export const ARTIFICIAL_ANALYSIS_METRIC_KEYS = ["intelligence", "coding", "agentic", "cost"] as const;

/** Unknown imported configurations retain their identifier. */
export function localizedBenchmarkConfiguration(value: string | null | undefined, t: Translator): string {
	const code = value?.toLowerCase() || "default";
	const key = BENCHMARK_CONFIGURATION_KEYS[code];
	return key ? t(key as never) : value ?? "";
}

export function localizedArtificialAnalysisMetric<T extends { key: string; label: string; description: string }>(metric: T, t: Translator): T {
	if (!(ARTIFICIAL_ANALYSIS_METRIC_KEYS as readonly string[]).includes(metric.key)) return metric;
	return {
		...metric,
		label: t(("Catalogue.rankings.benchmarkMetrics." + metric.key) as never),
		description: t(("Catalogue.benchmarks.metricDescriptions." + metric.key) as never),
	};
}
