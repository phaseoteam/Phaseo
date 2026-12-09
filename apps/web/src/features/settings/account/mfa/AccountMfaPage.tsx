import { getTranslations } from "@/i18n/server";
import { useTranslations } from "@/i18n/react";
import { useSuspenseQuery } from "@tanstack/react-query";
import { Suspense } from "react";
import SettingsSectionFallback from "@/components/(gateway)/settings/SettingsSectionFallback";
import AccountMFAClient from "@/components/(gateway)/settings/account/AccountMFAClient";
import SettingsPageHeader from "@/components/(gateway)/settings/SettingsPageHeader";
import StepUpSettings from "@/components/step-up/StepUpSettings";
import { Separator } from "@/components/ui/separator";
import { accountMfaInitialDataQuery } from "../account.functions";

export async function getAccountMfaMetadata() {
	const t = await getTranslations("SettingsUI");
	return { title: `${t("headers.mfa")} - ${t("headers.settings")}` };
}

export default function AccountMFAPage() {
	return (
		<div className="w-full max-w-4xl space-y-8">
			<SettingsPageHeader
				title="MFA"
				titleKey="headers.mfa"
				description="Manage two-factor authentication for your user."
				descriptionKey="headers.mfaDescription"
			/>
			<Suspense fallback={<SettingsSectionFallback />}>
				<AccountMFAContent />
			</Suspense>
		</div>
	);
}

function AccountMFAContent() {
	const t = useTranslations("SettingsUI.settingsRouteCopy");
	const { data: initialData } = useSuspenseQuery(accountMfaInitialDataQuery());

	if (!initialData.signedIn) {
		return (
			<div className="rounded-lg border border-border/60 bg-muted/20 p-4 text-sm text-muted-foreground">
				{t("notSignedIn")}
			</div>
		);
	}

	return (
		<div className="space-y-8">
			<AccountMFAClient
				hasPassword={initialData.hasPassword}
				mfaEnabled={initialData.mfaEnabled}
				mfaFactorId={initialData.mfaFactorId}
			/>
			<Separator />
			<StepUpSettings />
		</div>
	);
}
