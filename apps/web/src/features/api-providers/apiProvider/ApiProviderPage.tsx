import APIProviderDetailShell from "@/components/(data)/api-providers/APIProviderDetailShell";
import ProviderTokenUsageChart from "@/components/(data)/api-providers/Gateway/ProviderTokenUsageChart";
import PerformanceCards from "@/components/(data)/api-providers/Gateway/PerformanceCards";
import { Suspense } from "react";
import { useParams } from "@tanstack/react-router";
import type { RouteMetadataInput } from "@/lib/start/metadata";
import { fetchFrontendAPIProviderHeader } from "@/lib/fetchers/frontend/fetchPublicCatalog";
import ProviderModelsClient from "./models/ProviderModelsClient";
import type { PageMetadata } from "@/lib/seo/metadataTypes";
import { absoluteUrl } from "@/lib/seo";
import { JsonLdScript } from "@/components/seo/JsonLdScript";
import { Callout } from "@/components/ui/callout";
import { notFound } from "@/lib/navigation";
import { getLocale, getTranslations } from "@/i18n/server";
import { buildLocalizedPageMetadata } from "@/lib/auth/localized-metadata";
import type { PublicLocale } from "@/i18n/routing";
import { fetchServerProviderCatalogPreviews } from "@/lib/fetchers/internal/fetchServerProviderCatalogPreviews";
import type { AccountQueryScope } from "@/lib/query/queryKeys";
import { useSuspenseQueries, useSuspenseQuery } from "@tanstack/react-query";
import { useTranslations } from "@/i18n/react";
import { apiProviderModelsQuery, apiProviderPageDataQuery } from "./page.functions";
import type { APIProviderHeader } from "@/lib/fetchers/api-providers/types";

async function fetchProviderMeta(apiProviderId: string) {
	try {
		return await fetchFrontendAPIProviderHeader(apiProviderId);
	} catch (error) {
		// eslint-disable-next-line no-console
		console.warn("[seo] failed to load api provider metadata", {
			apiProviderId,
			error,
		});
		return null;
	}
}

export async function getApiProviderMetadata({ params }: RouteMetadataInput): Promise<PageMetadata> {
	const { apiProvider } = params;
	const locale = await getLocale();
	const [header, privatePreviews] = await Promise.all([
		fetchProviderMeta(apiProvider),
		fetchServerProviderCatalogPreviews(apiProvider),
	]);
	if (!header && !privatePreviews.length) notFound();
	const imagePath = `/og/api-providers/${apiProvider}`;
	const t = await getTranslations({
		locale,
		namespace: "Catalogue.providers",
	});
	const providerName = header?.api_provider_name ?? privatePreviews[0]?.provider_name ?? t("unknown");
	const description = `${providerName} — ${t("performanceDescription")}`;

	return buildLocalizedPageMetadata({
		locale: locale as PublicLocale,
		title: `${providerName} API`,
		description,
		pathname: `/api-providers/${apiProvider}`,
		keywords: [
			providerName,
			`${providerName} API`,
			`${providerName} performance`,
			"AI API provider",
			"API latency metrics",
			"gateway analytics",
			"Phaseo",
		],
		imagePath,
		imageAlt: `${providerName} — ${t("performance")}`,
		robots: !header ? { index: false, follow: false } : undefined,
		openGraph: {
			type: "website",
		},
	});
}

