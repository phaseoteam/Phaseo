import { useLocale, useTranslations } from "@/i18n/react";
import type { SettingsProviderOnboardingInitialData } from "@/lib/fetchers/internal/settingsTypes";

type Provider = Pick<
	SettingsProviderOnboardingInitialData["catalogProviders"][number],
	"provider_slug" | "name" | "provider_approval_status" | "provider_review_status" | "website_url" | "role" | "verified_at"
>;

export function ProviderApproval({ provider }: { provider: Provider }) {
	const t = useTranslations("SettingsUI.providerDashboard");
	const status = useTranslations("SettingsUI.identity.reviewStatus");
	const approval = (provider.provider_approval_status ?? provider.provider_review_status) as Parameters<typeof status.has>[0] | null;
	if (!approval) return t("statusUnavailable");
	return status(status.has(approval) ? approval : "other");
}

export function ProviderProfile({ provider }: { provider: Provider }) {
	const t = useTranslations("SettingsUI.providerDashboard");
	const locale = useLocale();
	return (
		<section className="space-y-4 rounded-xl border p-5">
			<h2 className="text-lg font-semibold">{provider.name || provider.provider_slug}</h2>
			<dl className="grid gap-4 text-sm sm:grid-cols-2">
				<div>
					<dt className="text-muted-foreground">{t("providerId")}</dt>
					<dd className="mt-1 font-mono text-xs">{provider.provider_slug}</dd>
				</div>
				<div>
					<dt className="text-muted-foreground">{t("approval")}</dt>
					<dd className="mt-1"><ProviderApproval provider={provider} /></dd>
				</div>
				<div>
					<dt className="text-muted-foreground">{t("website")}</dt>
					<dd className="mt-1 break-all">{provider.website_url || t("notSet")}</dd>
				</div>
				<div>
					<dt className="text-muted-foreground">{t("access")}</dt>
					<dd className="mt-1">
						{provider.role} · {provider.verified_at ? new Date(provider.verified_at).toLocaleDateString(locale) : t("notVerified")}
					</dd>
				</div>
			</dl>
		</section>
	);
}
