import { createContext, useContext, useMemo, useState, type ReactNode } from "react";
import { ArrowUpRight, ChartBarBig, ChevronDown, Search } from "lucide-react";
import { Link } from "@/i18n/navigation";
import { useLocale, useTranslations } from "@/i18n/react";
import { localizedBenchmarkConfiguration } from "@/i18n/benchmark-display";
import { Button } from "@/components/ui/button";
import { Callout } from "@/components/ui/callout";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { Accordion, AccordionContent, AccordionItem, AccordionTrigger } from "@/components/ui/accordion";
import { ResultNote, SelfReportedBadge } from "@/components/(data)/benchmark/board/BenchmarkLeaderboard";
import { PublisherLogo } from "@/components/(data)/benchmark/PublisherLogo";
import { publisherHref } from "@/lib/benchmarks/publishers";
import { BenchmarkContext } from "./BenchmarkContext";
import {
	activeEffort,
	buildProfile,
	citationLabel,
	formatBenchmarkValue,
	formatInterval,
	groupByCategory,
	groupByPublisher,
	headlineIndexes,
	profileEfforts,
	publisherDisplayName,
	publisherShortName,
	splitFeaturedPublishers,
	withoutSupersededIndexes,
	rowEffort,
	topPercent,
	type ProfileBenchmark,
	type ProfileRow,
	type PublisherGroup,
} from "@/lib/benchmarks/boardResults";
import { cn } from "@/lib/utils";

const BEST = "best";
const CATEGORY_PREVIEW = 8;

type Translator = ReturnType<typeof useTranslations>;

/** The model the profile belongs to and the effort it shows, so any row can open its neighbours on that benchmark. */
const ProfileModel = createContext<{ modelId?: string; effort: string | null }>({ effort: null });

function configurationLabel(row: ProfileRow, tx: Translator) {
	const effort = rowEffort(row);
	return [effort ? localizedBenchmarkConfiguration(effort, tx as never) : null, row.harness, row.config].filter(Boolean).join(", ");
}

function RankText({ rank, total }: { rank?: number; total?: number }) {
	const t = useTranslations("Catalogue.benchmarks.profile");
	const locale = useLocale();
	if (!rank || !total) return null;
	const percent = topPercent(rank, total);
	return (
		<span className="tabular-nums">
			{t("rankOf", { rank: new Intl.NumberFormat(locale).format(rank), total: new Intl.NumberFormat(locale).format(total) })}
			{percent != null && percent <= 50 ? <span className="text-muted-foreground"> ({t("topPercent", { percent })})</span> : null}
		</span>
	);
}

/** Headline indexes with the model's rank among all ranked models. Only indexes with a value appear. */
export function ModelBenchmarkIndexes({ benchmarks }: { benchmarks: ProfileBenchmark[] }) {
	const t = useTranslations("Catalogue.benchmarks.profile");
	const locale = useLocale();
	const figures = headlineIndexes(benchmarks);
	if (!figures.length) return null;
	return (
		<section aria-labelledby="benchmark-indexes-heading">
			<h3 id="benchmark-indexes-heading" className="text-sm font-medium text-muted-foreground">{t("indexesTitle")}</h3>
			<div className="mt-3 grid grid-cols-2 overflow-hidden rounded-md border sm:grid-cols-3 lg:grid-cols-4">
				{figures.map(({ key, publisher, benchmark }) => (
					<Link
						key={key}
						href={`/benchmarks/${benchmark.benchmarkId}`}
						className="group -mb-px -mr-px min-w-0 border-b border-r p-4 transition-colors hover:bg-muted/30"
					>
						<span className="flex items-center justify-between gap-2 text-sm font-medium">
							<span className="truncate">{t(`indexes.${key}`)}</span>
							<ArrowUpRight className="size-3.5 shrink-0 text-muted-foreground opacity-0 transition-opacity group-hover:opacity-100" />
						</span>
						<span className="flex min-w-0 items-center gap-1.5 text-xs text-muted-foreground"><PublisherLogo publisher={publisher} /><span className="truncate">{publisherShortName(publisher)}</span></span>
						<span className="mt-2 block text-2xl font-semibold tracking-tight tabular-nums">{formatBenchmarkValue(benchmark.primary.score!, benchmark.scale, locale)}</span>
						<span className="mt-0.5 block text-xs"><RankText rank={benchmark.rank} total={benchmark.rankedModels} /></span>
					</Link>
				))}
			</div>
		</section>
	);
}