export default function ApiProviderPage() {
	const { apiProvider } = useParams({ from: "/{-$locale}/_dashboard/api-providers/$apiProvider/" });
	const { data: pageData } = useSuspenseQuery(apiProviderPageDataQuery(apiProvider));
	const { publicHeader, initialProviderPreviews, accountQueryScope } = pageData;
	// Only previews need the model count to decide whether to show performance.
	// Public pages can stream the prefetched list in its own boundary below.
	const previewQueries = publicHeader ? [] : [apiProviderModelsQuery(apiProvider)];
	const [previewModels] = useSuspenseQueries({ queries: previewQueries });
	const header: APIProviderHeader | null = publicHeader ?? (initialProviderPreviews[0]
		? {
			api_provider_id: apiProvider,
			api_provider_name: initialProviderPreviews[0].provider_name,
			country_code: "",
			subdivision_code: null,
		}
		: null);
	// Unknown providers 404 in the route loader before rendering.
	if (!header) notFound();
	const t = useTranslations("Catalogue.providers");
	const tNav = useTranslations("Common.nav");
	const isPreviewOnlyProvider = !publicHeader && initialProviderPreviews.length > 0 && previewModels?.data.length === 0;
	const providerTocItems = isPreviewOnlyProvider || header.coming_soon
		? [{ id: "models", label: t("models") }]
		: [{ id: "performance", label: t("performance") }, { id: "token-usage", label: t("tokenUsage") }, { id: "top-models", label: t("topModels") }, { id: "top-apps", label: t("topApps") }, { id: "models", label: t("models") }];

	// Generate structured data for the provider page.
	const generateStructuredData = () => {
		if (!header) return null;

		const providerName = header.api_provider_name || t("unknown");

		// Organization Schema
		const organizationSchema = {
			"@context": "https://schema.org",
			"@type": "Organization",
			"name": providerName,
			"description": `${providerName} — ${t("performanceDescription")}`,
		};

		// Breadcrumb Schema
		const breadcrumbSchema = {
			"@context": "https://schema.org",
			"@type": "BreadcrumbList",
			"itemListElement": [
				{
					"@type": "ListItem",
					"position": 1,
					"name": tNav("home"),
					"item": absoluteUrl("/"),
				},
				{
					"@type": "ListItem",
					"position": 2,
					"name": tNav("providers"),
					"item": absoluteUrl("/api-providers"),
				},
				{
					"@type": "ListItem",
					"position": 3,
					"name": providerName,
					"item": absoluteUrl(`/api-providers/${apiProvider}`),
				},
			],
		};

		return { organizationSchema, breadcrumbSchema };
	};

	const structuredData = generateStructuredData();

	return (
		<>
			{structuredData && (
				<>
					<JsonLdScript id="provider-org-schema" data={structuredData.organizationSchema} />
					<JsonLdScript id="provider-breadcrumb-schema" data={structuredData.breadcrumbSchema} />
				</>
			)}
			<APIProviderDetailShell apiProviderId={apiProvider} prefetchedHeader={header} tocItems={providerTocItems}>
				<div className="flex flex-col gap-10 w-full">
					{header.coming_soon ? null : isPreviewOnlyProvider ? (
						<Callout tone="info" title={t("internalPreview")}>
							{t("internalPreviewDescription")}
						</Callout>
					) : (
						<>
							<section id="performance" className="scroll-mt-36 space-y-4">
								<div className="space-y-1">
									<h2 className="text-xl font-semibold tracking-tight">{t("performance")}</h2>
									<p className="text-sm text-muted-foreground">{t("performanceDescription")}</p>
								</div>
								<PerformanceCards apiProvider={apiProvider} />
							</section>
							<ProviderTokenUsageChart apiProviderId={apiProvider} />
						</>
					)}

					<section id="models" className="scroll-mt-36 space-y-4 border-t border-border/60 pt-8">
						<div className="space-y-1">
							<h2 className="text-xl font-semibold tracking-tight">{t("models")}</h2>
							<p className="text-sm text-muted-foreground">
								{t("browseModels", { name: header.api_provider_name })}
							</p>
						</div>
						<Suspense fallback={<div className="rounded-xl border p-8 text-sm text-muted-foreground">{t("loadingModels")}</div>}>
							<ProviderModelsWithPreview
								apiProvider={apiProvider}
								initialProviderPreviews={initialProviderPreviews}
								accountQueryScope={accountQueryScope}
							/>
						</Suspense>
					</section>
				</div>
			</APIProviderDetailShell>
		</>
	);
}

function ProviderModelsWithPreview({
	apiProvider,
	initialProviderPreviews,
	accountQueryScope,
}: {
	apiProvider: string;
	initialProviderPreviews: Awaited<ReturnType<typeof fetchServerProviderCatalogPreviews>>;
	accountQueryScope: AccountQueryScope;
}) {
	const { data: models } = useSuspenseQuery(apiProviderModelsQuery(apiProvider));
	return (
		<ProviderModelsClient
			apiProvider={apiProvider}
			models={models}
			initialProviderPreviews={initialProviderPreviews}
			accountQueryScope={accountQueryScope}
		/>
	);
}
