import { Empty, EmptyDescription, EmptyHeader } from "@/components/ui/empty";
import { SettingsResourceQuery } from "@/components/(gateway)/settings/PrivateSettingsQuery";
import type { SettingsByokInitialData } from "@/lib/fetchers/internal/settingsTypes";
import { Link } from "@/i18n/navigation";
import { useLocale, useTranslations } from "@/i18n/react";
import { getLocalizedDocsHref } from "@/lib/docs";
import { ArrowUpRight, ChevronDown, Search } from "lucide-react";
import ByokProviderRow from "@/components/(gateway)/settings/byok/ByokProviderRow";
import ResetWindowHover from "@/components/(gateway)/settings/byok/ResetWindowHover";
import SettingsPageHeader from "@/components/(gateway)/settings/SettingsPageHeader";
import { Button } from "@/components/ui/button";
import { useRef, useState } from "react";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { Input } from "@/components/ui/input";
import { providerGroups } from "./providers";

const BYOK_MONTHLY_FREE_REQUESTS = 250_000;
const BYOK_FEE_PERCENT = 2.5;
const BYOK_GUIDE_HREF = "https://phaseo.app/docs/v1/guides/routing-and-fallbacks#byok-considerations";

export default function BYOKPage() {
	const locale = useLocale();
	const t = useTranslations("SettingsUI");
	return (
		<div className="min-w-0 space-y-8">
			<SettingsPageHeader
				title={t("headers.byok")}
				description={t("headers.byokDescription")}
				actions={
					<Button asChild variant="outline" size="sm" className="w-full sm:w-auto">
						<Link href={getLocalizedDocsHref(locale, BYOK_GUIDE_HREF)} target="_blank" rel="noreferrer">
							{t("settingsRouteCopy.routingGuide")}
							<ArrowUpRight className="ml-1 h-4 w-4" />
						</Link>
					</Button>
				}
			/>

			<SettingsResourceQuery resource="byok">{(initialData) => <ByokProvidersSection initialData={initialData} />}</SettingsResourceQuery>
		</div>
	);
}

function ByokProvidersSection({ initialData }: { initialData: SettingsByokInitialData }) {
	const t = useTranslations("SettingsUI");
	const locale = useLocale();
	if (!initialData.workspaceId) {
		return (
			<Empty className="rounded-xl border border-dashed border-border/80 p-8">
				<EmptyHeader>
					<EmptyDescription>{t("headers.byokWorkspaceRequired")}</EmptyDescription>
				</EmptyHeader>
			</Empty>
		);
	}

	const format = new Intl.NumberFormat(locale).format;
	const reset = new Date(initialData.nextMonthStartIso);
	const used = initialData.monthlyRequestCount;
	const limit = BYOK_MONTHLY_FREE_REQUESTS;
	const paid = Math.max(0, used - limit);
	return (
		<div className="space-y-4">
			<section className="space-y-2 border-b pb-4">
				<div className="flex flex-wrap items-center justify-between gap-2">
					<h2 className="text-base font-semibold">{t("byokPageCopy.usage")}</h2>
					<span className="text-xs text-muted-foreground">
						{t("byokPageCopy.usageResetsAt")}{" "}
						{Number.isNaN(reset.getTime()) ? t("byokPageCopy.unknownDate") : (
							<ResetWindowHover iso={initialData.nextMonthStartIso} triggerText={new Intl.DateTimeFormat(locale, { day: "numeric", month: "short", timeZone: "UTC" }).format(reset) + " UTC"} />
						)}
					</span>
				</div>
				<div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1 text-sm tabular-nums">
					<span><strong className="font-semibold">{format(used)}</strong> <span className="text-muted-foreground">/ {t("byokPageCopy.included", { count: format(limit) })}</span></span>
					<span className="text-xs text-muted-foreground">{paid
						? t("byokPageCopy.over", { count: format(paid) })
						: t("byokPageCopy.remaining", { count: format(limit - used) })}</span>
				</div>
				<div role="meter" aria-label={t("byok.monthlyUsage")} aria-valuenow={Math.min(used, limit)} aria-valuemin={0} aria-valuemax={limit} className="h-1 overflow-hidden rounded-full bg-muted">
					<div className="h-full rounded-full bg-foreground" style={{ width: Math.min(100, used / limit * 100) + "%" }} />
				</div>
				<Collapsible className="text-xs text-muted-foreground">
					<CollapsibleTrigger className="group flex cursor-pointer items-center gap-1 hover:text-foreground">
						{t("byokPageCopy.billing")} <ChevronDown className="size-3 group-aria-expanded:rotate-180" />
					</CollapsibleTrigger>
					<CollapsibleContent>
						<p className="mt-2 max-w-3xl leading-relaxed">{t("byokPageCopy.monthlyUsageDescription", { freeRequests: format(limit), feePercent: format(BYOK_FEE_PERCENT) })}</p>
					</CollapsibleContent>
				</Collapsible>
			</section>

			<section className="space-y-2">
				<div className="px-1">
					<h2 className="text-base font-semibold">{t("byok.providerKeys")}</h2>
					<p className="mt-1 text-xs text-muted-foreground">
						{t("byokPageCopy.providerKeysDescription")}
					</p>
					<p className="mt-1 text-xs text-muted-foreground">
						{t("byokPageCopy.batchJobsNote")}
					</p>
				</div>

				<ProviderList data={initialData} />
			</section>
		</div>
	);
}

