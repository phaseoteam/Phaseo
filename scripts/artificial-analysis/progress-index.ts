export const PROGRESS_INDEX_ID = "aa-progress-index-v1";
export const PROGRESS_INDEX_URL = "https://artificialanalysis.ai/trends";
// Fixed by the methodology: o3-mini (high) scores 220 and GPT-5.5 (xhigh) 320.
const ANCHORS = [["076f2674-bc4b-4925-be59-50832eb8c090", 220], ["1f054429-397e-4fdb-9e71-67bc92c1735e", 320]] as const;

type TrendsModel = { id?: unknown; name?: unknown; progressIndex?: unknown; score?: unknown };
export type ProgressIndexRow = { sourceId: string; name: string; score: number; modelSlug: string; variant: string | null };

/** A trends row's Progress Index, from `progressIndex` or the older `score` field. An explicit null means unscored, not missing. */
function progressScore(model: TrendsModel | undefined) {
	return model?.progressIndex !== undefined ? model.progressIndex : model?.score;
}

/** Refuse the payload if the scale anchors moved. */
export function progressIndexRows(models: TrendsModel[], owners: Map<string, string>, variants: Map<string, string | null>) {
	const byId = new Map(models.flatMap((model) => typeof model.id === "string" ? [[model.id, model]] : []));
	for (const [id, expected] of ANCHORS) {
		const score = progressScore(byId.get(id));
		if (typeof score !== "number" || Math.abs(score - expected) > 0.01) throw new Error(`Progress Index anchor ${id} is ${String(score)}, expected ${expected}; the trends payload may have changed`);
	}
	const rows: ProgressIndexRow[] = [];
	const scoredIds = new Set<string>();
	for (const model of byId.values()) {
		const score = progressScore(model);
		if (typeof score !== "number" || !Number.isFinite(score)) continue;
		scoredIds.add(model.id as string);
		const modelSlug = owners.get(model.id as string);
		if (modelSlug) rows.push({ sourceId: model.id as string, name: typeof model.name === "string" ? model.name : String(model.id), score, modelSlug, variant: variants.get(model.id as string) ?? null });
	}
	return { rows: rows.sort((a, b) => b.score - a.score), scored: scoredIds.size, scoredIds };
}

/**
 * Active rows whose configuration AA still scores but that no catalogue model owns right now, because of a mapping
 * conflict or an opt-out. They keep their earlier score rather than being retired with the rows AA dropped.
 */
export function unownedProgressResultIds(active: Array<{ result_id: string; result_key: string | null }>, scoredIds: ReadonlySet<string>, owners: ReadonlyMap<string, string>) {
	const marker = `:${PROGRESS_INDEX_ID}:`;
	return active.filter(({ result_key }) => {
		const at = result_key?.lastIndexOf(marker) ?? -1;
		if (!result_key || at < 0) return false;
		const sourceId = result_key.slice(at + marker.length);
		return scoredIds.has(sourceId) && !owners.has(sourceId);
	}).map(({ result_id }) => result_id);
}

/**
 * AA refits every score together, so rows missing from the latest fit are retired rather
 * than mixed with it. A run that would replace less than half the active rows is refused.
 */
export function staleProgressResultIds(activeIds: string[], incomingIds: string[]) {
	if (activeIds.length && incomingIds.length < activeIds.length / 2) throw new Error(`Progress Index sync matched ${incomingIds.length} rows against ${activeIds.length} active; refusing to retire them`);
	const incoming = new Set(incomingIds);
	return activeIds.filter((id) => !incoming.has(id));
}
