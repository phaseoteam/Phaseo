import {
	getHelpArticleParams,
	getHelpCategoryParams,
} from "@/lib/content/helpCenter";
import { getAnnouncementPosts } from "@/lib/content/announcements";
import { getMigrationPosts } from "@/lib/content/migrations";
import {
	fetchFrontendAPIProviders,
	fetchFrontendBenchmarkDirectory,
	fetchFrontendBenchmarks,
	fetchFrontendCountrySummaries,
	fetchFrontendMarketplacePresets,
	fetchFrontendModels,
	fetchFrontendOrganisations,
	fetchFrontendSubscriptionPlans,
} from "@/lib/fetchers/frontend/fetchPublicCatalog";
import { summarisePublishers } from "@/lib/benchmarks/publishers";
import { SITE_URL } from "@/lib/seo";
import { analyseModelCardIndexability } from "@/lib/seo/modelIndexability";

type ChangeFrequency = "always" | "hourly" | "daily" | "weekly" | "monthly" | "yearly" | "never";

export type SitemapEntry = {
	url: string;
	lastModified?: string | Date;
	changeFrequency?: ChangeFrequency;
	priority?: number;
};

type SitemapItem = {
    url: string;
    lastModified?: string;
    changeFrequency: ChangeFrequency;
    priority: number;
};

type RouteSuffix = {
    suffix: string;
    changeFrequency: ChangeFrequency;
    priority: number;
};

const baseUrl = SITE_URL;

const staticRoutes: Array<{
    path: string;
    changeFrequency: ChangeFrequency;
    priority: number;
}> = [
        { path: "/", changeFrequency: "daily", priority: 1 },
        { path: "/rankings", changeFrequency: "daily", priority: 0.95 },
        { path: "/models", changeFrequency: "weekly", priority: 0.9 },
        { path: "/api-providers", changeFrequency: "weekly", priority: 0.8 },
        { path: "/benchmarks", changeFrequency: "weekly", priority: 0.8 },
        { path: "/benchmarks/publishers", changeFrequency: "weekly", priority: 0.7 },
        { path: "/organisations", changeFrequency: "weekly", priority: 0.75 },
        { path: "/countries", changeFrequency: "weekly", priority: 0.75 },
        { path: "/families", changeFrequency: "weekly", priority: 0.75 },
        { path: "/subscription-plans", changeFrequency: "weekly", priority: 0.75 },
        { path: "/pricing", changeFrequency: "weekly", priority: 0.75 },
        { path: "/methodology", changeFrequency: "monthly", priority: 0.68 },
        { path: "/how-phaseo-calculates-model-pricing", changeFrequency: "monthly", priority: 0.65 },
        { path: "/how-phaseo-measures-latency-throughput", changeFrequency: "monthly", priority: 0.65 },
        { path: "/how-phaseo-normalises-ai-benchmarks", changeFrequency: "monthly", priority: 0.65 },
        { path: "/how-phaseo-tracks-provider-availability", changeFrequency: "monthly", priority: 0.65 },
		{ path: "/faq", changeFrequency: "monthly", priority: 0.6 },
		{ path: "/blog", changeFrequency: "weekly", priority: 0.7 },
		{ path: "/compare", changeFrequency: "weekly", priority: 0.7 },
		{ path: "/compare/openrouter", changeFrequency: "monthly", priority: 0.72 },
		{ path: "/compare/vercel-ai-gateway", changeFrequency: "monthly", priority: 0.7 },
		{ path: "/compare/cloudflare-ai-gateway", changeFrequency: "monthly", priority: 0.7 },
		{ path: "/migrate", changeFrequency: "weekly", priority: 0.7 },
		{ path: "/gateway/marketplace", changeFrequency: "weekly", priority: 0.6 },
        { path: "/contribute", changeFrequency: "monthly", priority: 0.6 },
        { path: "/about", changeFrequency: "monthly", priority: 0.55 },
		{ path: "/trust", changeFrequency: "monthly", priority: 0.55 },
        { path: "/contact", changeFrequency: "monthly", priority: 0.55 },
        { path: "/works-with", changeFrequency: "weekly", priority: 0.6 },
        { path: "/performance", changeFrequency: "monthly", priority: 0.55 },
        { path: "/tools", changeFrequency: "monthly", priority: 0.65 },
        { path: "/tools/json-formatter", changeFrequency: "monthly", priority: 0.55 },
        { path: "/tools/markdown-preview", changeFrequency: "monthly", priority: 0.55 },
        { path: "/tools/pricing-calculator", changeFrequency: "weekly", priority: 0.6 },
        { path: "/tools/content-provenance", changeFrequency: "monthly", priority: 0.6 },
        { path: "/tools/request-builder", changeFrequency: "monthly", priority: 0.55 },
        { path: "/chat", changeFrequency: "weekly", priority: 0.55 },
        { path: "/chat/image", changeFrequency: "weekly", priority: 0.5 },
        { path: "/chat/video", changeFrequency: "weekly", priority: 0.5 },
        { path: "/chat/speech", changeFrequency: "weekly", priority: 0.5 },
        { path: "/chat/moderation", changeFrequency: "weekly", priority: 0.5 },
        { path: "/chat/embeddings", changeFrequency: "weekly", priority: 0.5 },
        { path: "/chat/decisions", changeFrequency: "weekly", priority: 0.5 },
        { path: "/help", changeFrequency: "weekly", priority: 0.6 },
        { path: "/learn", changeFrequency: "weekly", priority: 0.6 },
        { path: "/updates/models", changeFrequency: "weekly", priority: 0.55 },
        { path: "/updates/calendar", changeFrequency: "weekly", priority: 0.55 },
        { path: "/privacy", changeFrequency: "yearly", priority: 0.3 },
        { path: "/terms", changeFrequency: "yearly", priority: 0.3 },
    ];

