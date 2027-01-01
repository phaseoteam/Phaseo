import { createFileRoute } from "@tanstack/react-router";
import { createServerFn } from "@tanstack/react-start";
import { toSerializableMetadata } from "@/lib/start/metadata";
import { metadataToHead } from "@/lib/start/metadataToHead";
import { metadataLoaderData } from "@/lib/start/streamedMetadata";
import PublishersPage, { getPublishersMetadata } from "@/features/benchmarks/publishers/PublishersPage";
import BenchmarksLoading from "@/features/benchmarks/BenchmarksLoading";
import { publishersQuery } from "@/features/benchmarks/publishers/page.functions";

const routeMetadata = createServerFn({ method: "GET" }).handler(async () => toSerializableMetadata(await getPublishersMetadata()));

export const Route = createFileRoute("/{-$locale}/_dashboard/benchmarks/publishers/")({
	loader: async ({ context }) => {
		const metadataPromise = routeMetadata();
		metadataPromise.catch(() => undefined);
		await context.queryClient.ensureQueryData(publishersQuery());
		return metadataLoaderData(metadataPromise);
	},
	head: ({ loaderData }) => metadataToHead(loaderData?.metadata),
	pendingComponent: BenchmarksLoading,
	component: PublishersPage,
});
