import { createFileRoute } from "@tanstack/react-router";
import { createServerFn } from "@tanstack/react-start";
import { toSerializableMetadata } from "@/lib/start/metadata";
import { metadataToHead } from "@/lib/start/metadataToHead";
import { chatMetadataLoaderData } from "@/features/chat/chatMetadata";
import ImageChatPage, { getImageChatMetadata } from "@/features/chat/image/ImageChatPage";

const routeMetadata = createServerFn({ method: "GET" }).handler(async () => toSerializableMetadata(await getImageChatMetadata()));

export const Route = createFileRoute("/{-$locale}/_dashboard/chat/image/")({
	loader: () => chatMetadataLoaderData(routeMetadata()),
	head: ({ loaderData }) => metadataToHead(loaderData?.metadata),
	component: ImageChatPage,
});
