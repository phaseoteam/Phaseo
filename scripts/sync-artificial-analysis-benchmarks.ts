import { capabilityBoards, capabilityMethodology, supersededCapabilityIds } from "./artificial-analysis/capability-indexes";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { loadEnvFile } from "node:process";
import { createAdminClient } from "../apps/web/src/utils/supabase/admin";
import { METRICS, scoredMetrics, benchmarkId, databaseModelMappings, fetchModels, matchModelsWithConflicts, mergeResults, metricValue, methodologyVersionFromHtml, resultsForConfigurations, type CatalogModel, type MappingConfig } from "./artificial-analysis/core";
import { warnAboutConflicts, warnAboutMissingMappings } from "./benchmark-source-ids";

type AdminClient = ReturnType<typeof createAdminClient>;

/** `{ source_id }` when the source is registered in v2_benchmark_sources, else nothing, so a missing registry row can't fail the write. */
async function registeredSource(db: AdminClient, sourceId: string): Promise<{ source_id?: string }> {
	const { data, error } = await db.from("v2_benchmark_sources").select("source_id").eq("source_id", sourceId).maybeSingle();
	if (error) throw error;
	if (!data) console.warn(`Benchmark source ${sourceId} is not registered yet; the boards keep their current source.`);
	return data ? { source_id: sourceId } : {};
}

/** The registered benchmark source for Artificial Analysis (v2_benchmark_sources), shared with its evaluations scraper. */
const ARTIFICIAL_ANALYSIS_SOURCE_ID = "artificial-analysis";

for (const file of ["apps/web/.env.local", ".env.local", ".env"]) {
	if (existsSync(resolve(file))) loadEnvFile(resolve(file));
}
function writeJson(file: string, value: unknown) {
	mkdirSync(dirname(file), { recursive: true });
	writeFileSync(file, `${JSON.stringify(value, null, 2)}\n`);
}
function stableUuid(value: string) {
	const hash = createHash("sha256").update(value).digest("hex").slice(0, 32).split("");
	hash[12] = "4";
	hash[16] = ((Number.parseInt(hash[16], 16) & 0x3) | 0x8).toString(16);
	const s = hash.join("");
	return `${s.slice(0, 8)}-${s.slice(8, 12)}-${s.slice(12, 16)}-${s.slice(16, 20)}-${s.slice(20)}`;
}

async function publishCapabilities(db: AdminClient, boards: ReturnType<typeof capabilityBoards>, owners: Map<string, string>, updated_at: string, tag: { source_id?: string }) {
	for (const board of boards) {
		const active: Array<{ result_id: string; result_key: string | null; model_slug: string }> = [];
		for (let offset = 0; ; offset += 500) {
			const { data, error } = await db.from("v2_benchmark_results").select("result_id,result_key,model_slug,updated_at")
				.eq("benchmark_id", board.id).is("effective_to", null).order("result_id").range(offset, offset + 499);
			if (error) throw error;
			if (data?.some((row) => Date.parse(row.updated_at) > Date.parse(updated_at))) throw new Error("Newer capability results already published for " + board.id);
			active.push(...(data ?? []));
			if ((data ?? []).length < 500) break;
		}
		const stale = supersededCapabilityIds(active, board, owners);
		const { error } = await db.from("v2_benchmarks").upsert({
			benchmark_id: board.id, name: board.name, category: "general", ascending_order: true,
			benchmark_type: "numerical", link: capabilityMethodology, total_models: board.total, ...tag, updated_at,
		}, { onConflict: "benchmark_id" });
		if (error) throw error;
		const results = board.rows.map((row, occur_idx) => ({
			...row, result_id: stableUuid("benchmark-result:" + row.result_key), occur_idx, effective_to: null, updated_at,
		}));
		for (let i = 0; i < results.length; i += 250) {
			const { error } = await db.from("v2_benchmark_results").upsert(results.slice(i, i + 250), { onConflict: "result_id" });
			if (error) throw error;
		}
		for (let i = 0; i < stale.length; i += 100) {
			const { error } = await db.from("v2_benchmark_results").update({ effective_to: updated_at, updated_at })
				.eq("benchmark_id", board.id).is("effective_to", null).in("result_id", stale.slice(i, i + 100));
			if (error) throw error;
		}
	}
}

