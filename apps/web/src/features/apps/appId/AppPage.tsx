import { Suspense, type ReactNode } from "react";
import { Skeleton } from "@/components/ui/skeleton";
import type { PageMetadata } from "@/lib/seo/metadataTypes";
import { getTranslations } from "@/i18n/server";
import { Activity, BarChart3 } from "lucide-react";
import AppUsageChart from "@/components/(data)/apps/AppUsageChart";
import AppDetailShell from "@/components/(data)/apps/AppDetailShell";
import { ModelLeaderboard } from "@/components/(rankings)/ModelLeaderboard";
import {
	Card,
	CardDescription,
	CardHeader,
	CardTitle,
} from "@/components/ui/card";
import type { AppUsageRow } from "@/lib/fetchers/apps/types";
import { fetchFrontendAppDetails } from "@/lib/fetchers/frontend/fetchPublicCatalog";
import { useParams } from "@tanstack/react-router";
import type { RouteMetadataInput } from "@/lib/start/metadata";
import { useSuspenseQuery } from "@tanstack/react-query";
import { useTranslations } from "@/i18n/react";
import {
	appDetailsQuery,
	appProviderModelMappingsQuery,
	appUsageQuery,
	modelLeaderboardMetaQuery,
} from "./page.queries";
import { buildMetadata } from "@/lib/seo";
import { permanentRedirect } from "@/lib/navigation";
import {
	getPublicAppPath,
	getPublicAppRouteSegment,
} from "@/lib/apps/publicAppPath";

function toNumber(value: unknown): number {
	const parsed = Number(value);
	return Number.isFinite(parsed) ? parsed : 0;
}

function getRowTokens(row: AppUsageRow): number {
	const totalTokens = toNumber(row.usage?.total_tokens);
	if (totalTokens > 0) return totalTokens;

	const inputTokens = toNumber(
		row.usage?.input_text_tokens ?? row.usage?.input_tokens,
	);
	const outputTokens = toNumber(
		row.usage?.output_text_tokens ?? row.usage?.output_tokens,
	);
	return inputTokens + outputTokens;
}

function isSuccessful(row: AppUsageRow): boolean {
	return row.success !== false;
}

function isKnownModelId(value: string): boolean {
	const normalized = value.trim().toLowerCase();
	return normalized !== "" && normalized !== "unknown" && normalized !== "other";
}

function getModelLookupVariants(modelId: string): string[] {
	const trimmed = modelId.trim();
	if (!trimmed) return [];

	const variants = new Set<string>([trimmed]);
	const base = trimmed.split(":")[0];
	if (base) {
		variants.add(base);
		variants.add(base.replace(/\./g, "-"));
	}

	if (trimmed.includes("/")) {
		const withoutOrg = trimmed.split("/")[1];
		if (withoutOrg) {
			variants.add(withoutOrg);
			const withoutOrgBase = withoutOrg.split(":")[0];
			if (withoutOrgBase) {
				variants.add(withoutOrgBase);
				variants.add(withoutOrgBase.replace(/\./g, "-"));
			}
		}
	}

	return Array.from(variants).filter(Boolean);
}

export async function getAppMetadata({ params }: RouteMetadataInput): Promise<PageMetadata> {
	const { appId } = params;
	const t = await getTranslations("Product.appsDetail");
	const app = await fetchFrontendAppDetails(appId);
	const path = app ? getPublicAppPath(app.title, app.slug) : `/apps/${encodeURIComponent(appId)}`;

	if (!app) {
		return buildMetadata({
			title: t("overviewTitle"),
			description: t("overviewDescription"),
			path,
		});
	}

	return buildMetadata({
		title: t("metadataAppTitle", { name: app.title }),
		description: t("metadataAppDescription", { name: app.title }),
		path,
		imagePath:
			typeof app.image_url === "string" && app.image_url.startsWith("/")
				? app.image_url
				: undefined,
		keywords: [
			app.title,
			`${app.title} ${t("aiAppKeyword")}`,
			t("appAnalyticsKeyword"),
			t("appProfileKeyword"),
		],
	});
}