/**
 * One benchmark result. Inside a publisher's section the row takes the short name and names no source, since the
 * heading does. Speed, price and reliability rows leave out the rank but keep their configuration and alternatives.
 */
function ProfileResultRow({ item, name, showSource = true, showRank = true }: { item: ProfileBenchmark; name?: string; showSource?: boolean; showRank?: boolean }) {
	const t = useTranslations("Catalogue.benchmarks.profile");
	const boardT = useTranslations("Catalogue.benchmarks.board");
	const tx = useTranslations();
	const locale = useLocale();
	const [open, setOpen] = useState(false);
	const { modelId, effort } = useContext(ProfileModel);
	const [inContext, setInContext] = useState(false);
	const canCompare = Boolean(modelId) && item.primary.score != null && (item.rankedModels ?? 0) > 1;
	const primaryConfig = configurationLabel(item.primary, tx);
	const sourceHref = item.primary.link ?? item.primary.sourceUrl;
	// A curated result can link its report without a registered source; cite the linked site then.
	const source = showSource ? citationLabel(item.primary.publisher ?? item.primary.sourceName, sourceHref) : null;
	const interval = item.primary.score == null ? null : formatInterval(item.primary.ciLow, item.primary.ciHigh, item.scale, locale);
	return (
		<li className={cn("border-b py-3", inContext && "md:col-span-2")}>
			<div className="grid grid-cols-[minmax(0,1fr)_auto] items-start gap-x-4 gap-y-1 sm:grid-cols-[minmax(0,1fr)_6rem_11rem]">
				<div className="min-w-0">
					<div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
						<Link href={`/benchmarks/${item.benchmarkId}`} title={name && name !== item.name ? item.name : undefined} className="truncate text-sm font-medium hover:underline">{name ?? item.name}</Link>
						{item.primary.selfReported ? <SelfReportedBadge /> : null}
					</div>
					{primaryConfig || source ? (
						<p className="mt-0.5 truncate text-xs text-muted-foreground">
							{primaryConfig}
							{primaryConfig && source ? ", " : ""}
							{source ? (sourceHref ? <a href={sourceHref} target="_blank" rel="noopener noreferrer" className="hover:text-foreground hover:underline">{source}</a> : source) : null}
						</p>
					) : null}
					<ResultNote note={item.primary.note} />
				</div>
				<div className="text-right">
					<span className="text-sm font-semibold tabular-nums">{item.primary.score == null ? item.primary.scoreText ?? "—" : formatBenchmarkValue(item.primary.score, item.scale, locale)}</span>
					{interval ? <span className="block text-[11px] tabular-nums text-muted-foreground">{interval}</span> : null}
				</div>
				<div className="col-span-2 flex items-start gap-1 text-xs sm:col-span-1 sm:justify-end">
					<span className="flex-1 sm:flex-none">{showRank ? <RankText rank={item.rank} total={item.rankedModels} /> : null}</span>
					{canCompare ? (
						<button type="button" aria-expanded={inContext} aria-label={inContext ? t("context.hide", { benchmark: name ?? item.name }) : t("context.show", { benchmark: name ?? item.name })} title={inContext ? t("context.hide", { benchmark: name ?? item.name }) : t("context.show", { benchmark: name ?? item.name })} onClick={() => setInContext((value) => !value)} className={cn("-mt-0.5 inline-flex size-6 shrink-0 items-center justify-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground", inContext && "bg-muted text-foreground")}>
							<ChartBarBig className="size-3.5" />
						</button>
					) : null}
				</div>
			</div>
			{inContext && modelId ? <BenchmarkContext benchmarkId={item.benchmarkId} modelId={modelId} scale={item.scale} effort={effort} /> : null}
			{item.selfReported?.score != null ? (
				<p className="mt-1.5 flex items-center gap-2 text-xs text-muted-foreground">
					<SelfReportedBadge />
					<span className="tabular-nums">{formatBenchmarkValue(item.selfReported.score, item.scale, locale)}</span>
					{item.selfReported.link ? <a href={item.selfReported.link} target="_blank" rel="noopener noreferrer" className="hover:text-foreground hover:underline">{t("claimSource")}</a> : null}
				</p>
			) : null}
			{item.selfReported?.score != null ? <ResultNote note={item.selfReported.note} /> : null}
			{item.others.length ? (
				<>
					<button type="button" aria-expanded={open} onClick={() => setOpen((value) => !value)} className="mt-1 inline-flex items-center gap-1 text-xs text-muted-foreground hover:text-foreground">
						{open ? boardT("hideConfigurations") : boardT("moreConfigurations", { count: item.others.length })}
						<ChevronDown className={cn("size-3 transition-transform", open && "rotate-180")} />
					</button>
					{open ? (
						<ul className="mt-1.5 space-y-1 border-l pl-3">
							{item.others.map((other) => (
								<li key={other.id} className="flex items-center justify-between gap-4 text-xs">
									<span className="truncate text-muted-foreground">{configurationLabel(other, tx) || boardT("defaultConfiguration")}</span>
									<span className="tabular-nums">{other.score == null ? other.scoreText ?? "—" : formatBenchmarkValue(other.score, item.scale, locale)}</span>
								</li>
							))}
						</ul>
					) : null}
				</>
			) : null}
		</li>
	);
}

