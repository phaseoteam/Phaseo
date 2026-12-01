// The models list lives under a pathless `_list` group so model pages don't
// inherit its loading skeleton.
import { createFileRoute } from "@tanstack/react-router";
import { createServerFn } from "@tanstack/react-start";
import { toSerializableMetadata } from "@/lib/start/metadata";
import { metadataToHead } from "@/lib/start/metadataToHead";
import { metadataLoaderData } from "@/lib/start/streamedMetadata";
import ModelsPage, { getModelsMetadata } from "@/features/models/ModelsPage";
import ModelsLoading from "@/features/models/ModelsLoading";
import { modelsListCatalogueQuery, modelsListContextQuery, modelsListFirstPaintQuery } from "@/features/models/page.queries";

const routeMetadata = createServerFn({ method: "GET" }).handler(async () => toSerializableMetadata(await getModelsMetadata()));

export const Route = createFileRoute("/{-$locale}/_dashboard/models/_list/")({
	loader: async ({ context, location }) => {
		const metadataPromise = routeMetadata();
		metadataPromise.catch(() => undefined);
		const listContext = await context.queryClient.ensureQueryData(modelsListContextQuery());
		const { catalogueVersion, accountQueryScope } = listContext;
		// Stream the catalogue instead of holding navigation until it completes.
		// A server render of the default view streams only its first cards; the
		// browser loads the whole catalogue after hydrating (ModelsPageClient).
		// Filtered URLs and in-app navigation load the whole catalogue as before.
		const firstPaint = typeof window === "undefined"
			&& Object.keys(location.search ?? {}).length === 0
			&& context.queryClient.getQueryData(modelsListCatalogueQuery(catalogueVersion, accountQueryScope).queryKey) === undefined;
		if (firstPaint) void context.queryClient.prefetchQuery(modelsListFirstPaintQuery(catalogueVersion, accountQueryScope));
		else void context.queryClient.prefetchQuery(modelsListCatalogueQuery(catalogueVersion, accountQueryScope));
		return metadataLoaderData(metadataPromise);
	},
	head: ({ loaderData }) => metadataToHead(loaderData?.metadata),
	pendingComponent: ModelsLoading,
	component: ModelsPage,
});
