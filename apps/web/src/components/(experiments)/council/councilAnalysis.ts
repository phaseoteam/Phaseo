// Parses and checks the structured analysis JSON a Council synthesis model returns.
import type { CouncilAnalysis } from "./councilTypes";

export function parseAnalysis(
	raw: string,
	invalidAnalysisMessage = "Analysis returned non-JSON output.",
): CouncilAnalysis {
	const empty: CouncilAnalysis = {
		agreement: [],
		key_differences: [],
		partial_coverage: [],
		unique_insights: [],
		blind_spots: [],
	};
	const trimmed = raw.trim();
	if (!trimmed) return empty;
	const tryParse = (value: string) => {
		try {
			return JSON.parse(value) as Record<string, unknown>;
		} catch {
			return null;
		}
	};
	const parsed =
		tryParse(trimmed) ??
		(() => {
			const first = trimmed.indexOf("{");
			const last = trimmed.lastIndexOf("}");
			if (first >= 0 && last > first) return tryParse(trimmed.slice(first, last + 1));
			return null;
		})();
	if (!parsed) return { ...empty, blind_spots: [invalidAnalysisMessage] };

	const getArrayField = (keys: string[]): unknown[] => {
		for (const key of keys) {
			const value = parsed[key];
			if (Array.isArray(value)) return value;
		}
		return [];
	};

	const agreement = getArrayField(["agreement", "consensus"])
		.map((item) => {
			if (typeof item === "string") {
				const point = cleanText(item);
				if (!point) return null;
				return { point, supporting_models: [], confidence: null };
			}
			if (!item || typeof item !== "object") return null;
			const candidate = item as Record<string, unknown>;
			const point = cleanText(
				candidate.point ?? candidate.summary ?? candidate.text ?? candidate.agreement,
			);
			const supporting_models = Array.isArray(candidate.supporting_models)
				? candidate.supporting_models
						.map((model) => cleanText(model))
						.filter(Boolean)
				: Array.isArray(candidate.models)
					? candidate.models.map((model) => cleanText(model)).filter(Boolean)
					: [];
			const confidence = isConfidence(candidate.confidence) ? candidate.confidence : null;
			if (!point && supporting_models.length === 0 && !confidence) return null;
			return { point, supporting_models, confidence };
		})
		.filter(
			(item): item is CouncilAnalysis["agreement"][number] => item !== null,
		);

	const key_differences = getArrayField(["key_differences", "differences", "contradictions"])
		.map((item) => {
			if (typeof item === "string") {
				const topic = cleanText(item);
				if (!topic) return null;
				return { topic, stances: [], material: true };
			}
			if (!item || typeof item !== "object") return null;
			const candidate = item as Record<string, unknown>;
			const topic = cleanText(candidate.topic ?? candidate.point ?? candidate.difference);
			const stances = Array.isArray(candidate.stances)
				? candidate.stances
						.map((stance) => {
							if (typeof stance === "string") {
								const text = cleanText(stance);
								return text ? { model: "", stance: text } : null;
							}
							if (!stance || typeof stance !== "object") return null;
							const stanceRow = stance as Record<string, unknown>;
							const model = cleanText(stanceRow.model ?? stanceRow.source);
							const stanceText = cleanText(stanceRow.stance ?? stanceRow.position ?? stanceRow.text);
							if (!model && !stanceText) return null;
							return { model, stance: stanceText };
						})
						.filter(
							(stance): stance is CouncilAnalysis["key_differences"][number]["stances"][number] =>
								stance !== null,
						)
				: [];
			const material = typeof candidate.material === "boolean" ? candidate.material : true;
			if (!topic && stances.length === 0) return null;
			return { topic, stances, material };
		})
		.filter(
			(item): item is CouncilAnalysis["key_differences"][number] => item !== null,
		);

	const partial_coverage = getArrayField(["partial_coverage", "coverage_gaps", "partials"])
		.map((item) => {
			if (typeof item === "string") {
				const point = cleanText(item);
				if (!point) return null;
				return { models: [], point };
			}
			if (!item || typeof item !== "object") return null;
			const candidate = item as Record<string, unknown>;
			const point = cleanText(candidate.point ?? candidate.gap ?? candidate.text);
			const models = Array.isArray(candidate.models)
				? candidate.models.map((model) => cleanText(model)).filter(Boolean)
				: [];
			if (!point && models.length === 0) return null;
			return { models, point };
		})
		.filter(
			(item): item is CouncilAnalysis["partial_coverage"][number] => item !== null,
		);

	const unique_insights = getArrayField(["unique_insights", "insights"])
		.map((item) => {
			if (typeof item === "string") {
				const insight = cleanText(item);
				if (!insight) return null;
				return { model: "", insight };
			}
			if (!item || typeof item !== "object") return null;
			const candidate = item as Record<string, unknown>;
			const model = cleanText(candidate.model ?? candidate.source);
			const insight = cleanText(candidate.insight ?? candidate.point ?? candidate.text);
			if (!model && !insight) return null;
			return { model, insight };
		})
		.filter(
			(item): item is CouncilAnalysis["unique_insights"][number] => item !== null,
		);

	const blind_spots = getArrayField(["blind_spots", "blindspots", "gaps"])
		.map((item) => {
			if (typeof item === "string") return cleanText(item);
			if (!item || typeof item !== "object") return "";
			const candidate = item as Record<string, unknown>;
			return cleanText(candidate.point ?? candidate.text ?? candidate.blind_spot);
		})
		.filter(Boolean);

	return {
		agreement,
		key_differences,
		partial_coverage,
		unique_insights,
		blind_spots,
	};
}

export function cleanText(value: unknown): string {
	return typeof value === "string" ? value.trim() : "";
}

export function isConfidence(value: unknown): value is "low" | "medium" | "high" {
	return value === "low" || value === "medium" || value === "high";
}

export function hasAnalysisContent(analysis: CouncilAnalysis): boolean {
	return (
		analysis.agreement.length > 0 ||
		analysis.key_differences.length > 0 ||
		analysis.partial_coverage.length > 0 ||
		analysis.unique_insights.length > 0 ||
		analysis.blind_spots.length > 0
	);
}
