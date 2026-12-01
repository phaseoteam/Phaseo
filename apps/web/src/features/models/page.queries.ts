import { queryOptions } from "@tanstack/react-query";
import { webQueryKeys, type AccountQueryScope } from "@/lib/query/queryKeys";
import { fetchModelsListCatalogue, getModelsListContext } from "./page.functions";

export const modelsListContextQuery = () =>
	queryOptions({
		queryKey: ["models-list", "context"],
		queryFn: () => getModelsListContext(),
		retry: false,
	});

/** Same key ModelsPageClient reads, so the server-streamed result hydrates it. */
export const modelsListCatalogueQuery = (catalogueVersion: "v1" | "v2", scope: AccountQueryScope) =>
	queryOptions({
		queryKey: webQueryKeys.account.catalogue({ scope, catalogueVersion, previewCacheScope: "public" }),
		queryFn: () => fetchModelsListCatalogue({ data: { catalogueVersion } }),
		retry: false,
	});

export const modelsListFirstPaintQueryKey = (catalogueVersion: "v1" | "v2", scope: AccountQueryScope) =>
	// Not under the catalogue key, so invalidating the catalogue does not refetch it.
	[...webQueryKeys.account.scope(scope), "catalogue-first-paint", catalogueVersion] as const;

/**
 * The top of the default view, streamed with the server render in place of the
 * whole catalogue. It is only a placeholder until the browser has the full list,
 * so it never refetches.
 */
export const modelsListFirstPaintQuery = (catalogueVersion: "v1" | "v2", scope: AccountQueryScope) =>
	queryOptions({
		queryKey: modelsListFirstPaintQueryKey(catalogueVersion, scope),
		queryFn: () => fetchModelsListCatalogue({ data: { catalogueVersion, firstPaint: true } }),
		staleTime: Number.POSITIVE_INFINITY,
		// The client's default polling would refetch it while the page stays open.
		refetchInterval: false,
		gcTime: 5 * 60_000,
		refetchOnWindowFocus: false,
		refetchOnReconnect: false,
		retry: false,
	});
