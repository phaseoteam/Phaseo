import { useDemo } from "@/features/settings/provider/section/fakeProvider";
import { useInvalidatePrivateSettings } from "../PrivateSettingsQuery";

import * as React from "react";
import { useTranslations } from "@/i18n/react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Callout } from "@/components/ui/callout";
import { rotateProviderCatalogWebhookAction } from "@/features/settings/account/providers/actions";

export default function ProviderWebhookSettings({ providerSlug, webhookUrl, configured }: { providerSlug: string; webhookUrl: string; configured: boolean }) {
	const t = useTranslations("SettingsUI");
	const demo = useDemo();
	const invalidateSettings = useInvalidatePrivateSettings();
	const [secret, setSecret] = React.useState<string | null>(null);
	const [saving, setSaving] = React.useState(false);
	const [hasSecret, setHasSecret] = React.useState(configured);

	async function rotate() {
		if (hasSecret && !window.confirm(t("providerWebhookCopy.confirm"))) return;
		setSaving(true);
		try {
			const result = demo ? {webhookSecret:"example-only-"+demo.apply({kind:"webhook"}).webhooks} : await rotateProviderCatalogWebhookAction({ data: providerSlug });
			setSecret(result.webhookSecret);
			if (!demo) void invalidateSettings();
			setHasSecret(true);
			toast.success(t("providerWebhookCopy.ready"));
		} catch {
			toast.error(t("providerWebhookCopy.failed"));
		} finally {
			setSaving(false);
		}
	}

	return <div className="space-y-3 border-t border-border/70 pt-4">
		<div className="flex flex-wrap items-center justify-between gap-3"><div><h3 className="text-sm font-medium">{t("providerWebhookCopy.title")}</h3><p className="mt-1 text-xs text-muted-foreground">{t(hasSecret ? "providerWebhookCopy.configured" : "providerWebhookCopy.unconfigured")}</p></div><Button type="button" variant="outline" size="sm" disabled={saving} onClick={() => void rotate()}>{t(saving ? "providerWebhookCopy.updating" : hasSecret ? "providerWebhookCopy.rotate" : "providerWebhookCopy.generate")}</Button></div>
		{secret ? <Callout tone="warning" role="status" title={t("providerWebhookCopy.saveWarning")}><code className="ph-no-capture block break-all font-mono text-xs select-all">{secret}</code><Button type="button" variant="ghost" size="sm" className="mt-1" onClick={() => setSecret(null)}>{t("providerWebhookCopy.hide")}</Button></Callout> : null}
		<p className="text-xs text-muted-foreground">{t.rich("providerWebhookCopy.instructions", { endpoint: webhookUrl, signature: "X-Phaseo-Signature: v1=<hex>", code: (chunks) => <code>{chunks}</code>, url: (chunks) => <code className="break-all text-foreground">{chunks}</code> })}</p>
	</div>;
}
