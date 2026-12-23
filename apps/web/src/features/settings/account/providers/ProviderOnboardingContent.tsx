import { Link } from "@/i18n/navigation";
import { useTranslations } from "@/i18n/react";
import { withPrivateSettings } from "@/components/(gateway)/settings/PrivateSettingsQuery";
import type { SettingsProviderOnboardingInitialData } from "@/lib/fetchers/internal/settingsTypes";
import SettingsPageHeader from "@/components/(gateway)/settings/SettingsPageHeader";
import ProviderOnboardingClient from "@/components/(gateway)/settings/account/ProviderOnboardingClient";
export default withPrivateSettings("/api/account/settings/provider-onboarding", function ProviderOnboardingContent({ initialData }: { initialData: SettingsProviderOnboardingInitialData }) {
	const t = useTranslations("SettingsUI.providerCatalog");
	const hasCatalog = (initialData.catalogProviders ?? initialData.linkedProviders).length > 0;
	return <div className={hasCatalog ? "space-y-8" : "w-full max-w-4xl space-y-8"}><SettingsPageHeader actions={initialData.isAdmin ? <Link className="text-sm hover:underline" href="/settings/provider/hub?demo=fake">Fake Provider</Link> : undefined} title={hasCatalog ? t("title") : t("becomeProvider")} description={hasCatalog ? t("description") : t("onboardingDescription")} /><ProviderOnboardingClient initialData={initialData} /></div>;
}, false);