function CategoryGroup({ category, items, expandAll }: { category: string; items: ProfileBenchmark[]; expandAll: boolean }) {
	const t = useTranslations("Catalogue.benchmarks.profile");
	const categoryT = useTranslations("Catalogue.benchmarks.categories");
	const [showAll, setShowAll] = useState(false);
	const visible = showAll || expandAll ? items : items.slice(0, CATEGORY_PREVIEW);
	return (
		<section aria-label={categoryT(category as never)}>
			<h4 className="flex items-baseline gap-2 border-b pb-2 text-sm font-semibold">{categoryT(category as never)}<span className="text-xs font-normal text-muted-foreground">{items.length}</span></h4>
			<ul>{visible.map((item) => <ProfileResultRow key={item.benchmarkId} item={item} />)}</ul>
			{!expandAll && items.length > CATEGORY_PREVIEW ? (
				<Button variant="ghost" size="sm" className="mt-1" onClick={() => setShowAll((value) => !value)}>
					{showAll ? t("showFewer") : t("showAllInCategory", { count: items.length })}
					<ChevronDown className={cn("transition-transform", showAll && "rotate-180")} />
				</Button>
			) : null}
		</section>
	);
}

/** A publisher's own charts (the Artificial Analysis and Epoch dashboards), shown in its section. */
export type PublisherCharts = { publisher: string; content: ReactNode };

function hostOf(url: string | undefined) {
	if (!url) return null;
	try {
		return new URL(url).hostname.replace(/^www\./, "");
	} catch {
		return null;
	}
}

function RoleHeading({ children }: { children: ReactNode }) {
	return <h5 className="pt-4 text-xs font-medium text-muted-foreground">{children}</h5>;
}

function usePublisherTitle(group: PublisherGroup) {
	const t = useTranslations("Catalogue.benchmarks.profile");
	return group.publisher ?? (group.kind === "claims" ? t("publishers.claims") : t("publishers.other"));
}

/** A section's heading. `linked` makes the publisher's name lead to its page; inside an accordion trigger it can't. */
function PublisherTitle({ group, linked = false }: { group: PublisherGroup; linked?: boolean }) {
	const t = useTranslations("Catalogue.benchmarks.profile");
	const title = usePublisherTitle(group);
	return (
		<span className="flex min-w-0 items-center gap-2 text-base font-semibold">
			{group.publisher ? <PublisherLogo publisher={group.publisher} size="md" /> : null}
			{linked && group.publisher ? <Link href={publisherHref(group.publisher)} className="truncate hover:underline">{title}</Link> : <span className="truncate">{title}</span>}
			<span className="shrink-0 text-xs font-normal text-muted-foreground">{t("resultsCount", { count: group.count })}</span>
		</span>
	);
}

