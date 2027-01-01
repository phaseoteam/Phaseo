import { createFileRoute } from "@tanstack/react-router";
import { createServerFn } from "@tanstack/react-start";
import { toSerializableMetadata } from "@/lib/start/metadata";
import { metadataToHead } from "@/lib/start/metadataToHead";
import { chatMetadataLoaderData } from "@/features/chat/chatMetadata";
import EmbeddingsChatPage, { getEmbeddingsChatMetadata } from "@/features/chat/embeddings/EmbeddingsChatPage";

const routeMetadata = createServerFn({ method: "GET" }).handler(async () => toSerializableMetadata(await getEmbeddingsChatMetadata()));

export const Route = createFileRoute("/{-$locale}/_dashboard/chat/embeddings/")({
	loader: () => chatMetadataLoaderData(routeMetadata()),
	head: ({ loaderData }) => metadataToHead(loaderData?.metadata),
	component: EmbeddingsChatPage,
});
