import { Suspense } from "react";
import { useSuspenseQuery } from "@tanstack/react-query";
import SettingsSectionFallback from "@/components/(gateway)/settings/SettingsSectionFallback";
import { privateUsageScopeQuery } from "../usage.functions";
import UsageLogsClient, { type UsageLogsRoute } from "./UsageLogsClient";

export function UsageLogsRoutePage(route: UsageLogsRoute) {
	return (
		<Suspense fallback={<SettingsSectionFallback />}>
			<UsageLogsContent route={route} />
		</Suspense>
	);
}

function UsageLogsContent({ route }: { route: UsageLogsRoute }) {
	const { data: scope } = useSuspenseQuery(privateUsageScopeQuery());
	return <UsageLogsClient key={`${scope.userId}:${scope.workspaceId}`} scope={scope} route={route} />;
}