const PROVIDER_SUFFIXES: RouteSuffix[] = [
	{ suffix: "", changeFrequency: "weekly", priority: 0.75 },
];

const ORGANISATION_SUFFIXES: RouteSuffix[] = [
    { suffix: "", changeFrequency: "weekly", priority: 0.7 },
	{ suffix: "/models", changeFrequency: "weekly", priority: 0.65 },
];

const PLAN_SUFFIXES: RouteSuffix[] = [
    { suffix: "", changeFrequency: "weekly", priority: 0.7 },
];

const BENCHMARK_SUFFIXES: RouteSuffix[] = [
    { suffix: "", changeFrequency: "weekly", priority: 0.7 },
];

const COUNTRY_SUFFIXES: RouteSuffix[] = [
    { suffix: "", changeFrequency: "weekly", priority: 0.65 },
];

const MARKETPLACE_PRESET_SUFFIXES: RouteSuffix[] = [
	{ suffix: "", changeFrequency: "weekly", priority: 0.55 },
];

const MODEL_SUFFIXES: RouteSuffix[] = [
	{ suffix: "", changeFrequency: "weekly", priority: 0.85 },
];

function buildRouteUrl(route: string): string {
    if (route.startsWith("http")) {
        return route;
    }
    return `${baseUrl}${route}`;
}

function createItem(
    route: string,
    changeFrequency: ChangeFrequency,
    priority: number,
    lastModified?: string | null,
): SitemapItem {
    return {
        url: buildRouteUrl(route),
        ...(lastModified ? { lastModified } : {}),
        changeFrequency,
        priority,
    };
}

function normalizeSingleSegmentSlugs(list?: string[], label?: string): string[] {
	const normalized = new Set<string>();
	let dropped = 0;

	(list ?? []).forEach((slug) => {
		if (!slug) {
			return;
		}
		const cleaned = slug.trim().replace(/^\/+|\/+$/g, "");
		if (!cleaned) {
			return;
		}
		if (cleaned.includes("/")) {
			dropped += 1;
			return;
		}
		normalized.add(cleaned);
	});

	if (dropped > 0) {
		console.warn(
			`[sitemap] dropped ${dropped} malformed ${
				label ?? "single segment"
			} slug(s)`,
		);
	}

	return [...normalized].sort();
}

function normalizeModelId(modelId: unknown): string | null {
	const segments = String(modelId ?? "")
		.trim()
		.replace(/^\/+|\/+$/g, "")
		.split("/")
		.filter(Boolean);

	return segments.length === 2 ? segments.join("/") : null;
}

function normalizeModelIds(list?: string[]): string[] {
	const normalized = new Set<string>();
	let dropped = 0;

	for (const modelId of list ?? []) {
		const normalizedModelId = normalizeModelId(modelId);
		if (!normalizedModelId) {
			dropped += 1;
			continue;
		}

		normalized.add(normalizedModelId);
	}

	if (dropped > 0) {
		console.warn(`[sitemap] dropped ${dropped} malformed model id(s)`);
	}

	return [...normalized].sort();
}

function fromSettled<T>(
	result: PromiseSettledResult<T>,
	label: string,
	fallback: T
): T {
	if (result.status === "fulfilled") {
		return result.value;
	}
	console.warn(`[sitemap] failed to load ${label}`, result.reason);
	return fallback;
}

