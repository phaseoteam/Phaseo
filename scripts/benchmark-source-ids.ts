export type BenchmarkSource = "artificial_analysis" | "epoch_ai";

// Missing means automatic matching; null explicitly disables this source.
export function benchmarkSourceId(metadata: unknown, source: BenchmarkSource, modelId: string): string | null | undefined {
	if (metadata === null || metadata === undefined) return undefined;
	if (typeof metadata !== "object" || Array.isArray(metadata)) throw new Error(`Invalid model metadata for ${modelId}.`);
	const ids = (metadata as Record<string, unknown>).external_ids;
	if (ids === undefined) return undefined;
	if (!ids || typeof ids !== "object" || Array.isArray(ids)) throw new Error(`Invalid external_ids for ${modelId}.`);
	if (!Object.hasOwn(ids, source)) return undefined;
	const value = (ids as Record<string, unknown>)[source];
	if (value === null) return null;
	if (typeof value !== "string" || !value.trim() || value !== value.trim()) throw new Error(`Invalid ${source} ID for ${modelId}.`);
	if (source === "artificial_analysis" && !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value)) throw new Error(`Invalid Artificial Analysis UUID for ${modelId}.`);
	return value;
}

// Two catalogue models pinned to one source ID. The sync skips both and keeps their earlier scores rather than failing.
export type MappingConflict = { sourceId: string; models: string[] };

export function conflictMessages(conflicts: MappingConflict[], label: string) {
	return conflicts.map(({ sourceId, models }) => `${label} source ${sourceId} is pinned to ${models.join(" and ")}; skipped them and kept their earlier scores. Give each its own ID or set one to null.`);
}

// A model pinned to a source ID the source no longer lists. The sync skips it and keeps its earlier scores.
export type MissingMapping = { model_id: string; sourceId: string };

function warn(messages: string[]) {
	for (const message of messages) console.warn(process.env.GITHUB_ACTIONS === "true" ? `::warning::${message}` : message);
}

/** Prints each conflict, as a warning annotation when running in GitHub Actions so it shows on the run summary. */
export function warnAboutConflicts(conflicts: MappingConflict[], label: string) {
	warn(conflictMessages(conflicts, label));
}

/** Same for pins to source IDs that no longer exist. */
export function warnAboutMissingMappings(missing: MissingMapping[], label: string, field: string) {
	warn(missing.map(({ model_id, sourceId }) => `${label} mapping for ${model_id} refers to missing source ID ${sourceId}; kept its existing scores. Set ${field} to null or a current ID.`));
}
