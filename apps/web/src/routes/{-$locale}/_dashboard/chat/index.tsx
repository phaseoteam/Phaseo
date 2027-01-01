import { createFileRoute } from "@tanstack/react-router";
import { createServerFn } from "@tanstack/react-start";
import { toSerializableMetadata } from "@/lib/start/metadata";
import { metadataToHead } from "@/lib/start/metadataToHead";
import { chatMetadataLoaderData } from "@/features/chat/chatMetadata";
import ChatPage, { getChatMetadata } from "@/features/chat/ChatPage";

const routeMetadata = createServerFn({ method: "GET" }).handler(async () => toSerializableMetadata(await getChatMetadata()));

export const Route = createFileRoute("/{-$locale}/_dashboard/chat/")({
	loader: () => chatMetadataLoaderData(routeMetadata()),
	head: ({ loaderData }) => metadataToHead(loaderData?.metadata),
	component: ChatPage,
});
