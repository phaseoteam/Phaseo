import { useLocation } from "@tanstack/react-router";
import { ProviderApproval, ProviderProfile } from "./ProviderProfile";
import { FakeProvider } from "./FakeProviderView";
import { Link, redirect } from "@/i18n/navigation";
import { ProviderHub } from "./ProviderHub";
import { PrivateSettingsQuery } from "@/components/(gateway)/settings/PrivateSettingsQuery";
import type { SettingsProviderOnboardingInitialData } from "@/lib/fetchers/internal/settingsTypes";
import { useLocale, useTranslations } from "@/i18n/react";
import SettingsPageHeader from "@/components/(gateway)/settings/SettingsPageHeader";
import ProviderCatalogManager from "@/components/(gateway)/settings/account/ProviderCatalogManager";
import ProviderIntegrationSummary from "@/components/(gateway)/settings/account/ProviderIntegrationSummary";
export default function ProviderSettingsContent({ section }: { section: string }) {
	return <PrivateSettingsQuery<SettingsProviderOnboardingInitialData> path="/api/account/settings/provider-onboarding" workspace={false}>{(data) => <ProviderSettingsView section={section} data={data} />}</PrivateSettingsQuery>;
}

function ProviderSettingsView({ section, data }: { section: string; data: SettingsProviderOnboardingInitialData }) {
	const t = useTranslations("SettingsUI");
	// The editor consumes its initial selection on mount. Read it from the
	// route being rendered, even on a client-side transition from the Hub.
	const search = new URLSearchParams(useLocation({ select: (location) => location.searchStr }));
	const initial = {
		provider: search.get("provider"),
		model: search.get("model"),
		tier: search.get("tier"),
		add: search.get("add"),
	};
	const demo = search.get("demo");
	const td = useTranslations("SettingsUI.providerDashboard");
	const locale = useLocale();
	if (!data.signedIn) return redirect({ href: "/sign-in", locale });
	if (demo === "fake") return data.isAdmin ? <FakeProvider section={section} initialModel={initial.model} add={initial.add} /> : <p role="alert">{td("hub.access")}</p>;
	if (!data.catalogProviders.length && !data.isAdmin) redirect({ href: "/settings/account/providers", locale });
	if (section === "hub") return <ProviderHub data={data} />;
	const title = section === "models" ? t("internalMainCopy.yourModels") : section === "review" ? td("profile") : t("internalMainCopy.integrations");
	return <div className={section === "models" ? "space-y-8" : "w-full max-w-4xl space-y-8"}>
		<SettingsPageHeader title={title} actions={data.isAdmin ? <Link className="text-sm hover:underline" href="/settings/provider/hub?demo=fake">Fake Provider</Link> : undefined} />
		<div className="divide-y border-y border-border/70">
			{data.catalogProviders.map((provider) => <div key={provider.provider_slug} className="flex flex-wrap items-center justify-between gap-2 py-3 text-sm">
				<span>{provider.name ?? provider.provider_slug}</span>
				<span className="text-muted-foreground"><ProviderApproval provider={provider} /></span>
			</div>)}
		</div>
		{section === "models" && <ProviderCatalogManager initial={initial} providers={data.catalogProviders} />}
		{section === "review" && <div className="space-y-8">{data.catalogProviders.map((provider) => (
			<ProviderProfile key={provider.provider_slug} provider={provider} />
		))}</div>}
		{section === "integrations" && <div className="space-y-5">{data.syncSources.map((source) => <ProviderIntegrationSummary key={source.provider_slug} source={source} canManage={data.isAdmin || data.linkedProviders.some((link) => link.provider_slug === source.provider_slug && ["owner", "admin"].includes(link.role))} />)}</div>}
	</div>;
}
