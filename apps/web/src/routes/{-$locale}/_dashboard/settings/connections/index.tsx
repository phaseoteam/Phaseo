import { createFileRoute } from "@tanstack/react-router";
import { createServerFn } from "@tanstack/react-start";
import { toSerializableMetadata } from "@/lib/start/metadata";
import { metadataToHead } from "@/lib/start/metadataToHead";
import { metadataLoaderData } from "@/lib/start/streamedMetadata";
import ConnectionsSettingsPage, { getConnectionsSettingsMetadata } from "@/features/settings/connections/ConnectionsSettingsPage";

const routeMetadata = createServerFn({ method: "GET" }).handler(async () => toSerializableMetadata(await getConnectionsSettingsMetadata()));

export const Route = createFileRoute("/{-$locale}/_dashboard/settings/connections/")({
	loader: () => metadataLoaderData(routeMetadata()),
	head: ({ loaderData }) => metadataToHead(loaderData?.metadata),
	component: ConnectionsSettingsPage,
});
