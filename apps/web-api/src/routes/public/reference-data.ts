import { fetchRelatedPlans, sharedSubscriptionCatalogue } from "@/models/subscriptions";
import { profileLinks, publicClaims, reportedDatacenters, publicPrivacyEvidence } from "./provider-trust";
import { Hono } from "hono";
import { PUBLIC_LIVE_DATA_CACHE } from "@/cache/publicLiveData";
import { sharedPayload } from "@/cache/sharedPayload";
import { getDataClient } from "@/data/supabase";
import type { Env } from "@/env";
import { withPublicCache, type PublicCachePolicy } from "@/http/cache";
import { fetchModelsPageCatalogue } from "@/models/page-catalogue";
import { AA_METRICS, ARTIFICIAL_ANALYSIS_ID, artificialAnalysisCatalogue, fetchArtificialAnalysisCoverage } from "@/benchmarks/artificial-analysis-catalogue";
import { mapDirectoryRows } from "@/benchmarks/reader";

/** Result columns the benchmark page reads; scraped results carry effort, harness, interval, cost and timing. */
const BENCHMARK_RESULT_COLUMNS = "result_id,model_slug,score,score_numeric,is_self_reported,other_info,source_link,created_at,updated_at,rank,variant,result_key,source_id,source_model_label,effort,harness,config,ci_low,ci_high,cost_usd,duration_seconds,output_tokens,observed_on";

/** Statuses that keep a model off public pages; mirrors catalog_model_is_public in the database. */
const NON_PUBLIC_MODEL_STATUSES = new Set(["disabled", "not_ready", "coming_soon", "testing", "draft", "pending"]);

/**
 * Whether a model may appear on public pages: not hidden, not in a pre-release status, released, and not
 * served through a stealth route. The service-role client bypasses row security, so readers apply it here.
 */
function isPublicCatalogueModel(model: { hidden?: boolean | null; status?: string | null; released_at?: string | null }, stealth: boolean, now = Date.now()): boolean {
	if (model.hidden !== false || stealth) return false;
	if (model.status && NON_PUBLIC_MODEL_STATUSES.has(model.status)) return false;
	if (model.released_at) {
		const released = new Date(model.released_at).getTime();
		if (Number.isFinite(released) && released > now) return false;
	}
	return true;
}

function finiteOrNull(value: unknown): number | null {
	if (value == null || value === "") return null;
	const parsed = typeof value === "number" ? value : Number(value);
	return Number.isFinite(parsed) ? parsed : null;
}

const REFERENCE_CACHE: PublicCachePolicy = {
	edgeTtlSeconds: 24 * 60 * 60,
	staleWhileRevalidateSeconds: 7 * 24 * 60 * 60,
	cacheTags: ["web-api-reference-data"],
};

function policy(tag: string): PublicCachePolicy {
	return { ...REFERENCE_CACHE, cacheTags: [...(REFERENCE_CACHE.cacheTags ?? []), tag] };
}

/**
 * Benchmark pages are crawled ~16k times a day across ~2,000 benchmarks, and each page reads
 * ~120 kB of results plus its models. One shared copy per benchmark, well inside the page's own
 * edge lifetime (24 h; 15 minutes for Artificial Analysis).
 */
const BENCHMARK_PAGE_SHARE_TTL_SECONDS = 6 * 60 * 60;
const ARTIFICIAL_ANALYSIS_PAGE_SHARE_TTL_SECONDS = 15 * 60;

export const publicReferenceDataRouter = new Hono<{ Bindings: Env }>();

publicReferenceDataRouter.get("/benchmarks/artificial-analysis/data", async (c) => {
	const integer = (value: string | undefined, fallback: number, min: number, max: number) => value === undefined ? fallback : /^\d+$/.test(value) && Number(value) >= min && Number(value) <= max ? Number(value) : null;
	const limit = integer(c.req.query("limit"), 50, 1, 200);
	const offset = integer(c.req.query("offset"), 0, 0, 10000);
	const major = integer(c.req.query("version"), 0, 1, 999);
	const model = c.req.query("model");
	if (limit === null || offset === null || major === null || (model !== undefined && (!model || model.length > 200))) return c.json({ error: "invalid_aa_data_selection" }, 400);
	try {
		const { data, error } = await getDataClient(c.env).rpc("get_artificial_analysis_public_models", { p_model_slug: model ?? null, p_major: major || null, p_limit: limit, p_offset: offset });
		if (error) {
			console.error("[web-api/reference] AA public data failed", error);
			return c.json({ error: "aa_data_unavailable" }, 503);
		}
		if (!data) return c.json({ error: "aa_data_not_found" }, 404);
		return withPublicCache(c.json(data), { edgeTtlSeconds: 300, cacheTags: ["web-api-reference-data", "artificial-analysis-public-data"] });
	} catch (error) {
		console.error("[web-api/reference] AA public data failed", error);
		return c.json({ error: "aa_data_unavailable" }, 503);
	}
});