function applySuffixes(
    prefix: string,
    slugs: string[],
    suffixes: RouteSuffix[],
    lastModified?: string | null,
): SitemapItem[] {
    if (!slugs.length) {
        return [];
    }
    const items: SitemapItem[] = [];
    slugs.forEach((slug) => {
        suffixes.forEach((suffix) => {
            const route = suffix.suffix
                ? `${prefix}/${slug}${suffix.suffix}`
                : `${prefix}/${slug}`;
            items.push(
                createItem(route, suffix.changeFrequency, suffix.priority, lastModified),
            );
        });
    });
    return items;
}

function resolveLastModified(
	...candidates: Array<string | null | undefined>
): string | null {
	let latest: string | null = null;
	let latestMs = Number.NEGATIVE_INFINITY;

	for (const candidate of candidates) {
		if (!candidate) continue;
		const parsed = Date.parse(candidate);
		if (!Number.isFinite(parsed) || parsed <= latestMs) continue;
		latestMs = parsed;
		latest = candidate;
	}

	return latest;
}

function applySuffixesWithEntries<T extends { slug: string; lastModified?: string | null }>(
	prefix: string,
	entries: T[],
	suffixes: RouteSuffix[],
): SitemapItem[] {
	if (!entries.length) {
		return [];
	}

	const items: SitemapItem[] = [];
	for (const entry of entries) {
		for (const suffix of suffixes) {
			const route = suffix.suffix
				? `${prefix}/${entry.slug}${suffix.suffix}`
				: `${prefix}/${entry.slug}`;
			items.push(
				createItem(
					route,
					suffix.changeFrequency,
					suffix.priority,
					entry.lastModified,
				),
			);
		}
	}

	return items;
}

