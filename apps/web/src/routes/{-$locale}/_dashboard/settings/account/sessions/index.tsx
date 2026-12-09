import { createFileRoute } from "@tanstack/react-router";
import { createServerFn } from "@tanstack/react-start";
import { notFound } from "@/lib/navigation";
import { settingsFlagQuery } from "@/features/settings/settings.functions";
import { toSerializableMetadata } from "@/lib/start/metadata";
import { metadataToHead } from "@/lib/start/metadataToHead";
import { metadataLoaderData } from "@/lib/start/streamedMetadata";
import AccountSessionsPage, { getAccountSessionsMetadata } from "@/features/settings/account/sessions/AccountSessionsPage";

const routeMetadata = createServerFn({ method: "GET" }).handler(async () => toSerializableMetadata(await getAccountSessionsMetadata()));

export const Route = createFileRoute("/{-$locale}/_dashboard/settings/account/sessions/")({
	// Rolled out behind the Statsig gate account_sessions; the server functions check it too.
	beforeLoad: async ({ context }) => {
		if (!(await context.queryClient.ensureQueryData(settingsFlagQuery("accountSessions", { safe: true })))) notFound();
	},
	loader: () => metadataLoaderData(routeMetadata()),
	head: ({ loaderData }) => metadataToHead(loaderData?.metadata),
	component: AccountSessionsPage,
});