function notFound(c: { json: (value: unknown, status: number) => Response }, resource: string) {
	return c.json({ error: `${resource}_not_found` }, 404);
}

function countryName(iso: string) {
	try {
		return new Intl.DisplayNames(["en"], { type: "region" }).of(iso) ?? iso;
	} catch {
		return iso;
	}
}

function metadata(value: unknown): Record<string, unknown> {
	return value && typeof value === "object" && !Array.isArray(value)
		? value as Record<string, unknown>
		: {};
}

function labOrganisation(row: Record<string, unknown>) {
	const details = metadata(row.metadata);
	return {
		organisation_id: row.lab_slug,
		name: row.name ?? null,
		country_code: row.country_code ?? null,
		subdivision_code: row.subdivision_code ?? null,
		colour: details.colour ?? null,
		display_name: details.display_name ?? row.name ?? null,
		logo: details.logo ?? null,
		logo_url: details.logo_url ?? null,
	};
}

async function getCountrySummaries(env: Env) {
	const client = getDataClient(env);
	const [organisationsResult, catalogue] = await Promise.all([
		client.from("v2_labs").select("lab_slug,name,country_code,subdivision_code,metadata"),
		fetchModelsPageCatalogue(env, {}, "v2"),
	]);
	if (organisationsResult.error) throw organisationsResult.error;

	const modelsByOrganisation = new Map<string, Array<Record<string, unknown>>>();
	for (const model of catalogue.models) {
		const organisationId = String(model.organisation_id ?? "").trim();
		if (!organisationId) continue;
		const models = modelsByOrganisation.get(organisationId) ?? [];
		models.push({
			...model,
			organisation_id: organisationId,
		});
		modelsByOrganisation.set(organisationId, models);
	}

	const countries = new Map<string, Array<Record<string, unknown>>>();
	for (const organisation of organisationsResult.data ?? []) {
		const iso = String(organisation.country_code ?? "").trim().toUpperCase();
		if (!iso) continue;
		const mappedOrganisation = labOrganisation(organisation);
		const organisationId = String(mappedOrganisation.organisation_id ?? "");
		const models = [...(modelsByOrganisation.get(organisationId) ?? [])]
			.sort((left, right) => Number(right.primary_timestamp ?? 0) - Number(left.primary_timestamp ?? 0))
			.map((model) => ({
				...model,
				organisation_name: mappedOrganisation.name ?? null,
				organisation_colour: mappedOrganisation.colour ?? null,
				organisation: {
					name: mappedOrganisation.name ?? null,
					colour: mappedOrganisation.colour ?? null,
				},
			}));
		const organisations = countries.get(iso) ?? [];
		organisations.push({
			organisation_id: organisationId,
			organisation_name: mappedOrganisation.name ?? null,
			colour: mappedOrganisation.colour ?? null,
			models,
			modelCount: models.length,
			latestModel: models[0] ?? null,
		});
		countries.set(iso, organisations);
	}

	return Array.from(countries.entries())
		.map(([iso, organisations]) => {
			const sortedOrganisations = [...organisations].sort((left, right) => Number(right.modelCount) - Number(left.modelCount));
			const models = sortedOrganisations.flatMap((organisation) => organisation.models as Array<Record<string, unknown>>)
				.sort((left, right) => Number(right.primary_timestamp ?? 0) - Number(left.primary_timestamp ?? 0));
			return {
				iso,
				countryName: countryName(iso),
				totalOrganisations: sortedOrganisations.length,
				totalModels: models.length,
				recentModels: models.slice(0, 4),
				latestModel: models[0] ?? null,
				organisations: sortedOrganisations,
			};
		})
		.sort((left, right) => right.totalModels - left.totalModels);
}

async function getCountryListSummaries(env: Env) {
	return (await getCountrySummaries(env)).map(({ iso, countryName, totalOrganisations, totalModels }) => ({ iso, countryName, totalOrganisations, totalModels }));
}

