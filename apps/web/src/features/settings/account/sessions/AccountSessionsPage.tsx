import { getTranslations } from "@/i18n/server";
import SettingsPageHeader from "@/components/(gateway)/settings/SettingsPageHeader";
import AccountSessions from "@/components/(gateway)/settings/account/AccountSessions";

export async function getAccountSessionsMetadata() {
	const t = await getTranslations("SettingsUI");
	return { title: `${t("headers.sessions" as never)} - ${t("headers.settings")}` };
}

export default function AccountSessionsPage() {
	return (
		<div className="w-full max-w-4xl space-y-8">
			<SettingsPageHeader
				title="Sessions"
				titleKey="headers.sessions"
				description="See where you're signed in, and sign out of devices you don't recognise."
				descriptionKey="headers.sessionsDescription"
			/>
			<AccountSessions />
		</div>
	);
}
