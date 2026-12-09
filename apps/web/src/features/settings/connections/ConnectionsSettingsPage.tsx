import { getTranslations } from "@/i18n/server";
import ConnectionsSettings from "@/components/(gateway)/settings/connections/ConnectionsSettings";

export async function getConnectionsSettingsMetadata() {
	const t = await getTranslations("SettingsUI");
	return { title: `${t("settingsPageMetadata.connections")} - ${t("headers.settings")}` };
}

export default function ConnectionsSettingsPage() { return <ConnectionsSettings />; }