publicReferenceDataRouter.get("/organisations", async (c) => {
	try {
		const { data, error } = await getDataClient(c.env)
			.from("v2_labs")
			.select("lab_slug,name,country_code,subdivision_code,metadata")
			.order("name", { ascending: true });
		if (error) throw error;
		const organisations = (data ?? []).map((row) => {
			const organisation = labOrganisation(row);
			return {
				organisation_id: organisation.organisation_id,
				organisation_name: organisation.name,
				country_code: organisation.country_code,
				subdivision_code: organisation.subdivision_code,
				colour: organisation.colour,
			};
		});
		return withPublicCache(c.json({ organisations }), policy("web-api-organisations"));
	} catch (error) {
		console.error("[web-api/reference] organisations failed", error);
		return c.json({ error: "organisations_unavailable" }, 503);
	}
});

publicReferenceDataRouter.get("/benchmarks", async (c) => {
	try {
		const sorted = c.req.query("sort") === "coverage";
		const client = getDataClient(c.env);
		let query = client.from("v2_benchmarks").select("benchmark_id,name,total_models");
		query = sorted
			? query.order("total_models", { ascending: false, nullsFirst: false }).order("name", { ascending: true })
			: query.order("name", { ascending: true });
		const { data, error } = await query;
		if (error) throw error;
		const catalogue = artificialAnalysisCatalogue(data ?? [], await fetchArtificialAnalysisCoverage(client, data ?? []));
		const benchmarks = catalogue.entries.map((row) => ({
			benchmark_id: row.benchmark_id,
			benchmark_name: row.name ?? "",
			total_models: row.total_models ?? 0,
			...("metrics" in row ? { metrics: row.metrics } : {}),
		})).sort((a, b) => sorted ? b.total_models - a.total_models || a.benchmark_name.localeCompare(b.benchmark_name) : a.benchmark_name.localeCompare(b.benchmark_name));
		return withPublicCache(c.json({ benchmarks }), { ...policy("web-api-benchmarks"), ...PUBLIC_LIVE_DATA_CACHE });
	} catch (error) {
		console.error("[web-api/reference] benchmarks failed", error);
		return c.json({ error: "benchmarks_unavailable" }, 503);
	}
});

/** The database API's row cap; the directory is read in pages of this size. */
const DIRECTORY_PAGE_SIZE = 1_000;

/** Every benchmark with public results, aggregated in the database for the benchmarks index. */
publicReferenceDataRouter.get("/benchmark-directory", async (c) => {
	try {
		// The API returns at most a thousand rows per request, and there are more boards than that, so read it in pages.
		const client = getDataClient(c.env);
		const rows: Array<Record<string, unknown>> = [];
		for (let from = 0; ; from += DIRECTORY_PAGE_SIZE) {
			const { data, error } = await client.rpc("get_benchmark_directory").order("benchmark_id").range(from, from + DIRECTORY_PAGE_SIZE - 1);
			if (error) throw error;
			const page = (data ?? []) as Array<Record<string, unknown>>;
			rows.push(...page);
			if (page.length < DIRECTORY_PAGE_SIZE) break;
		}
		const benchmarks = mapDirectoryRows(rows);
		return withPublicCache(c.json({ benchmarks }), { ...policy("web-api-benchmarks"), ...PUBLIC_LIVE_DATA_CACHE });
	} catch (error) {
		console.error("[web-api/reference] benchmark directory failed", error);
		return c.json({ error: "benchmark_directory_unavailable" }, 503);
	}
});

