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
		// A server render of the default view carries only its first cards, and the
		// browser loads the whole catalogue after hydrating (ModelsPageClient). The
		// first cards are awaited, so they are in the page's first HTML rather than
		// streamed in later by a script, which on a slow device waits for the site's
		// JavaScript. Filtered URLs and in-app navigation stream the whole catalogue
		// as before.
		const firstPaint = typeof window === "undefined"
			&& Object.keys(location.search ?? {}).length === 0
			&& context.queryClient.getQueryData(modelsListCatalogueQuery(catalogueVersion, accountQueryScope).queryKey) === undefined;
		// A failure here leaves the query to the page, which shows its error state.
		if (firstPaint) await context.queryClient.ensureQueryData(modelsListFirstPaintQuery(catalogueVersion, accountQueryScope)).catch(() => undefined);
		else void context.queryClient.prefetchQuery(modelsListCatalogueQuery(catalogueVersion, accountQueryScope));
		return metadataLoaderData(metadataPromise);
	},
	head: ({ loaderData }) => metadataToHead(loaderData?.metadata),
	pendingComponent: ModelsLoading,
	component: ModelsPage,
});
