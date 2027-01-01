import RequestsSection from "@/components/(gateway)/usage/RequestsSection";
import { getTranslations } from "@/i18n/server";
import { useParams } from "@tanstack/react-router";
import type { PageMetadata } from "@/lib/seo/metadataTypes";
import * as detailDialogs from "@/components/(gateway)/usage/RouteRequestDetailDialog";
import { UsageLogsRoutePage } from "../../UsageLogsContent";

export async function getRequestLogMetadata(): Promise<PageMetadata> {
	const t = await getTranslations("SettingsUI.settingsPageMetadata");
	return { title: t("requestLog") };
}

export default function RequestLogPage() {
	const { requestId } = useParams({ from: "/{-$locale}/_dashboard/settings/usage/logs/requests/$requestId/" });
	return (
		<UsageLogsRoutePage
			view="logs"
			Panel={RequestsSection}
			detail={{ requestId: decodeURIComponent(requestId), dialogs: detailDialogs }}
		/>
	);
}