function PublisherSection({ group, expandAll, charts }: { group: PublisherGroup; expandAll: boolean; charts?: ReactNode }) {
	const title = usePublisherTitle(group);
	const host = hostOf(group.url);
	return (
		<section aria-label={title}>
			<div className="flex items-baseline justify-between gap-4 border-b pb-2">
				<h4 className="min-w-0"><PublisherTitle group={group} linked /></h4>
				{host ? (
					<a href={group.url} target="_blank" rel="noopener noreferrer" className="hidden shrink-0 items-center gap-1 text-xs text-muted-foreground hover:text-foreground hover:underline sm:inline-flex">
						{host}
						<ArrowUpRight className="size-3" />
					</a>
				) : null}
			</div>
			<PublisherResults group={group} expandAll={expandAll} charts={charts} />
		</section>
	);
}

/**
 * Every publisher past the featured ones, each collapsed to its heading until opened. A search opens every
 * publisher with a match, so no result hides behind a closed row.
 */
function MorePublishers({ groups, expandAll, chartsFor }: { groups: PublisherGroup[]; expandAll: boolean; chartsFor: (publisher: string | null) => ReactNode }) {
	const t = useTranslations("Catalogue.benchmarks.profile");
	const [open, setOpen] = useState<string[]>([]);
	const keyOf = (group: PublisherGroup) => group.publisher ?? group.kind;
	const results = groups.reduce((total, group) => total + group.count, 0);
	return (
		<section aria-labelledby="more-publishers-heading">
			<h4 id="more-publishers-heading" className="flex items-baseline gap-2 border-b pb-2 text-base font-semibold">
				{t("publishers.more")}
				<span className="text-xs font-normal text-muted-foreground">{t("publishers.moreCount", { publishers: groups.length, results })}</span>
			</h4>
			<Accordion type="multiple" value={expandAll ? groups.map(keyOf) : open} onValueChange={(value: string[]) => { if (!expandAll) setOpen(value); }}>
				{groups.map((group) => (
					<AccordionItem key={keyOf(group)} value={keyOf(group)}>
						<AccordionTrigger className="py-3 hover:no-underline"><PublisherTitle group={group} /></AccordionTrigger>
						<AccordionContent disableAnimation className="pb-4">
							{group.publisher || group.url ? (
								<p className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted-foreground">
									{group.publisher ? <Link href={publisherHref(group.publisher)} className="hover:text-foreground hover:underline">{t("publishers.viewPublisher", { publisher: group.publisher })}</Link> : null}
									{group.url ? (
										<a href={group.url} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 hover:text-foreground hover:underline">
											{hostOf(group.url)}
											<ArrowUpRight className="size-3" />
										</a>
									) : null}
								</p>
							) : null}
							<PublisherResults group={group} expandAll={expandAll} charts={chartsFor(group.publisher)} />
						</AccordionContent>
					</AccordionItem>
				))}
			</Accordion>
		</section>
	);
}

