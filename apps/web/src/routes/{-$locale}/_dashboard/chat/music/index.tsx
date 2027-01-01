import { createFileRoute } from "@tanstack/react-router";
import { createServerFn } from "@tanstack/react-start";
import { toSerializableMetadata } from "@/lib/start/metadata";
import { metadataToHead } from "@/lib/start/metadataToHead";
import { chatMetadataLoaderData } from "@/features/chat/chatMetadata";
import MusicChatPage, { getMusicChatMetadata } from "@/features/chat/music/MusicChatPage";

const routeMetadata = createServerFn({ method: "GET" }).handler(async () => toSerializableMetadata(await getMusicChatMetadata()));

export const Route = createFileRoute("/{-$locale}/_dashboard/chat/music/")({
	loader: () => chatMetadataLoaderData(routeMetadata()),
	head: ({ loaderData }) => metadataToHead(loaderData?.metadata),
	component: MusicChatPage,
});
