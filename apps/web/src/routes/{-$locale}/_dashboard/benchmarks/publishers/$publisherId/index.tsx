import { createFileRoute } from "@tanstack/react-router";
import { createServerFn } from "@tanstack/react-start";
import { routeMetadataInput, toSerializableMetadata, type RouteMetadataInput } from "@/lib/start/metadata";
import { metadataToHead } from "@/lib/start/metadataToHead";
import { metadataLoaderData } from "@/lib/start/streamedMetadata";
import PublisherPage, { getPublisherMetadata } from "@/features/benchmarks/publishers/PublisherPage";
import BenchmarksLoading from "@/features/benchmarks/BenchmarksLoading";
import { publisherPageQuery } from "@/features/benchmarks/publishers/page.functions";
import { notFound } from "@/lib/navigation";

const routeMetadata = createServerFn({ method: "GET" })
	.validator((input: RouteMetadataInput) => input)
	.handler(async ({ data }) => toSerializableMetadata(await getPublisherMetadata(data)));

export const Route = createFileRoute("/{-$locale}/_dashboard/benchmarks/publishers/$publisherId/")({
	loader: async ({ params, location, context }) => {
		const metadataPromise = routeMetadata({ data: routeMetadataInput(params, location.search) });
		metadataPromise.catch(() => undefined);
		if (!(await context.queryClient.ensureQueryData(publisherPageQuery(params.publisherId)))) notFound();
		return metadataLoaderData(metadataPromise);
	},
	head: ({ loaderData }) => metadataToHead(loaderData?.metadata),
	pendingComponent: BenchmarksLoading,
	component: PublisherPage,
});