function PublisherResults({ group, expandAll, charts }: { group: PublisherGroup; expandAll: boolean; charts?: ReactNode }) {
	const t = useTranslations("Catalogue.benchmarks.profile");
	const [showAll, setShowAll] = useState(false);
	// Indexes always show; evaluations fill the rest of the preview, at least four.
	const preview = Math.max(CATEGORY_PREVIEW - group.indexes.length, 4);
	const collapsible = !expandAll && group.evaluations.length > preview;
	const evaluations = showAll || !collapsible ? group.evaluations : group.evaluations.slice(0, preview);
	const roles = [group.indexes, group.evaluations, group.performance].filter((items) => items.length).length;
	const showSource = group.kind !== "publisher";
	const name = (item: ProfileBenchmark) => (group.kind === "publisher" ? publisherDisplayName(item.name, group.names) : undefined);
	return (
		<>
			{group.kind === "claims" ? <p className="pt-2 text-xs text-muted-foreground">{t("publishers.claimsNote")}</p> : null}
			{group.indexes.length ? (
				<>
					{roles > 1 ? <RoleHeading>{t("publishers.indexes")}</RoleHeading> : null}
					<ul className="md:grid md:grid-cols-2 md:gap-x-10">{group.indexes.map((item) => <ProfileResultRow key={item.benchmarkId} item={item} name={name(item)} showSource={showSource} />)}</ul>
				</>
			) : null}
			{group.evaluations.length ? (
				<>
					{roles > 1 ? <RoleHeading>{t("publishers.evaluations")}</RoleHeading> : null}
					<ul className="md:grid md:grid-cols-2 md:gap-x-10">{evaluations.map((item) => <ProfileResultRow key={item.benchmarkId} item={item} name={name(item)} showSource={showSource} />)}</ul>
					{collapsible ? (
						<Button variant="ghost" size="sm" className="mt-1" onClick={() => setShowAll((value) => !value)}>
							{showAll ? t("showFewer") : t("showAllInCategory", { count: group.count })}
							<ChevronDown className={cn("transition-transform", showAll && "rotate-180")} />
						</Button>
					) : null}
				</>
			) : null}
			{group.performance.length ? (
				<>
					<RoleHeading>{t("publishers.performance")}</RoleHeading>
					{/* Unranked, so speed and price don't read as capability; each keeps its configuration. */}
					<ul className="md:grid md:grid-cols-2 md:gap-x-10">{group.performance.map((item) => <ProfileResultRow key={item.benchmarkId} item={item} name={name(item)} showSource={showSource} showRank={false} />)}</ul>
				</>
			) : null}
			{charts ? (
				<Accordion type="single" className="mt-2 border-t">
					<AccordionItem value="charts" className="border-0">
						<AccordionTrigger className="py-3 text-sm font-medium hover:no-underline">{t("publishers.charts")}</AccordionTrigger>
						<AccordionContent disableAnimation className="space-y-8 pt-1">{charts}</AccordionContent>
					</AccordionItem>
				</Accordion>
			) : null}
		</>
	);
}

type ProfileView = "publisher" | "category";

