import { Suspense, useMemo, useState } from "react";
// Imported directly, not lazily: the models route is already its own chunk, and
// a lazy component always suspends once while server rendering, which would put
// the first cards in a streamed block revealed by script instead of in the HTML.
import ModelsDisplay from "./ModelsDisplay";
import { useQuery, useQueryClient, useSuspenseQuery } from "@tanstack/react-query";
import { useRouter } from "@tanstack/react-router";
import { modelsListCataloguePath, modelsListFirstPaintQuery, modelsListFirstPaintQueryKey } from "@/features/models/page.queries";
import type { ModelsPageData } from "./modelsDisplay.types";
import {
	fetchModelsPageData,
	fetchModelsPageDataV2,
} from "@/lib/query/models";
import { compactModelsPageData, expandModelsPageData } from "@/lib/query/modelsPageCompaction";
import { useRefetchOnResume } from "@/lib/query/refetchOnResume";
import { prefetchFromStream } from "@/lib/web-api/streamPrefetch";
import { ModelsPageSkeleton } from "./ModelsPageSkeleton";
import type { AuthenticatedProviderCatalogPreview } from "@/lib/query/providerCatalogPreviews";
import { WEB_QUERY_POLICIES } from "@/lib/query/policies";
import { fetchModelWeeklyMetrics, fetchFreeRouterUsage, withModelsUsage } from "@/lib/query/modelsUsage";
import {
	ANONYMOUS_ACCOUNT_QUERY_SCOPE,
	hasAuthenticatedAccountQueryScope,
	webQueryKeys,
	type AccountQueryScope,
} from "@/lib/query/queryKeys";

type ModelsPageClientProps = {
	catalogueVersion?: "v1" | "v2";
	title: string;
	initialProviderPreviews?: AuthenticatedProviderCatalogPreview[];
	previewCacheScope?: string;
	accountQueryScope?: AccountQueryScope | null;
};

export default function ModelsPageClient(props: ModelsPageClientProps) {
	return <Suspense fallback={<ModelsPageSkeleton title={props.title} />}>
		<ModelsPageDataClient {...props} />
	</Suspense>;
}

function catalogueQueryOptions({
	catalogueVersion = "v1",
	initialProviderPreviews,
	previewCacheScope = "public",
	scope,
}: ModelsPageClientProps & { scope: AccountQueryScope }) {
	const path = modelsListCataloguePath(catalogueVersion);
	return {
		queryKey: webQueryKeys.account.catalogue({
			scope,
			catalogueVersion,
			previewCacheScope,
		}),
		// The server streams the same compact form into the page HTML.
		queryFn: ({ signal }: { signal: AbortSignal }) =>
			(catalogueVersion === "v2"
				? fetchModelsPageDataV2(path, initialProviderPreviews, {
						signal,
						accountQueryScope: scope,
					})
				: fetchModelsPageData(path, initialProviderPreviews, {
						signal,
						accountQueryScope: scope,
					})).then(compactModelsPageData),
		select: expandModelsPageData,
		...(hasAuthenticatedAccountQueryScope(scope) ? WEB_QUERY_POLICIES.private : WEB_QUERY_POLICIES.public),
		refetchOnWindowFocus: false,
		refetchOnReconnect: false,
	};
}

function ModelsPageDataClient(props: ModelsPageClientProps) {
	const queryClient = useQueryClient();
	const scope = props.accountQueryScope ?? ANONYMOUS_ACCOUNT_QUERY_SCOPE;
	const catalogueVersion = props.catalogueVersion ?? "v1";
	// A server render of the default view streams only its first cards (see the
	// models route loader). Decided once per mount so the hooks stay stable.
	const [firstPaint] = useState(() =>
		queryClient.getQueryState(modelsListFirstPaintQueryKey(catalogueVersion, scope)) !== undefined
		&& queryClient.getQueryData(catalogueQueryOptions({ ...props, scope }).queryKey) === undefined,
	);
	// The browser fetches the whole catalogue as soon as it hydrates; the HTML
	// starts that request so it runs while the page's JavaScript downloads.
	const router = useRouter({ warn: false });
	if (firstPaint) prefetchFromStream(router, modelsListCataloguePath(catalogueVersion));
	return firstPaint
		? <FirstPaintModelsPageData {...props} scope={scope} catalogueVersion={catalogueVersion} />
		: <FullModelsPageData {...props} scope={scope} />;
}

function FullModelsPageData(props: ModelsPageClientProps & { scope: AccountQueryScope }) {
	const query = useSuspenseQuery(catalogueQueryOptions(props));
	useRefetchOnResume(query.refetch, query.isStale, query.error);
	if (query.error && !query.data) throw query.error;
	return <ModelsPageView data={query.data} title={props.title} scope={props.scope} isPreview={false} />;
}

function FirstPaintModelsPageData(props: ModelsPageClientProps & { scope: AccountQueryScope; catalogueVersion: "v1" | "v2" }) {
	const firstPaint = useSuspenseQuery({
		...modelsListFirstPaintQuery(props.catalogueVersion, props.scope),
		select: expandModelsPageData,
	});
	// The whole catalogue loads in the browser; until it arrives the page shows
	// the streamed first cards. Rendering on the server never starts this fetch.
	const query = useQuery(catalogueQueryOptions(props));
	useRefetchOnResume(query.refetch, query.isStale, query.error);
	if (query.error && !query.data) throw query.error;
	return <ModelsPageView data={query.data ?? firstPaint.data} title={props.title} scope={props.scope} isPreview={!query.data} />;
}

function ModelsPageView({ data, title, scope, isPreview }: {
	data: ModelsPageData | undefined;
	title: string;
	scope: AccountQueryScope;
	isPreview: boolean;
}) {
	const metrics = useQuery({
		queryKey: webQueryKeys.public.modelsWeeklyMetrics(),
		queryFn: ({ signal }) => fetchModelWeeklyMetrics(signal),
		enabled: Boolean(data),
		...WEB_QUERY_POLICIES.publicNoPolling,
	});
	const freeRouter = useQuery({
		queryKey: webQueryKeys.public.freeRouterUsage(),
		queryFn: ({ signal }) => fetchFreeRouterUsage(signal),
		enabled: Boolean(data?.models.some((model) => model.model_id === "phaseo/free")),
		...WEB_QUERY_POLICIES.publicNoPolling,
	});
	const displayData = useMemo(() => data
		? withModelsUsage(data, metrics.data, freeRouter.data)
		: undefined, [data, metrics.data, freeRouter.data]);

	if (!displayData) return <ModelsPageSkeleton title={title} />;

	return <ModelsDisplay modelsPageData={displayData} signedIn={hasAuthenticatedAccountQueryScope(scope)} isPreview={isPreview} />;
}
