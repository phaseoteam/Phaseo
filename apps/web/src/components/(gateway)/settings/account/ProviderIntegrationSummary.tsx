import { useDemo } from "@/features/settings/provider/section/fakeProvider";
import { useState } from "react";
import { useLocale, useTranslations } from "@/i18n/react";
import { useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { ChevronRight } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { invalidateAccountQueries } from "@/lib/query/invalidation";
import { fetchProviderCatalogAction, updateProviderCatalogAction } from "@/features/settings/account/providers/actions";
import type { SettingsProviderOnboardingInitialData } from "@/lib/fetchers/internal/settingsTypes";
import ProviderWebhookSettings from "./ProviderWebhookSettings";

export default function ProviderIntegrationSummary({ source, canManage }: { source: SettingsProviderOnboardingInitialData["syncSources"][number]; canManage: boolean }) {
	const t = useTranslations("SettingsUI.providerDashboard");
	const locale = useLocale();
	const demo = useDemo();
	const queryClient = useQueryClient();
	const [refreshing, setRefreshing] = useState(false);
	const date = (value: string | null) => value ? new Date(value).toLocaleString(locale) : t("never");
	let endpoint = t("manual");
	try { if (source.catalog_url) { const url = new URL(source.catalog_url); endpoint = `${url.origin}${url.pathname}`; } } catch { endpoint = t("invalidUrl"); }
	async function refresh() {
		setRefreshing(true);
		try {
			if (demo) { demo.apply({kind:"sync"}); toast.success(t("refreshed")); return; }
			const catalog = await fetchProviderCatalogAction({ data: source.provider_slug });
			const result = await updateProviderCatalogAction({ data: { providerSlug: source.provider_slug, catalog: { refresh: true }, expectedUpdatedAt: catalog.source.catalog_version } });
			if (!result.ok) throw new Error(t("refreshFailed"));
			await invalidateAccountQueries(queryClient);
			toast.success(t("refreshed"));
		} catch { toast.error(t("refreshFailed")); }
		finally { setRefreshing(false); }
	}
	return <section className="space-y-5 rounded-xl border p-5">
		<div className="flex flex-wrap items-center justify-between gap-3"><h2 className="font-semibold">{source.provider_slug}</h2><Button variant="outline" size="sm" disabled={!canManage || refreshing} onClick={() => void refresh()}>{t("refreshNow")}</Button></div>
		<dl className="grid gap-4 text-sm sm:grid-cols-2">
			<div><dt className="text-muted-foreground">{t("feedUrl")}</dt><dd className="mt-1 break-all font-mono text-xs">{endpoint}</dd></div>
			<div><dt className="text-muted-foreground">{t("syncStatus")}</dt><dd className="mt-1">{t(source.last_error ? "needsAttention" : "healthy")}</dd></div>
			<div><dt className="text-muted-foreground">{t("lastSuccess")}</dt><dd className="mt-1">{date(source.last_success_at)}</dd></div>
			<div><dt className="text-muted-foreground">{t("nextSync")}</dt><dd className="mt-1">{date(source.next_poll_at)}</dd></div>
		</dl>
		{source.last_error ? <p role="alert" className="text-sm text-destructive">{t("syncFailed")}</p> : null}
		{!demo && <div className="flex flex-wrap gap-4 text-sm font-medium text-primary">
			<a href="/api/internal/provider-catalog/schema?version=1.2">JSON Schema 1.2</a>
			<a href="/api/internal/provider-catalog/openapi">OpenAPI</a>
		</div>}
		<details className="text-sm">
			<summary className="cursor-pointer font-medium">{t("hub.validate")} · API</summary>
			<pre className="mt-3 overflow-x-auto rounded-lg bg-muted p-3 text-xs">{JSON.stringify({action:"validate",event_id:"draft-1",catalog:{data:[]}},null,2)}</pre>
		</details>
		<Collapsible className="border-t pt-4"><CollapsibleTrigger className="group flex w-full cursor-pointer items-center gap-1.5 text-left text-sm font-medium"><ChevronRight className="size-3.5 shrink-0 text-muted-foreground transition-transform group-data-[panel-open]:rotate-90" />{t("webhook")}</CollapsibleTrigger><CollapsibleContent hiddenUntilFound className="pt-4">{canManage ? <ProviderWebhookSettings providerSlug={source.provider_slug} webhookUrl={source.webhookUrl} configured={source.webhookConfigured} /> : <p className="text-sm text-muted-foreground">{t("ownerOnly")}</p>}</CollapsibleContent></Collapsible>
	</section>;
}