export default function AppPage() {
	const { appId } = useParams({ from: "/{-$locale}/_dashboard/apps/$appId/" });
	const t = useTranslations("Product.appsDetail");
	const { data: app } = useSuspenseQuery(appDetailsQuery(appId));

	if (!app) {
		return (
			<div className="container mx-auto py-8">
				<Card>
					<CardHeader>
						<CardTitle>{t("notFound")}</CardTitle>
						<CardDescription>
							{t("notFoundDescription")}
						</CardDescription>
					</CardHeader>
				</Card>
			</div>
		);
	}

	// Non-canonical app ids are redirected (308) by the route loader before rendering.
	const canonicalAppId = app.slug?.trim() || getPublicAppRouteSegment(app.title);
	if (canonicalAppId !== appId) {
		permanentRedirect(getPublicAppPath(app.title, app.slug));
	}

	return (
		<AppDetailShell
			appId={canonicalAppId}
			app={app}
			tocItems={[
				{ id: "usage", label: t("usageOverTime") },
				{ id: "model-leaderboard", label: t("modelLeaderboard") },
			]}
		>
			<Suspense
				key={app.id}
				fallback={
					<AppUsageSections
						chart={<Skeleton className="h-[420px] w-full" />}
						leaderboard={<Skeleton className="h-64 w-full" />}
					/>
				}
			>
				<AppDetailContent appId={app.id} />
			</Suspense>
		</AppDetailShell>
	);
}

