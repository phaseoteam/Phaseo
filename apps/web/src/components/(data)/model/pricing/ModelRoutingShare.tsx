import { ChevronDown } from "lucide-react";
import { useLocale, useTranslations } from "@/i18n/react";
import { TableCell } from "@/components/ui/table";
import type { ProviderPricing } from "@/lib/fetchers/models/getModelPricing";
import { providerRuntimeStatsKey } from "@/lib/fetchers/models/getModelProviderRuntimeStats";
import { resolveMergedPricingPlan } from "@/lib/providers/providerFamilyGroups";
import type { PricingRuntimeStats } from "./pricingRuntimeStats";

type Traffic = Pick<PricingRuntimeStats, "providerId" | "serviceTier" | "successful3d">;

// Use all published final outcomes, before filtering or collapsing the table.
// A merged fast sibling belongs to the parent's priority row.
export function routingShares(
	providers: ProviderPricing[],
	displayProviders: ProviderPricing[],
	stats: Record<string, Traffic>,
) {
	const sources = new Map(providers.map((p) => [p.provider.api_provider_id, p]));
	const routes = new Map<string, { id: string; plan: string | null }>();
	for (const { provider, provider_models } of displayProviders) {
		const id = provider.api_provider_id;
		for (const model of provider_models) {
			if (model.access_scope === "internal" || model.is_unreleased ||
				model.routing_status === "preview" || model.endpoint === "unmapped") continue;
			const sourceId = model.api_provider_id || id;
			const source = sources.get(sourceId);
			if (!source) continue;
			routes.set(sourceId, { id, plan: sourceId === id ? null : resolveMergedPricingPlan(source) });
		}
	}
	if (routes.size < 2) return null;

	const counts = new Map<string, number>();
	let total = 0;
	for (const { providerId, serviceTier, successful3d } of Object.values(stats)) {
		const route = routes.get(providerId);
		if (!route || successful3d == null || !Number.isSafeInteger(successful3d) || successful3d < 0) continue;
		const key = providerRuntimeStatsKey(route.id, route.plan ?? serviceTier);
		counts.set(key, (counts.get(key) ?? 0) + successful3d);
		total += successful3d;
	}
	if (!total) return null;
	return (providerId: string, tier: string) => {
		const count = counts.get(providerRuntimeStatsKey(providerId, tier));
		return count == null ? null : count / total;
	};
}

// undefined omits the entire column. null is a missing sample in a measured model.
export function RoutingShareCell({ share }: { share?: number | null }) {
	const t = useTranslations("Catalogue.modelDetail.routingShare");
	const locale = useLocale();
	if (share === undefined) return null;
	if (share === null) {
		return <TableCell className="py-1 pl-2 pr-4 text-right text-muted-foreground max-sm:hidden">—</TableCell>;
	}
	const percent = new Intl.NumberFormat(locale, { style: "percent", maximumFractionDigits: 1 });
	const label = share > 0 && share < 0.001 ? `<${percent.format(0.001)}`
		: share < 1 && share > 0.999 ? `>${percent.format(0.999)}` : percent.format(share);
	return (
		<TableCell className="py-1 pl-2 pr-4 text-right tabular-nums max-sm:col-span-3 max-sm:p-0">
			<div className="flex items-center justify-end gap-2">
				<span className="text-[11px] text-muted-foreground sm:sr-only">{t("title")}</span>
				<span aria-hidden="true" className="h-1.5 flex-1 overflow-hidden rounded-full bg-muted sm:w-8 sm:flex-none">
					<span className="block h-full rounded-full bg-chart-3" style={{ width: `${(share * 100).toFixed(1)}%` }} />
				</span>
				<bdi className="min-w-12">{label}</bdi>
			</div>
		</TableCell>
	);
}

export function RoutingExplanation() {
	const t = useTranslations("Catalogue.modelDetail.routingShare");
	return (
		<details className="group">
			<summary className="flex w-fit cursor-pointer list-none items-center gap-1 rounded-sm py-1 text-xs font-medium text-muted-foreground hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring">
				{t("how")}
				<ChevronDown aria-hidden="true" className="size-3.5 group-open:rotate-180" />
			</summary>
			<dl className="my-2 grid gap-4 rounded-lg border p-4 text-sm lg:grid-cols-3">
				{([["observed", "scope"], ["balanced", "cost"], ["changes", "adapt"]] as const).map(([title, copy]) => (
					<div key={title}>
						<dt className="mb-1 font-medium">{t(title)}</dt>
						<dd className="text-muted-foreground">{t(copy)}</dd>
					</div>
				))}
			</dl>
		</details>
	);
}
