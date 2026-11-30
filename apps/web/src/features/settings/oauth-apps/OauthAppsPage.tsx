import { useTranslations } from "@/i18n/react";
import { Suspense } from "react";
import type { PageMetadata } from "@/lib/seo/metadataTypes";
import type { RouteMetadataInput } from "@/lib/start/metadata";
import { getTranslations } from "@/i18n/server";
import {
	Empty,
	EmptyDescription,
	EmptyHeader,
	EmptyMedia,
	EmptyTitle,
} from "@/components/ui/empty";
import { UserRoundX } from "lucide-react";
import { Callout } from "@/components/ui/callout";
import SettingsSectionFallback from "@/components/(gateway)/settings/SettingsSectionFallback";
import SettingsPageHeader from "@/components/(gateway)/settings/SettingsPageHeader";
import OAuthAppsContent from "./OAuthAppsContent";
import { isThirdPartyOAuthEnabled } from "@/lib/oauth/thirdPartyOAuth";
import { buildMetadata } from "@/lib/seo";
import type { PublicLocale } from "@/i18n/routing";

export async function getOauthAppsMetadata({ params }: RouteMetadataInput): Promise<PageMetadata> {
	const locale = params.locale as PublicLocale;
	const t = await getTranslations({
		locale,
		namespace: "SettingsUI.oauthAppsPage",
	});

	return buildMetadata({
		title: t("metadataTitle"),
		description: t("metadataDescription"),
		path: "/settings/oauth-apps",
	});
}

export default function OAuthAppsPage() {
	const t = useTranslations("SettingsUI.oauthAppsPage");
	const thirdPartyOAuthEnabled = isThirdPartyOAuthEnabled();

	if (!thirdPartyOAuthEnabled) {
		return (
			<div className="w-full max-w-4xl space-y-8">
				<SettingsPageHeader
					title={t("title")}
					meta={
						<span className="inline-flex items-center rounded-md bg-slate-100 px-2 py-1 text-xs font-medium text-slate-700 dark:bg-slate-900 dark:text-slate-200">
							{t("comingSoonLabel")}
						</span>
					}
					description={t("comingSoonDescription")}
				/>
				<Empty className="rounded-xl border border-dashed border-border/80 p-8">
					<EmptyHeader>
						<EmptyMedia variant="icon">
							<UserRoundX className="h-5 w-5" />
						</EmptyMedia>
						<EmptyTitle>{t("comingSoonTitle")}</EmptyTitle>
						<EmptyDescription>
							{t("comingSoonBody")}
						</EmptyDescription>
					</EmptyHeader>
				</Empty>
			</div>
		);
	}

	return (
		<div className="min-w-0 space-y-8">
			<Callout
				tone="warning"
				title={
					<span className="inline-flex flex-wrap items-center gap-2">
						<span className="rounded-md bg-amber-100 px-1.5 py-0.5 text-xs font-medium text-amber-800 dark:bg-amber-900/60 dark:text-amber-200">
							{t("alphaLabel")}
						</span>
						{t("alphaTitle")}
					</span>
				}
			>
				<div>
					{t.rich("alphaNotice", {
						issueLink: (chunks) => (
							<a
								href="https://github.com/phaseoteam/Phaseo/issues/new/choose"
								target="_blank"
								rel="noopener noreferrer"
							>
								{chunks}
							</a>
						),
					})}
				</div>
				<ul className="mt-2 list-inside list-disc space-y-1 text-xs">
					<li>{t("warningProduction")}</li>
					<li>{t("warningChanges")}</li>
					<li>{t("warningCritical")}</li>
				</ul>
			</Callout>

			<Suspense fallback={<SettingsSectionFallback />}>
				<OAuthAppsContent />
			</Suspense>
		</div>
	);
}