function ProviderList({ data }: { data: SettingsByokInitialData }) {
	const t = useTranslations("SettingsUI.byokPageCopy");
	const locale = useLocale();
	const [search, setSearch] = useState("");
	const list = useRef<HTMLDivElement>(null);
	const { keys, connected, available, unavailable } = providerGroups(data, search, locale);

	function group(rows: typeof connected, heading?: string) {
		if (!rows.length) return null;
		return (
			<section className="space-y-2">
				{heading && <h3 className="px-1 text-sm font-medium">{heading} <span className="ms-1 text-xs font-normal text-muted-foreground tabular-nums">{rows.length}</span></h3>}
				<div className="divide-y rounded-md border">
					{rows.map(provider => <ByokProviderRow key={provider.id} provider={provider} entries={keys.get(provider.id) ?? []} />)}
				</div>
			</section>
		);
	}

	return (
		<div ref={list} className="space-y-5 pt-2">
			<div className="sticky top-[calc(var(--site-header-height,3.75rem)+var(--site-notice-height,0px)+58px)] z-[9] -mt-2.5 bg-background py-2.5 lg:top-[calc(var(--site-header-height,3.75rem)+var(--site-notice-height,0px)+1px)]">
				<Search className="pointer-events-none absolute start-3 top-5 size-4 text-muted-foreground" />
				<Input type="search" value={search} placeholder={t("search")} aria-label={t("search")} className="ps-9"
					onChange={event => {
						const bar = event.currentTarget.parentElement;
						if (list.current && bar) {
							const distance = list.current.getBoundingClientRect().top - bar.getBoundingClientRect().top - 2;
							if (distance < 0) window.scrollBy(0, distance);
						}
						setSearch(event.target.value);
					}}
				/>
			</div>
			{!connected.length && !available.length && !unavailable.length && <p role="status" className="p-4 text-center text-sm text-muted-foreground">{t("empty")}</p>}
			{group(connected, t("connected"))}
			{group(available, t("providers"))}
			{unavailable.length > 0 && (
				<Collapsible className="space-y-2">
					<CollapsibleTrigger className="group flex w-full items-center gap-2 border-t px-1 pt-4 pb-1 text-sm font-medium text-muted-foreground hover:text-foreground">
						<ChevronDown className="size-4 -rotate-90 transition-transform group-aria-expanded:rotate-0 motion-reduce:transition-none" />
						{t("unavailable")} <span className="text-xs font-normal tabular-nums">{unavailable.length}</span>
					</CollapsibleTrigger>
					<CollapsibleContent>{group(unavailable)}</CollapsibleContent>
				</Collapsible>
			)}
		</div>
	);
}