publicReferenceDataRouter.get("/benchmarks/:benchmarkId", async (c) => {
	const benchmarkId = c.req.param("benchmarkId");
	try {
		const client = getDataClient(c.env);
		let resolvedId = benchmarkId;
		let suite;
		if (benchmarkId === ARTIFICIAL_ANALYSIS_ID) {
			const version = c.req.query("version");
			const metricKey = c.req.query("metric") ?? "intelligence";
			const metric = AA_METRICS.find((item) => item.key === metricKey);
			if (!metric || (version !== undefined && !/^[1-9]\d{0,2}$/.test(version))) return notFound(c, "benchmark");
			const { data, error } = await client.from("v2_benchmarks").select("benchmark_id,name,total_models").like("benchmark_id", "aa-%");
			if (error) throw error;
			if (version !== undefined && !(data ?? []).some((row) => row.benchmark_id === `aa-intelligence-index-v${version}`)) return notFound(c, "benchmark");
			const catalogue = artificialAnalysisCatalogue(data ?? [], await fetchArtificialAnalysisCoverage(client, data ?? []));
			const selectedVersion = version === undefined ? catalogue.currentVersion : Number(version);
			if (selectedVersion === null || !catalogue.versions.includes(selectedVersion)) return notFound(c, "benchmark");
			const selectedMetric = catalogue.metrics(selectedVersion).find((item) => item.key === metric.key && item.total_models > 0);
			resolvedId = selectedMetric?.id ?? `aa-intelligence-index-v${selectedVersion}`;
			suite = { id: ARTIFICIAL_ANALYSIS_ID, name: "Artificial Analysis", current_version: catalogue.currentVersion, selected_version: selectedVersion, versions: catalogue.versions, metrics: catalogue.metrics(selectedVersion), other_evaluations: catalogue.otherEvaluations };
		}
		const physicalMajor = resolvedId.match(/^aa-(?:intelligence|coding|agentic)-index(?:-cost)?-v([1-9][0-9]*)$/)?.[1];
		const comparisonMetrics = suite?.metrics ?? (physicalMajor ? AA_METRICS.map((metric) => ({
			...metric, id: `${metric.prefix}-v${physicalMajor}`, total_models: null,
		})) : null);
		const fetchResults = async () => {
			if (comparisonMetrics) {
				// One MVCC snapshot for all four measures. Nested rows avoid a combined
				// PostgREST row cap truncating a later metric in the comparison.
				const { data, error } = await client.from("v2_benchmarks")
					.select(`benchmark_id,results:v2_benchmark_results(${BENCHMARK_RESULT_COLUMNS})`)
					.in("benchmark_id", comparisonMetrics.map((metric) => metric.id))
					.or(`effective_to.is.null,effective_to.gt.${new Date().toISOString()}`, { referencedTable: "results" });
				return { error, data: (data ?? []).flatMap((row) => row.results.map((result) => ({ ...result, benchmark_id: row.benchmark_id }))) };
			}
			return client.from("v2_benchmark_results")
				.select(`benchmark_id,${BENCHMARK_RESULT_COLUMNS}`)
				.or(`effective_to.is.null,effective_to.gt.${new Date().toISOString()}`)
				.eq("benchmark_id", resolvedId)
				.order("rank", { ascending: true, nullsFirst: false });
		};
		const page = await sharedPayload(`benchmark-page/v1/${encodeURIComponent(resolvedId)}/${(comparisonMetrics ?? []).map((metric) => encodeURIComponent(metric.id)).join(",")}`,
			comparisonMetrics ? ARTIFICIAL_ANALYSIS_PAGE_SHARE_TTL_SECONDS : BENCHMARK_PAGE_SHARE_TTL_SECONDS, async () => {
			const [benchmarkResult, resultsResult] = await Promise.all([
				client.from("v2_benchmarks")
					.select("benchmark_id,name,category,ascending_order,total_models,link,benchmark_type,source_id,description,unit")
					.eq("benchmark_id", resolvedId)
					.maybeSingle(),
				fetchResults(),
			]);
			if (benchmarkResult.error) throw benchmarkResult.error;
			if (resultsResult.error) throw resultsResult.error;
			const data = benchmarkResult.data;
			if (!data) return null;
			const sourceIds = [...new Set([data.source_id, ...(resultsResult.data ?? []).map((row) => row.source_id)].filter((id): id is string => typeof id === "string" && id.length > 0))];
			const sourcesResult = sourceIds.length > 0
				? await client.from("v2_benchmark_sources").select("source_id,name,publisher,url,attribution,last_success_at").in("source_id", sourceIds)
				: { data: [], error: null };
			if (sourcesResult.error) throw sourcesResult.error;
			return { benchmark: data, results: resultsResult.data ?? [], sources: sourcesResult.data ?? [] };
		});
		if (!page) return notFound(c, "benchmark");
		const data = page.benchmark;
		const resultsResult = { data: page.results };
		const sourcesResult = { data: page.sources };
		// Which models may be shown (hidden, stealth) is always read live, never from the shared copy.
		const modelSlugs = [...new Set(resultsResult.data.map((row) => row.model_slug).filter(Boolean))];
		const [modelsResult, stealthResult] = await Promise.all([
			modelSlugs.length > 0
				? client.from("v2_models")
					.select("model_slug,name,released_at,announced_at,lab_slug,hidden,status,lab:v2_labs!v2_models_lab_slug_fkey(lab_slug,name,metadata)")
					.in("model_slug", modelSlugs)
				: Promise.resolve({ data: [], error: null }),
			modelSlugs.length > 0
				? client.from("v2_model_provider_routes").select("model_slug").eq("is_stealth", true).in("model_slug", modelSlugs)
				: Promise.resolve({ data: [], error: null }),
		]);
		if (modelsResult.error) throw modelsResult.error;
		if (stealthResult.error) throw stealthResult.error;
		const stealthSlugs = new Set(((stealthResult.data ?? []) as Array<{ model_slug: string }>).map((route) => route.model_slug));
		const sources = ((sourcesResult.data ?? []) as Array<Record<string, unknown>>).map((source) => ({
			id: String(source.source_id),
			name: String(source.name ?? source.source_id),
			publisher: typeof source.publisher === "string" ? source.publisher : null,
			url: typeof source.url === "string" ? source.url : null,
			attribution: typeof source.attribution === "string" ? source.attribution : null,
			last_success_at: typeof source.last_success_at === "string" ? source.last_success_at : null,
		}));
		const modelsBySlug = new Map((modelsResult.data ?? []).map((model) => [model.model_slug, model]));
		const results = (resultsResult.data ?? []).flatMap((result) => {
			const model = modelsBySlug.get(result.model_slug);
			if (!model || !isPublicCatalogueModel(model, stealthSlugs.has(model.model_slug))) return [];
			const labRow = Array.isArray(model.lab) ? model.lab[0] : model.lab;
			const organisation = labRow ? labOrganisation(labRow) : null;
			return [{
				id: result.result_id,
				benchmark_id: result.benchmark_id,
				variant: result.variant ?? null,
				result_key: result.result_key ?? null,
				model_id: result.model_slug,
				score: result.score,
				is_self_reported: Boolean(result.is_self_reported),
				other_info: result.other_info ?? null,
				source_link: result.source_link ?? null,
				created_at: result.created_at ?? null,
				updated_at: result.updated_at ?? null,
				rank: result.rank ?? null,
				score_numeric: finiteOrNull(result.score_numeric),
				source_id: result.source_id ?? null,
				source_model_label: result.source_model_label ?? null,
				effort: result.effort ?? null,
				harness: result.harness ?? null,
				config: result.config ?? null,
				ci_low: finiteOrNull(result.ci_low),
				ci_high: finiteOrNull(result.ci_high),
				cost_usd: finiteOrNull(result.cost_usd),
				duration_seconds: finiteOrNull(result.duration_seconds),
				output_tokens: finiteOrNull(result.output_tokens),
				observed_on: result.observed_on ?? null,
				model: {
					model_id: model.model_slug,
					name: model.name ?? null,
					release_date: model.released_at ?? null,
					announcement_date: model.announced_at ?? null,
					organisation,
				},
			}];
		});

		return withPublicCache(c.json({
			benchmark: {
				...(suite ? { suite } : {}),
				...(comparisonMetrics ? { comparison_benchmarks: comparisonMetrics.map((metric) => ({
					id: metric.id, name: `Artificial Analysis ${metric.label}`, category: data.category ?? null,
					ascending_order: metric.key !== "cost", total_models: metric.total_models, link: data.link ?? null,
					results: results.filter((result) => result.benchmark_id === metric.id),
				})) } : {}),
				id: data.benchmark_id,
				name: data.name ?? null,
				category: data.category ?? null,
				ascending_order:
					typeof data.ascending_order === "boolean" ? data.ascending_order : null,
				total_models: data.total_models ?? null,
				link: data.link ?? null,
				type: data.benchmark_type ?? null,
				source_id: data.source_id ?? null,
				description: data.description ?? null,
				unit: data.unit ?? null,
				sources,
				results: results.filter((result) => result.benchmark_id === resolvedId),
			},
		}), benchmarkId === ARTIFICIAL_ANALYSIS_ID
			? { ...PUBLIC_LIVE_DATA_CACHE, cacheTags: ["web-api-reference-data", "web-api-benchmarks", "web-api-benchmark-artificial-analysis", ...(suite?.metrics.map((metric) => `web-api-benchmark-${metric.id}`) ?? [])] }
			: policy(`web-api-benchmark-${encodeURIComponent(benchmarkId).replace(/%/g, "")}`));
	} catch (error) {
		console.error("[web-api/reference] benchmark failed", { benchmarkId, error });
		return c.json({ error: "benchmark_unavailable" }, 503);
	}
});