/** The model's indexes, then every benchmark result grouped by publisher (or by category). */
export function ModelBenchmarkProfile({ rows, charts = [], modelId }: { rows: ProfileRow[]; charts?: PublisherCharts[]; modelId?: string }) {
	const t = useTranslations("Catalogue.benchmarks.profile");
	const gridT = useTranslations("Catalogue.models.detail.benchmarkGrid");
	const tx = useTranslations();
	const [view, setView] = useState<ProfileView>("publisher");
	const [selectedEffort, setEffort] = useState<string | null>(null);
	const [query, setQuery] = useState("");
	const efforts = useMemo(() => profileEfforts(rows), [rows]);
	// New rows may not offer the last choice; fall back to best effort rather than filtering everything out.
	const effort = activeEffort(efforts, selectedEffort);
	const all = useMemo(() => buildProfile(rows), [rows]);
	// Older index versions go before search, so searching "v4" can't bring back a superseded version and both views agree.
	// The current version comes from every result, so an effort filter can't bring back v4 when v5 lacks that effort.
	const benchmarks = useMemo(() => withoutSupersededIndexes(effort ? buildProfile(rows, effort) : all, all), [rows, effort, all]);
	const normalizedQuery = query.trim().toLocaleLowerCase();
	const filtered = normalizedQuery ? benchmarks.filter((item) => `${item.name} ${item.benchmarkId} ${item.primary.publisher ?? ""}`.toLocaleLowerCase().includes(normalizedQuery)) : benchmarks;
	const groups = groupByCategory(filtered);
	const publishers = groupByPublisher(filtered);
	const { featured, rest } = splitFeaturedPublishers(publishers);
	const hasClaims = benchmarks.some((item) => item.selfReported);
	// Each publisher's charts go in its section; charts whose publisher has no section here go at the end.
	const placedCharts = new Set(view === "publisher" ? publishers.flatMap((group) => (group.publisher ? [group.publisher] : [])) : []);
	const chartsFor = (publisher: string | null) => {
		const matching = charts.filter((chart) => chart.publisher === publisher);
		return matching.length ? <>{matching.map((chart) => <div key={chart.publisher}>{chart.content}</div>)}</> : undefined;
	};
	const looseCharts = charts.filter((chart) => !placedCharts.has(chart.publisher));

	return (
		<ProfileModel.Provider value={{ modelId, effort }}>
		<div className="space-y-8">
			<ModelBenchmarkIndexes benchmarks={all} />
			<section aria-labelledby="benchmark-results-heading" className="space-y-4">
				<div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
					<div>
						<h3 id="benchmark-results-heading" className="text-lg font-semibold">{t("allResults")}</h3>
						<p className="text-sm text-muted-foreground">{t("resultsCount", { count: benchmarks.length })}</p>
					</div>
					<div className="flex w-full min-w-0 flex-wrap gap-2 sm:flex-1 sm:justify-end">
						<ToggleGroup type="single" variant="outline" spacing={0} value={view} onValueChange={(value: string) => { if (value === "publisher" || value === "category") setView(value); }} aria-label={t("groupBy")} className="shrink-0">
							<ToggleGroupItem value="publisher" className="px-3">{t("byPublisher")}</ToggleGroupItem>
							<ToggleGroupItem value="category" className="px-3">{t("byCategory")}</ToggleGroupItem>
						</ToggleGroup>
						<div className="relative min-w-40 flex-1 sm:w-56 sm:flex-none">
							<Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
							<Input aria-label={t("searchBenchmarks")} placeholder={t("searchBenchmarks")} value={query} onChange={(event) => setQuery(event.target.value)} className="pl-9" />
						</div>
						{efforts.length > 1 ? (
							<Select value={effort ?? BEST} onValueChange={(value: string) => setEffort(value === BEST ? null : value)}>
								<SelectTrigger aria-label={t("effort")} className="w-52 shrink-0"><SelectValue>{effort ? localizedBenchmarkConfiguration(effort, tx as never) : t("bestEffort")}</SelectValue></SelectTrigger>
								<SelectContent align="end" alignItemWithTrigger={false}>
									<SelectItem value={BEST}>{t("bestEffort")}</SelectItem>
									{efforts.map((value) => <SelectItem key={value} value={value}>{localizedBenchmarkConfiguration(value, tx as never)}</SelectItem>)}
								</SelectContent>
							</Select>
						) : null}
					</div>
				</div>
				{hasClaims ? <Callout tone="info">{t("independentFirst")}</Callout> : null}
				{!groups.length ? (
					<p className="py-6 text-sm text-muted-foreground">{effort && !normalizedQuery ? t("noEffortResults") : t("noMatches")}</p>
				) : view === "publisher" ? (
					<div className="space-y-10">
						{featured.map((group) => <PublisherSection key={group.publisher ?? group.kind} group={group} expandAll={Boolean(normalizedQuery)} charts={chartsFor(group.publisher)} />)}
						{rest.length ? <MorePublishers groups={rest} expandAll={Boolean(normalizedQuery)} chartsFor={chartsFor} /> : null}
					</div>
				) : (
					<div className="grid gap-x-10 gap-y-8 xl:grid-cols-2">
						{groups.map((group) => <CategoryGroup key={group.category} category={group.category} items={group.items} expandAll={Boolean(normalizedQuery)} />)}
					</div>
				)}
			</section>
			{looseCharts.length ? (
				<section aria-label={gridT("dashboardCharts")}>
					<Accordion className="border-t" type="single">
						<AccordionItem value="dashboards" className="border-0">
							<AccordionTrigger className="py-4 text-lg font-semibold hover:no-underline">{gridT("dashboardCharts")}</AccordionTrigger>
							<AccordionContent disableAnimation className="space-y-8 pt-1">{looseCharts.map((chart) => <div key={chart.publisher}>{chart.content}</div>)}</AccordionContent>
						</AccordionItem>
					</Accordion>
				</section>
			) : null}
		</div>
		</ProfileModel.Provider>
	);
}
