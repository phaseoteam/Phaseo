import { capabilityIndexes } from "../../apps/web-api/src/benchmarks/capabilityIndexes";
import { reasoningVariant, type SourceModel } from "./core";

export const capabilityMethodology = "https://artificialanalysis.ai/methodology/capability-indexes";

export function capabilityBoards(models: SourceModel[], owners: ReadonlyMap<string, string>) {
	// Older responses have no capability fields at all. A partial schema is unsafe to publish.
	if (!models.some(({ evaluations }) => evaluations && capabilityIndexes.some(({ field }) => Object.hasOwn(evaluations, field)))) return [];
	return capabilityIndexes.map(({ id, field, name }) => {
		const scored = models.flatMap((source) => {
			if (source.evaluations === null) return [];
			const score = source.evaluations[field];
			if (score === null) return [];
			if (typeof score !== "number" || !Number.isFinite(score)) throw new Error(`Invalid ${field} for ${source.id}.`);
			return [{ source, score }];
		}).sort((a, b) => b.score - a.score || a.source.id.localeCompare(b.source.id));
		let rank = 0;
		const rows = scored.flatMap(({ source, score }, index) => {
			if (index === 0 || scored[index - 1].score !== score) rank = index + 1;
			const model_slug = owners.get(source.id);
			if (!model_slug) return [];
			return [{
				model_slug, benchmark_id: id, score: String(score), score_numeric: score, rank,
				variant: reasoningVariant(source), is_self_reported: false,
				result_key: `${model_slug}:${id}:${source.id}`,
				other_info: `${source.name}; Artificial Analysis ID ${source.id}; ${field}`,
				source_link: `https://artificialanalysis.ai/models/${source.slug}`,
			}];
		});
		return { id, name, field, total: scored.length, rows };
	});
}

export function supersededCapabilityIds(
	active: Array<{ result_id: string; result_key: string | null; model_slug: string }>,
	board: ReturnType<typeof capabilityBoards>[number],
	owners: ReadonlyMap<string, string>,
) {
	const incoming = new Set(board.rows.map((row) => row.result_key));
	return active.flatMap(({ result_id, result_key, model_slug }) => {
		const prefix = `${model_slug}:${board.id}:`;
		if (!result_key?.startsWith(prefix) || incoming.has(result_key)) return [];
		// Only a known owner can replace a configuration or withdraw a now-null score.
		return owners.has(result_key.slice(prefix.length)) ? [result_id] : [];
	});
}