// `complete` is false when any source failed and its entries were left out,
// so a partial sitemap is served but never cached.
export async function buildSitemap(): Promise<{ entries: SitemapEntry[]; complete: boolean }> {
	// `lastmod` must describe a content change, not a deployment. Omit it until
	// a route has a reliable source timestamp rather than sending false freshness.
	const staticItems = staticRoutes.map((route) =>
		createItem(route.path, route.changeFrequency, route.priority),
	);

	const [
		apiProvidersResult,
		organisationsResult,
		benchmarksResult,
		plansResult,
		countriesResult,
		marketplacePresetsResult,
		modelsResult,
		helpCategoryResult,
		helpArticleResult,
		blogPostsResult,
		benchmarkDirectoryResult,
	] = await Promise.allSettled([
		fetchFrontendAPIProviders(),
		fetchFrontendOrganisations(),
		fetchFrontendBenchmarks(false),
		fetchFrontendSubscriptionPlans(),
		fetchFrontendCountrySummaries(),
		fetchFrontendMarketplacePresets(),
		// Indexability needs provider/pricing signals from the enriched cards.
		fetchFrontendModels({ unknownProviderCountsWhenIncomplete: true }),
		getHelpCategoryParams(),
		getHelpArticleParams(),
		getAnnouncementPosts(),
		fetchFrontendBenchmarkDirectory(),
	]);

	const providersForSitemap = fromSettled(
		apiProvidersResult,
		"api providers for sitemap",
		[],
	);
	const providerSlugs = normalizeSingleSegmentSlugs(
		providersForSitemap.map((provider) =>
			String(provider.api_provider_id ?? "").trim()
		),
		"api provider",
	);
	const providerEntries = providerSlugs.map((slug) => {
		const source = providersForSitemap.find(
			(provider) => String(provider.api_provider_id ?? "").trim() === slug,
		);
		return {
			slug,
			lastModified: resolveLastModified(source?.last_updated_at),
		};
	});
	const organisationSlugs = normalizeSingleSegmentSlugs(
		fromSettled(organisationsResult, "organisations for sitemap", []).map(
			(organisation) => String(organisation.organisation_id ?? "").trim()
		),
		"organisation",
	);
	const benchmarkSlugs = normalizeSingleSegmentSlugs(
		fromSettled(benchmarksResult, "benchmarks for sitemap", []).map(
			(benchmark) => String(benchmark.benchmark_id ?? "").trim()
		),
		"benchmark",
	);
	const planSlugs = normalizeSingleSegmentSlugs(
		fromSettled(plansResult, "subscription plans for sitemap", []).map(
			(plan) => String(plan.plan_id ?? "").trim()
		),
		"subscription plan",
	);
	const countrySlugs = normalizeSingleSegmentSlugs(
		fromSettled(countriesResult, "countries for sitemap", []).map(
			(country) => String(country.iso ?? "").trim()
		),
		"country",
	);
	const marketplacePresetSlugs = normalizeSingleSegmentSlugs(
		fromSettled(
			marketplacePresetsResult,
			"marketplace presets for sitemap",
			[],
		).map((preset) => String(preset.id ?? "").trim()),
		"marketplace preset",
	);
	const modelsForSitemap = fromSettled(modelsResult, "models for sitemap", []);
	const modelIds = normalizeModelIds(
		modelsForSitemap.map((model) => model.model_id),
	);
	const modelLastModifiedById = new Map<string, string | null>();
	for (const model of modelsForSitemap) {
		const modelId = normalizeModelId(model.model_id);
		if (!modelId) continue;
		modelLastModifiedById.set(
			modelId,
			resolveLastModified(
				modelLastModifiedById.get(modelId),
				model.updated_at,
			),
		);
	}
	const indexableModelIds = new Set(
		modelsForSitemap
			.filter((model) => analyseModelCardIndexability(model).indexable)
			.map((model) => normalizeModelId(model.model_id))
			.filter((modelId): modelId is string => Boolean(modelId)),
	);
	const modelEntries = modelIds
		.filter((slug) => indexableModelIds.has(slug))
		.map((slug) => {
		return {
			slug,
			lastModified: modelLastModifiedById.get(slug) ?? null,
		};
		});
	const dynamicItems = [
		...applySuffixesWithEntries("/models", modelEntries, MODEL_SUFFIXES),
		...applySuffixesWithEntries(
			"/api-providers",
			providerEntries,
			PROVIDER_SUFFIXES,
		),
		...applySuffixes(
			"/organisations",
			organisationSlugs,
			ORGANISATION_SUFFIXES,
		),
		...applySuffixes(
			"/benchmarks",
			benchmarkSlugs,
			BENCHMARK_SUFFIXES,
		),
		...applySuffixes(
			"/subscription-plans",
			planSlugs,
			PLAN_SUFFIXES,
		),
		...applySuffixes(
			"/countries",
			countrySlugs,
			COUNTRY_SUFFIXES,
		),
		...applySuffixes(
			"/gateway/marketplace",
			marketplacePresetSlugs,
			MARKETPLACE_PRESET_SUFFIXES,
		),
	];

	// `/compare/a-vs-b` pages are noindex (see comparePairMetadata), so they are
	// not listed here.

	// Publishers with a dedicated page (Artificial Analysis) are already listed as benchmarks.
	const publisherItems = summarisePublishers(fromSettled(benchmarkDirectoryResult, "benchmark directory for sitemap", []))
		.filter((summary) => summary.href === `/benchmarks/publishers/${summary.slug}`)
		.map((summary) => createItem(summary.href, "weekly", 0.7, resolveLastModified(summary.updatedAt)));

	const migrationItems = getMigrationPosts().map((post) =>
		createItem(
			`/migrate/${post.slug}`,
			"weekly",
			post.slug === "openrouter" ? 0.82 : 0.6,
			post.updatedAt,
		),
	);

	const helpCategoryParams = fromSettled(
		helpCategoryResult,
		"help categories for sitemap",
		[]
	);
	const helpArticleParams = fromSettled(
		helpArticleResult,
		"help articles for sitemap",
		[]
	);
	const helpCategoryItems = helpCategoryParams
		.filter(
			(entry) =>
				entry.category &&
				entry.category !== "__placeholder__",
		)
		.map((entry) =>
			createItem(
				`/help/${entry.category}`,
				"weekly",
				0.55,
			),
		);
	const helpArticleItems = helpArticleParams
		.filter(
			(entry) =>
				entry.category &&
				entry.slug &&
				entry.category !== "__placeholder__" &&
				entry.slug !== "__placeholder__",
		)
		.map((entry) =>
			createItem(
				`/help/${entry.category}/${entry.slug}`,
				"monthly",
				0.5,
			),
		);
	const blogItems = fromSettled(blogPostsResult, "blog posts for sitemap", []).map(
		(post) =>
			createItem(
				`/blog/${post.slug}`,
				"monthly",
				0.6,
				resolveLastModified(post.updatedAt, post.publishedAt),
			),
	);

	const complete = [
		apiProvidersResult, organisationsResult, benchmarksResult, plansResult, countriesResult,
		marketplacePresetsResult, modelsResult, helpCategoryResult, helpArticleResult, blogPostsResult, benchmarkDirectoryResult,
	].every((result) => result.status === "fulfilled") && modelEntries.length > 0 &&
		// Provider counts are unknown when gateway enrichment timed out; serve the
		// sitemap without the provider gate, but do not cache it.
		modelsForSitemap.every((model) => model.gateway_active_provider_count !== undefined);

	return {
		complete,
		entries: [
			...staticItems,
			...helpCategoryItems,
			...helpArticleItems,
			...blogItems,
			...dynamicItems,
			...publisherItems,
			...migrationItems,
		],
	};
}
