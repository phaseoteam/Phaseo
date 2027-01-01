import { createFileRoute } from "@tanstack/react-router";
import { createServerFn } from "@tanstack/react-start";
import { toSerializableMetadata } from "@/lib/start/metadata";
import { metadataToHead } from "@/lib/start/metadataToHead";
import { chatMetadataLoaderData } from "@/features/chat/chatMetadata";
import FusionRunPage, { getFusionRunMetadata } from "@/features/chat/fusion/runId/FusionRunPage";

const routeMetadata = createServerFn({ method: "GET" }).handler(async () => toSerializableMetadata(await getFusionRunMetadata()));

export const Route = createFileRoute("/{-$locale}/_dashboard/chat/fusion/$runId/")({
	loader: () => chatMetadataLoaderData(routeMetadata()),
	head: ({ loaderData }) => metadataToHead(loaderData?.metadata),
	component: FusionRunPage,
});