/**
 * Stable provider identity data. Live availability, traffic, and latency stay
 * in separate telemetry resources so this list can retain a long cache TTL.
 */
publicReferenceDataRouter.get("/api-providers/:providerId/header", async (c) => {
	const providerId = c.req.param("providerId").trim();
	if (["inception", "inceptron", "nextbit"].includes(providerId.toLowerCase())) return notFound(c, "api_provider");
	try {
		const { data, error } = await getDataClient(c.env).from("v2_providers")
			.select("provider_slug,name,country_code,subdivision_code,status,metadata,default_execution_regions,default_data_regions,data_policy_tier,prompt_training_policy,data_retention_days,zero_data_retention")
			.eq("provider_slug", providerId).maybeSingle();
		if (error) throw error;
		if (!data) return notFound(c, "api_provider");
		const retirement = ["deprecated", "disabled"].includes(data.status) ? data.metadata?.retirement : null;
		const successorId = typeof retirement?.successor_provider_slug === "string" && /^[a-z0-9][a-z0-9._-]*$/.test(retirement.successor_provider_slug)
			? retirement.successor_provider_slug : null;
		return withPublicCache(c.json({ provider: {
			api_provider_id: data.provider_slug,
			coming_soon: data.status === "not_ready" && data.metadata?.directory_listing === true,
			links: profileLinks(data.metadata ?? {}),
			privacy_evidence: publicPrivacyEvidence(data.metadata?.privacy_evidence),
			data_policy_tier: data.data_policy_tier ?? null,
			reported_datacenters: reportedDatacenters(data.metadata?.verified_datacenters),
			default_execution_regions: data.default_execution_regions ?? [],
			default_data_regions: data.default_data_regions ?? [],
			prompt_training_policy: data.prompt_training_policy ?? null,
			data_retention_days: data.data_retention_days ?? null,
			zero_data_retention: data.status === "not_ready" && !data.zero_data_retention ? null : data.zero_data_retention ?? null,
			formats: Array.isArray(data.metadata?.api_formats)
				? [...new Set(data.metadata.api_formats.filter((value: unknown) => typeof value === "string" && /^[a-z0-9._-]{1,80}$/i.test(value)))]
				: [],
			claims: publicClaims(data.metadata?.trust_claims),
			api_provider_name: data.name,
			country_code: data.country_code,
			subdivision_code: data.subdivision_code,
			retirement_notice: typeof retirement?.message === "string" ? retirement.message : null,
			successor_provider_id: successorId,
			successor_provider_name: successorId && typeof retirement?.successor_name === "string" ? retirement.successor_name : null,
		} }), { ...policy(`web-api-provider-${encodeURIComponent(providerId).replace(/%/g, "")}`), ...PUBLIC_LIVE_DATA_CACHE });
	} catch (error) {
		console.error("[web-api/reference] provider header failed", { providerId, error });
		return c.json({ error: "provider_unavailable" }, 503);
	}
});

