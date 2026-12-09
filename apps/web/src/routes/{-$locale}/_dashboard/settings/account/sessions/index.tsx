import { createFileRoute } from "@tanstack/react-router";
import { createServerFn } from "@tanstack/react-start";
import { toSerializableMetadata } from "@/lib/start/metadata";
import { metadataToHead } from "@/lib/start/metadataToHead";
import { metadataLoaderData } from "@/lib/start/streamedMetadata";
import AccountSessionsPage, { getAccountSessionsMetadata } from "@/features/settings/account/sessions/AccountSessionsPage";

const routeMetadata = createServerFn({ method: "GET" }).handler(async () => toSerializableMetadata(await getAccountSessionsMetadata()));

export const Route = createFileRoute("/{-$locale}/_dashboard/settings/account/sessions/")({
	loader: () => metadataLoaderData(routeMetadata()),
	head: ({ loaderData }) => metadataToHead(loaderData?.metadata),
	component: AccountSessionsPage,
});
