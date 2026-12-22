import { ChevronDown } from "lucide-react";
import { useState } from "react";
import { useLocale, useTranslations } from "@/i18n/react";
import type { ProviderPricing } from "@/lib/fetchers/models/getModelPricing";
import type { PricingRuntimeStats } from "./pricingRuntimeStats";

type Traffic = Pick<PricingRuntimeStats, "providerId" | "serviceTier" | "successful3d">;
type Props = {
	providers: ProviderPricing[];
	stats: Record<string, Traffic>;
	unavailable: boolean;
};

export function ModelRoutingShare({ providers, stats, unavailable }: Props) {
	const t = useTranslations("Catalogue.modelDetail.routingShare");
	const filters = useTranslations("Catalogue.models.filtersUi");
	const locale = useLocale();
	const [selection, setSelection] = useState("");
	const names = new Map<string, string>();
	for (const { provider, provider_models } of providers) {
		if (provider_models.some((model) =>
			model.access_scope !== "internal" && !model.is_unreleased &&
			model.routing_status !== "preview" && model.endpoint !== "unmapped"
		)) {
			names.set(provider.api_provider_id, provider.api_provider_name || provider.api_provider_id);
		}
	}
	if (names.size < 2) return null;

	const measured = Object.values(stats).filter((row) =>
		names.has(row.providerId) && row.successful3d != null && row.successful3d >= 0
	);
	const tiers = [...new Set(measured.map((row) => row.serviceTier))].sort();
	const tier = tiers.includes(selection) ? selection : "";
	const labels: Record<string, string> = {
		standard: filters("tierStandard"), priority: filters("tierPriority"),
		free: filters("tierFree"), flex: filters("tierFlex"), batch: filters("tierBatch"),
	};
	const counts = new Map<string, number>();
	let total = 0;
	for (const row of measured) {
		if (tier && row.serviceTier !== tier) continue;
		const count = row.successful3d ?? 0;
		counts.set(row.providerId, (counts.get(row.providerId) ?? 0) + count);
		total += count;
	}
	const ranked = [...counts].sort((a, b) => b[1] - a[1]);
	const percent = new Intl.NumberFormat(locale, { style: "percent", maximumFractionDigits: 1 });

	return (
		<section aria-label={t("title")} className="rounded-xl border bg-card text-card-foreground">
			<div className="space-y-4 p-4 sm:p-5">
				<div className="flex flex-wrap items-center justify-between gap-3">
					<div>
						<h2 className="text-base font-semibold tracking-tight">{t("title")}</h2>
						<p className="text-xs text-muted-foreground">{t("window")}</p>
					</div>
					{tiers.length > 1 && (
						<select
							aria-label={filters("tier")}
							className="h-10 max-w-full rounded-md border border-input bg-background px-3 text-sm focus-visible:ring-2 focus-visible:ring-ring sm:h-8"
							value={tier}
							onChange={(event) => setSelection(event.target.value)}
						>
							<option value="">{t("all")}</option>
							{tiers.map((key) => <option key={key} value={key}>{labels[key] ?? key}</option>)}
						</select>
					)}
				</div>
				<div aria-live="polite" aria-atomic="true">
					{total > 0 ? (
						<ol className="max-h-72 space-y-3 overflow-y-auto text-sm">
							{ranked.map(([id, count]) => {
								const share = count / total;
								const label = share > 0 && share < 0.001 ? `<${percent.format(0.001)}`
									: share < 1 && share > 0.999 ? `>${percent.format(0.999)}` : percent.format(share);
								return (
									<li key={id} className="grid grid-cols-[1fr_auto] items-center gap-x-4 gap-y-1.5 sm:grid-cols-[minmax(0,12rem)_1fr_5rem]">
										<span className="min-w-0 break-words font-medium">{names.get(id)}</span>
										<div aria-hidden="true" className="col-span-2 row-start-2 h-2 overflow-hidden rounded-full bg-muted sm:col-span-1 sm:row-start-auto">
											<div className="h-full rounded-full bg-chart-3" style={{ width: `${(share * 100).toFixed(1)}%` }} />
										</div>
										<bdi className="text-end font-medium tabular-nums">{label}</bdi>
									</li>
								);
							})}
						</ol>
					) : <p className="text-sm text-muted-foreground">{unavailable ? t("unavailable") : t("empty")}</p>}
				</div>
			</div>
			<details className="group border-t">
				<summary className="flex cursor-pointer list-none items-center justify-between gap-2 rounded-b-xl px-4 py-3 text-sm font-medium hover:bg-muted/50 focus-visible:ring-2 focus-visible:ring-ring sm:px-5">
					{t("how")}
					<ChevronDown aria-hidden="true" className="size-4 shrink-0 group-open:rotate-180" />
				</summary>
				<dl className="grid gap-4 px-4 pb-5 pt-2 text-sm sm:px-5 lg:grid-cols-3 lg:gap-6">
					{([["observed", "scope"], ["balanced", "cost"], ["changes", "adapt"]] as const).map(([title, copy]) => (
						<div key={title}>
							<dt className="mb-1 font-medium">{t(title)}</dt>
							<dd className="text-muted-foreground">{t(copy)}</dd>
						</div>
					))}
				</dl>
			</details>
		</section>
	);
}