publicReferenceDataRouter.get("/sources", async (c) => {
	try {
		const { data, error } = await getDataClient(c.env)
			.from("v2_providers")
			.select("provider_slug,name,country_code,subdivision_code")
			.order("name", { ascending: true });
		if (error) throw error;
		const sources = (data ?? [])
			.map((row) => ({
				api_provider_id: row.provider_slug,
				api_provider_name: row.name ?? "",
				country_code: row.country_code ?? null,
				subdivision_code: row.subdivision_code ?? null,
			}))
			.filter((source) => Boolean(source.api_provider_id));
		return withPublicCache(c.json({ sources }), { ...policy("web-api-sources"), ...PUBLIC_LIVE_DATA_CACHE });
	} catch (error) {
		console.error("[web-api/reference] sources failed", error);
		return c.json({ error: "sources_unavailable" }, 503);
	}
});

publicReferenceDataRouter.get("/families", async (c) => {
	try {
		const { data, error } = await getDataClient(c.env)
			.from("v2_model_families")
			.select("family_id:family_slug,family_name:name,organisation_id:lab_slug,created_at,organisation:v2_labs(name)")
			.order("created_at", { ascending: false });
		if (error) throw error;
		const families = (data ?? []).map((row) => {
			const organisation = Array.isArray(row.organisation)
				? row.organisation[0]
				: row.organisation;
			const organisationId = row.organisation_id ?? String(row.family_id ?? "").split("/")[0] ?? "";
			return {
				family_id: row.family_id,
				family_name: row.family_name ?? row.family_id,
				organisation_id: organisationId,
				organisation_name: organisation?.name ?? organisationId,
				created_at: row.created_at ?? null,
			};
		});
		return withPublicCache(c.json({ families }), policy("web-api-families"));
	} catch (error) {
		console.error("[web-api/reference] families failed", error);
		return c.json({ error: "families_unavailable" }, 503);
	}
});

