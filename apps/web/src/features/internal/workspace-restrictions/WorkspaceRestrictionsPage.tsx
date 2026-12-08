import { useSuspenseQuery } from "@tanstack/react-query";
import { useTranslations } from "@/i18n/react";
import { getTranslations } from "@/i18n/server";
import { WorkspaceRestrictions } from "@/features/internal/workspace-restrictions/WorkspaceRestrictions";
import { workspaceRestrictionsQuery } from "../internalAdmin.functions";

export async function getWorkspaceRestrictionsMetadata() {
	const t = await getTranslations("SettingsUI");
	return { title: t("workspaceRestrictions.title"), robots: { index: false, follow: false } };
}

// The admin gate (requireInternalAdmin) runs in the route's beforeLoad; the server
// function re-checks it before returning workspaces.
export default function WorkspaceRestrictionsPage() {
	const t = useTranslations("SettingsUI");
	const { data } = useSuspenseQuery(workspaceRestrictionsQuery());
	return <div className="container mx-auto max-w-5xl space-y-6 px-4 py-8">
		<header className="space-y-2">
			<h1 className="text-2xl font-semibold">{t("workspaceRestrictions.title")}</h1>
			<p className="text-sm text-muted-foreground">{t("workspaceRestrictions.description")}</p>
		</header>
		<WorkspaceRestrictions workspaces={data.workspaces} domains={data.domains} />
	</div>;
}