function AppDetailContent({ appId }: { appId: string }) {
	const t = useTranslations("Product.appsDetail");
	const { data: rows4w } = useSuspenseQuery(appUsageQuery(appId, "4w"));
	const successful4w = rows4w.filter(isSuccessful);

	const rawModelIds = Array.from(
		new Set(
			successful4w
				.map((row) => row.model_id?.trim())
				.filter((value): value is string => Boolean(value && isKnownModelId(value))),
		),
	);
	const providerIds = Array.from(
		new Set(
			successful4w
				.map((row) => row.provider?.trim())
				.filter((value): value is string => Boolean(value)),
		),
	);
	const apiLookupIds = Array.from(
		new Set(rawModelIds.flatMap((id) => getModelLookupVariants(id))),
	).sort((a, b) => a.localeCompare(b));
	const normalizedProviderIds = Array.from(new Set(providerIds)).sort((a, b) =>
		a.localeCompare(b),
	);

	const providerToCanonicalByKey = new Map<string, string>();
	const canonicalByApi = new Map<string, Set<string>>();

	const { data: providerModels } = useSuspenseQuery(
		appProviderModelMappingsQuery(appId, apiLookupIds, normalizedProviderIds),
	);
	if (apiLookupIds.length > 0) {
		for (const row of providerModels ?? []) {
			const providerId = row.provider_id?.trim();
			const apiModelId = row.api_model_id?.trim();
			const canonicalModelId = row.model_id?.trim();
			if (!providerId || !apiModelId || !canonicalModelId) continue;

			providerToCanonicalByKey.set(
				`${providerId}:${apiModelId}`,
				canonicalModelId,
			);

			const current = canonicalByApi.get(apiModelId) ?? new Set<string>();
			current.add(canonicalModelId);
			canonicalByApi.set(apiModelId, current);
		}
	}

	const candidateModelIds = new Set<string>(rawModelIds);
	for (const canonicalId of providerToCanonicalByKey.values()) {
		candidateModelIds.add(canonicalId);
	}
	for (const ids of canonicalByApi.values()) {
		for (const canonicalId of ids) {
			candidateModelIds.add(canonicalId);
		}
	}

	const { data: modelMetaById } = useSuspenseQuery(
		modelLeaderboardMetaQuery(Array.from(candidateModelIds)),
	);
	const hasMeta = (modelId: string) =>
		Boolean(modelMetaById[modelId]?.name || modelMetaById[modelId]?.model_id);

	const resolveRowModelId = (row: AppUsageRow): string | null => {
		const rawModelId = row.model_id?.trim() ?? "";
		if (!isKnownModelId(rawModelId)) return null;

		if (hasMeta(rawModelId)) return rawModelId;

		const providerId = row.provider?.trim() ?? "";
		const variants = getModelLookupVariants(rawModelId);

		for (const apiModelId of variants) {
			if (!apiModelId) continue;
			if (providerId) {
				const providerSpecific = providerToCanonicalByKey.get(
					`${providerId}:${apiModelId}`,
				);
				if (providerSpecific && hasMeta(providerSpecific)) {
					return providerSpecific;
				}
			}

			const globalMatches = canonicalByApi.get(apiModelId);
			if (globalMatches && globalMatches.size === 1) {
				const only = Array.from(globalMatches)[0];
				if (hasMeta(only)) return only;
			}
		}

		return null;
	};

	const resolvedRows = successful4w
		.map((row) => {
			const resolvedModelId = resolveRowModelId(row);
			if (!resolvedModelId) return null;
			return {
				...row,
				model_id: resolvedModelId,
			};
		})
		.filter((row): row is AppUsageRow => Boolean(row));

	const modelUsage = Array.from(
		resolvedRows.reduce(
			(map, row) => {
				const modelId = row.model_id?.trim() || "unknown";
				const entry = map.get(modelId) ?? { modelId, tokens: 0 };
				entry.tokens += getRowTokens(row);
				map.set(modelId, entry);
				return map;
			},
			new Map<string, { modelId: string; tokens: number }>(),
		).values(),
	).sort((a, b) => b.tokens - a.tokens);

	const allModelIds = Array.from(new Set(modelUsage.map((entry) => entry.modelId)))
		.filter((modelId) => isKnownModelId(modelId) && hasMeta(modelId));

	const modelLabels = Object.fromEntries(
		allModelIds.map((modelId) => [
			modelId,
			modelMetaById[modelId]?.name ?? modelId,
		]),
	);
	const modelColours = Object.fromEntries(
		allModelIds.map((modelId) => [
			modelId,
			modelMetaById[modelId]?.organisation_colour ?? null,
		]),
	);

	const leaderboardEntries = modelUsage
		.filter((entry) => allModelIds.includes(entry.modelId))
		.slice(0, 20)
		.map((entry, index) => {
			const meta = modelMetaById[entry.modelId] ?? null;
			return {
				key: `${entry.modelId}:${index}`,
				model_id: entry.modelId,
				model_name: meta?.name ?? entry.modelId,
				provider_id: null,
				organisation_id: meta?.organisation_id ?? null,
				organisation_name: meta?.organisation_name ?? null,
				organisation_colour: meta?.organisation_colour ?? null,
				tokens: entry.tokens,
				rank: index + 1,
				prev_rank: index + 1,
				trend: "same" as const,
			};
		});

	return (
		<AppUsageSections
			chart={
				<AppUsageChart
					rows={resolvedRows}
					windowLabel={t("lastFourWeeks")}
					modelLabels={modelLabels}
					modelColours={modelColours}
				/>
			}
			leaderboard={
				<ModelLeaderboard
					dataByRange={{ month: leaderboardEntries }}
					defaultRange="month"
					showRangeControls={false}
				/>
			}
		/>
	);
}

function AppUsageSections({ chart, leaderboard }: { chart: ReactNode; leaderboard: ReactNode }) {
	const t = useTranslations("Product.appsDetail");
	return (
		<div className="space-y-10">
			<section id="usage" className="scroll-mt-36 space-y-3">
				<div className="flex items-center gap-2">
					<Activity className="h-5 w-5 text-muted-foreground" />
					<h2 className="text-xl font-semibold leading-8">{t("usageOverTime")}</h2>
				</div>
				{chart}
			</section>

			<section id="model-leaderboard" className="scroll-mt-36 space-y-3">
				<div className="flex items-center gap-2">
					<BarChart3 className="h-5 w-5 text-muted-foreground" />
					<h2 className="text-xl font-semibold leading-8">{t("modelLeaderboard")}</h2>
				</div>
				<p className="text-sm text-muted-foreground">
					{t("leaderboardDescription")}
				</p>
				{leaderboard}
			</section>
		</div>
	);
}