publicReferenceDataRouter.get("/families/:familyId", async (c) => {
	const familyId = c.req.param("familyId");
	try {
		const client = getDataClient(c.env);
		const { data, error } = await client
			.from("v2_model_families")
			.select("family_id:family_slug,family_name:name")
			.eq("family_slug", familyId)
			.maybeSingle();
		if (error) throw error;
		if (!data) return notFound(c, "family");
		const modelsResult = await client.from("v2_models")
			.select("model_slug,name,lab_slug,status,released_at,announced_at,lab:v2_labs!v2_models_lab_slug_fkey(lab_slug,name,country_code,metadata)")
			.eq("family_slug", familyId)
			.eq("hidden", false)
			.order("released_at", { ascending: false, nullsFirst: false });
		if (modelsResult.error) throw modelsResult.error;
		const models = (modelsResult.data ?? [])
			.map((model) => {
				const lab = Array.isArray(model.lab) ? model.lab[0] ?? null : model.lab ?? null;
				return {
				model_id: model.model_slug,
				name: model.name,
				organisation_id: model.lab_slug,
				status: model.status ?? null,
				release_date: model.released_at ?? null,
				announcement_date: model.announced_at ?? null,
				organisation: lab ? labOrganisation(lab) : null,
				};
			});
		return withPublicCache(c.json({ family_id: data.family_id, family_name: data.family_name, models }), policy(`web-api-family-${encodeURIComponent(familyId).replace(/%/g, "")}`));
	} catch (error) {
		console.error("[web-api/reference] family failed", { familyId, error });
		return c.json({ error: "family_unavailable" }, 503);
	}
});

publicReferenceDataRouter.get("/subscription-plans", async (c) => {
	try {
		const subscriptionPlans = await sharedSubscriptionCatalogue(c.env);
		return withPublicCache(c.json({ subscription_plans: subscriptionPlans }), policy("web-api-subscription-plans"));
	} catch (error) {
		console.error("[web-api/reference] subscription plans failed", error);
		return c.json({ error: "subscription_plans_unavailable" }, 503);
	}
});

publicReferenceDataRouter.get("/subscription-plans/:planId", async (c) => {
	const planId = c.req.param("planId");
	try {
		const client = getDataClient(c.env);
		const [plan] = await sharedSubscriptionCatalogue(c.env, planId);
		if (!plan) return notFound(c, "subscription_plan");
		const related_plans = await fetchRelatedPlans(client, plan);
		return withPublicCache(c.json({ subscription_plan: { ...plan, related_plans } }), policy(`web-api-subscription-plan-${encodeURIComponent(planId).replace(/%/g, "")}`));
	} catch (error) {
		console.error("[web-api/reference] subscription plan failed", { planId, error });
		return c.json({ error: "subscription_plan_unavailable" }, 503);
	}
});

publicReferenceDataRouter.get("/countries", async (c) => {
	try {
		return withPublicCache(c.json({ countries: await getCountryListSummaries(c.env) }), policy("web-api-countries"));
	} catch (error) {
		console.error("[web-api/reference] countries failed", error);
		return c.json({ error: "countries_unavailable" }, 503);
	}
});

publicReferenceDataRouter.get("/countries/:iso", async (c) => {
	const iso = c.req.param("iso").trim().toUpperCase();
	try {
		const country = (await getCountrySummaries(c.env)).find((entry) => entry.iso === iso);
		if (!country) return notFound(c, "country");
		return withPublicCache(c.json({ country }), policy(`web-api-country-${iso}`));
	} catch (error) {
		console.error("[web-api/reference] country failed", { iso, error });
		return c.json({ error: "country_unavailable" }, 503);
	}
});