async function main() {
	const apiKey = process.env.ARTIFICIAL_ANALYSIS_API_KEY?.trim();
	if (!apiKey) throw new Error("Set ARTIFICIAL_ANALYSIS_API_KEY in .env.local, .env, apps/web/.env.local or the environment.");
	const write = process.argv.includes("--write");
	const syncDb = true;
	const creators = JSON.parse(readFileSync(resolve("scripts/artificial-analysis/creators.json"), "utf8")) as MappingConfig["creators"];
	if (!creators || Object.values(creators).some((id) => typeof id !== "string" || !id)) throw new Error("Invalid Artificial Analysis creator mappings.");
	const entries: Array<{ file: string | null; model: CatalogModel }> = [];
	const db = syncDb ? createAdminClient() : null;
	const dbIds = new Set<string>();
	if (db) {
		for (let offset = 0; ; offset += 500) {
			const { data, error } = await db.from("v2_models").select("model_slug,name,lab_slug,metadata").order("model_slug").range(offset, offset + 499);
			if (error) throw error;
			for (const row of data ?? []) {
				dbIds.add(row.model_slug);
				if (!entries.some((entry) => entry.model.model_id === row.model_slug)) entries.push({ file: null, model: { model_id: row.model_slug, name: row.name, organisation_id: row.lab_slug, metadata: row.metadata } });
			}
			if ((data ?? []).length < 500) break;
		}
	}
	const config: MappingConfig = { models: databaseModelMappings(entries.map((entry) => entry.model)), creators };
	const updated_at = new Date().toISOString();
	const source = await fetchModels(apiKey);
	const versionResponse = await fetch("https://artificialanalysis.ai/data-api/docs", { signal: AbortSignal.timeout(30_000) });
	if (!versionResponse.ok) throw new Error(`Artificial Analysis version documentation returned ${versionResponse.status}; no data was written.`);
	const methodologyVersion = methodologyVersionFromHtml(await versionResponse.text(), source.version);
	const { matches, conflicts, missingMappings } = matchModelsWithConflicts(entries.map((entry) => entry.model), source.models, config);
	const plan = entries.map((entry, index) => ({ ...entry, match: matches[index] }));
	const owners = new Map(plan.flatMap((entry) => (entry.match.sources ?? []).map((source) => [source.id, entry.model.model_id] as const)));
	const boards = capabilityBoards(source.models, owners);
	const capabilities = boards.map(({ id, total, rows }) => ({ id, scored: total, matched: rows.length, unmatched: total - rows.length }));
	for (const board of capabilities) console.log(`${board.id}: ${board.matched}/${board.scored} scored configurations matched.`);
	const report = { capabilities, version: source.version, methodologyVersion, conflicts, missingMappings, sourceModels: source.models.length,
		matched: plan.filter((entry) => entry.match.status === "matched").length,
		models: plan.map((entry) => ({ model_id: entry.model.model_id, status: entry.match.status, source_id: entry.match.source?.id, source_name: entry.match.source?.name, sources: (entry.match.sources ?? []).map(({ id, name, slug }) => ({ id, name, slug })), candidates: entry.match.candidates.map(({ id, name, slug }) => ({ id, name, slug })) })),
		unmappedSources: source.models.filter((model) => !plan.some((entry) => entry.match.sources?.some((match) => match.id === model.id))).map(({ id, name, slug }) => ({ id, name, slug })),
	};
	const reportArg = process.argv.find((arg) => arg.startsWith("--report="));
	if (reportArg) writeJson(resolve(reportArg.slice("--report=".length)), report);
	warnAboutConflicts(conflicts, "Artificial Analysis");
	warnAboutMissingMappings(missingMappings, "Artificial Analysis", "artificial_analysis");
	console.log(`Artificial Analysis v${methodologyVersion} (API v${source.version}): ${report.matched}/${entries.length} Phaseo models matched; ${source.models.length} source models.`);
	for (const status of ["ambiguous", "unmatched", "excluded"]) console.log(`${status}: ${plan.filter((entry) => entry.match.status === status).length}`);
	if (!report.matched) throw new Error("No models matched; no benchmark data was written.");
	if (!write) { console.log("Dry run complete. Use --write to update the database catalog."); return; }
	const activeBenchmarkIds = METRICS.map((metric) => benchmarkId(metric, source.version));
	const scored = scoredMetrics(source.version);
	const metadata = METRICS.map((metric) => ({ benchmark_id: benchmarkId(metric, source.version), benchmark_name: metric.name, category: metric.field === "total_cost" ? "cost" : metric.field === "artificial_analysis_coding_index" ? "coding" : metric.field === "artificial_analysis_agentic_index" ? "agentic" : "general", ascending_order: metric.higherBetter, type: "numerical", link: "https://artificialanalysis.ai/data-api/docs", total_models: scored.includes(metric) ? source.models.filter((model) => metricValue(model, metric) !== null).length : 0 }));
	// Metadata is published to the database below, never to the retired JSON source.
	for (const entry of plan) {
		// Retain unmatched models' previous results and provenance until explicitly mapped.
		if (!entry.match.source) continue;
		entry.model.benchmarks = mergeResults(entry.model, resultsForConfigurations(entry.match.sources ?? [entry.match.source], source.version, source.models, updated_at, methodologyVersion), source.version);

	}
	if (!db) return;
	const results = plan.flatMap((entry) => {
		if (!entry.match.source || !dbIds.has(entry.model.model_id)) return [];
		const rows = (entry.model.benchmarks ?? []).flatMap((result, index) => {
			if (!activeBenchmarkIds.includes(String(result.benchmark_id))) return [];
			const sourceId = String(result.other_info).match(/Artificial Analysis ID ([^;]+)/)?.[1];
			if (!sourceId) throw new Error(`Missing Artificial Analysis source ID for ${entry.model.model_id}/${result.benchmark_id}.`);
			const result_key = `${entry.model.model_id}:${result.benchmark_id}:${sourceId}`;
			return [{ result_id: stableUuid(`benchmark-result:${result_key}`), model_slug: entry.model.model_id, benchmark_id: result.benchmark_id, score: String(result.score), score_numeric: result.score, is_self_reported: false, other_info: result.other_info, source_link: result.source_link, rank: result.rank, occur_idx: index, variant: result.variant ?? null, result_key, effective_to: null, updated_at }];
		});
		return rows;
	});
	const snapshot = {
		snapshot_id: stableUuid(`aa-snapshot:${methodologyVersion}:${updated_at}`),
		major_version: Math.floor(source.version), methodology_version: methodologyVersion, fetched_at: updated_at,
		benchmarks: metadata.map(({ benchmark_name, type, ...rest }) => ({ ...rest, name: benchmark_name, benchmark_type: type })),
		results,
		model_slugs: plan.filter((entry) => entry.match.source && dbIds.has(entry.model.model_id)).map((entry) => entry.model.model_id),
		source_owners: Object.fromEntries(owners),
	};
	const { error } = await db.rpc("publish_artificial_analysis_snapshot", { p_snapshot: snapshot });
	if (error) throw error;
	// Tag the index boards with the Artificial Analysis source so they sit with its evaluations on model and benchmark
	// pages. The snapshot function leaves source_id alone, so a new major version arrives untagged.
	const tag = await registeredSource(db, ARTIFICIAL_ANALYSIS_SOURCE_ID);
	if (tag.source_id) {
		const { error: tagError } = await db.from("v2_benchmarks").update(tag).in("benchmark_id", activeBenchmarkIds).is("source_id", null);
		if (tagError) throw tagError;
	}

	await publishCapabilities(db, boards, owners, updated_at, tag);
	console.log("Synchronized matched database models. Public caches expire under their normal TTLs.");
}
main().catch((error) => { console.error(error instanceof Error ? error.message : error); process.exitCode = 1; });
