import { useSuspenseQuery } from "@tanstack/react-query";
import { useParams } from "@tanstack/react-router";
import { ExternalLink } from "lucide-react";
import { Link } from "@/i18n/navigation";
import { useLocale, useTranslations } from "@/i18n/react";
import { getLocale, getTranslations } from "@/i18n/server";
import { Logo } from "@/components/Logo";
import { JsonLdScript } from "@/components/seo/JsonLdScript";
import { PublisherLogo } from "@/components/(data)/benchmark/PublisherLogo";
import { relativeAge } from "@/components/(data)/benchmarks/BenchmarksDirectory";
import { buildLocalizedPageMetadata } from "@/lib/auth/localized-metadata";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { SelfReportedBadge } from "@/components/(data)/benchmark/board/BenchmarkLeaderboard";
import { formatBenchmarkValue, formatInterval, niceTicks, publisherDisplayName, unitKind, visibleLabColour, type BenchmarkScale, type PublisherRole } from "@/lib/benchmarks/boardResults";
import { cn } from "@/lib/utils";
import { leadBoards, publisherBoards, type PublisherBoard } from "@/lib/benchmarks/publishers";
import { fetchFrontendBenchmarkDirectory } from "@/lib/fetchers/frontend/fetchPublicCatalog";
import { notFound } from "@/lib/navigation";
import { absoluteUrl } from "@/lib/seo";
import type { PageMetadata } from "@/lib/seo/metadataTypes";
import type { RouteMetadataInput } from "@/lib/start/metadata";
import { publisherPageQuery, type PublisherLeadBoard, type PublisherPageData } from "./page.functions";

const ROLES: PublisherRole[] = ["index", "evaluation", "performance"];

export async function getPublisherMetadata({ params }: RouteMetadataInput): Promise<PageMetadata> {
	const locale = await getLocale();
	const t = await getTranslations("Catalogue.benchmarks.publisherPage");
	const slug = params.publisherId ?? "";
	// The directory alone names the publisher and its lead boards; the page's own data adds their leaders.
	const found = publisherBoards(await fetchFrontendBenchmarkDirectory().catch(() => []), slug);
	const pathname = `/benchmarks/publishers/${slug}`;
	if (!found) return buildLocalizedPageMetadata({ locale: locale as never, pathname, title: t("fallbackTitle"), description: t("indexDescription") });
	const leads = leadBoards(found.boards);
	return buildLocalizedPageMetadata({
		locale: locale as never,
		pathname,
		title: t("metadataTitle", { publisher: found.publisher }),
		description: t("metadataDescription", { publisher: found.publisher, count: found.boards.length, lead: leads[0]?.name ?? found.boards[0]?.name ?? "" }),
		keywords: [found.publisher, `${found.publisher} benchmarks`, `${found.publisher} leaderboard`, ...leads.map((board) => board.name), "AI benchmarks", "Phaseo"],
	});
}

/** The names a publisher's boards may be tagged with, for trimming them inside its own page. */
function boardNames(data: PublisherPageData) {
	return [data.publisher, ...new Set(data.boards.flatMap((board) => (board.sourceName ? [board.sourceName] : [])))];
}

function LeadBoard({ board, names }: { board: PublisherLeadBoard; names: string[] }) {
	const t = useTranslations("Catalogue.benchmarks.publisherPage");
	const boardT = useTranslations("Catalogue.benchmarks.board");
	const locale = useLocale();
	const number = new Intl.NumberFormat(locale);
	return (
		<section aria-labelledby={`lead-${board.id}`} className="min-w-0">
			<div className="flex items-baseline justify-between gap-3 border-b pb-2">
				<h3 id={`lead-${board.id}`} className="truncate text-sm font-semibold">
					<Link href={`/benchmarks/${board.id}`} title={board.name} className="hover:underline">{publisherDisplayName(board.name, names)}</Link>
				</h3>
				<span className="shrink-0 text-xs tabular-nums text-muted-foreground">{boardT("modelCount", { count: board.models, formatted: number.format(board.models) })}</span>
			</div>
			<ol>
				{board.leaders.map((leader) => (
					<li key={leader.modelId} className="flex items-center gap-3 border-b py-2 text-sm">
						<span className="w-6 shrink-0 text-right text-xs tabular-nums text-muted-foreground">{leader.rank ?? "—"}</span>
						<span className="relative size-5 shrink-0 overflow-hidden rounded-[4px] bg-muted"><Logo id={leader.organisationId ?? leader.modelId} alt="" fill className="object-contain p-0.5" /></span>
						<span className="min-w-0 flex-1">
							<span className="flex min-w-0 items-center gap-2"><Link href={`/models/${leader.modelId}`} className="truncate hover:underline">{leader.modelName}</Link>{leader.selfReported ? <SelfReportedBadge /> : null}</span>
							<span aria-hidden className="mt-1 block h-1.5 rounded-sm bg-muted">
								<span className="block h-full rounded-sm" style={{ width: `${leader.barWidth}%`, backgroundColor: visibleLabColour(leader.organisationColour) ?? "var(--foreground)", opacity: 0.85 }} />
							</span>
						</span>
						<span className="shrink-0 text-right">
							<span className="block font-semibold tabular-nums">{formatBenchmarkValue(leader.score, board, locale)}</span>
							{formatInterval(leader.ciLow, leader.ciHigh, board, locale) ? <span className="block text-[11px] tabular-nums text-muted-foreground">{formatInterval(leader.ciLow, leader.ciHigh, board, locale)}</span> : null}
						</span>
					</li>
				))}
			</ol>
			<Link href={`/benchmarks/${board.id}`} className="mt-2 inline-block text-xs text-muted-foreground hover:text-foreground hover:underline">{t("fullLeaderboard")}</Link>
		</section>
	);
}

/** The scale a ranked chart draws on: every score and interval bound, padded, kept within 0–100% for percentages. */
function rankedDomain(ranked: PublisherLeadBoard["ranked"], scale: BenchmarkScale): [number, number] {
	const values = ranked.flatMap((item) => [item.score, item.ciLow ?? item.score, item.ciHigh ?? item.score]);
	const low = Math.min(...values);
	const high = Math.max(...values);
	const pad = (high - low) * 0.08 || Math.abs(high) * 0.05 || 1;
	return unitKind(scale) === "percent" ? [Math.max(0, low - pad), Math.min(100, high + pad)] : [low - pad, high + pad];
}

/**
 * The top models on one of the publisher's lead boards, best first, each as a dot at its score with a line across
 * the confidence interval the publisher reports. A ranked list stays readable where a scatter of hundreds doesn't.
 */
function RankedChart({ leads, names }: { leads: PublisherLeadBoard[]; names: string[] }) {
	const t = useTranslations("Catalogue.benchmarks.publisherPage");
	const boardT = useTranslations("Catalogue.benchmarks.board");
	const locale = useLocale();
	const charted = leads.filter((board) => board.ranked.length >= 3);
	const [selectedId, setSelectedId] = useState<string | null>(null);
	const board = charted.find((item) => item.id === selectedId) ?? charted[0];
	if (!board) return null;
	const scale: BenchmarkScale = { unit: board.unit ?? null, type: board.type ?? null, higherIsBetter: board.higherIsBetter };
	const [min, max] = rankedDomain(board.ranked, scale);
	const at = (value: number) => ((value - min) / (max - min || 1)) * 100;
	const ticks = niceTicks(min, max, 5).filter((tick) => tick >= min && tick <= max);
	const hasIntervals = board.ranked.some((item) => item.ciLow != null && item.ciHigh != null);
	const columns = "grid grid-cols-[1.25rem_minmax(0,7rem)_minmax(0,1fr)_3.75rem] items-center gap-x-2 sm:grid-cols-[1.5rem_minmax(0,13rem)_minmax(0,1fr)_4.5rem] sm:gap-x-3";
	const gridlines = ticks.map((tick) => <span key={tick} aria-hidden className="absolute inset-y-0 w-px bg-border/60" style={{ left: `${at(tick)}%` }} />);
	return (
		<section aria-labelledby="publisher-ranked-chart" className="space-y-4">
			<div>
				<h2 id="publisher-ranked-chart" className="text-xl font-semibold tracking-tight">{t("chartTitle", { count: board.ranked.length })}</h2>
				<p className="mt-1 text-sm text-muted-foreground">{t("rankedHelp")}{hasIntervals ? ` ${t("rankedIntervals")}` : ""}</p>
			</div>
			{charted.length > 1 ? (
				<div role="group" aria-label={t("chartBoard")} className="flex flex-wrap gap-1">
					{charted.map((item) => (
						<Button key={item.id} type="button" size="sm" variant="ghost" aria-pressed={item.id === board.id} onClick={() => setSelectedId(item.id)} className={cn("h-7 rounded-md px-2.5 text-xs", item.id === board.id ? "bg-muted text-foreground" : "text-muted-foreground")}>
							{publisherDisplayName(item.name, names)}
						</Button>
					))}
				</div>
			) : null}
			<div className="rounded-md border px-3 py-3 sm:px-4">
				<ol>
					{board.ranked.map((item) => {
						const colour = visibleLabColour(item.organisationColour) ?? "var(--foreground)";
						const interval = formatInterval(item.ciLow, item.ciHigh, scale, locale);
						const value = formatBenchmarkValue(item.score, scale, locale);
						return (
							<li key={item.modelId} className={cn(columns, "h-8 text-xs")} title={interval ? `${item.modelName}: ${value} (${interval})` : `${item.modelName}: ${value}`}>
								<span className="text-right tabular-nums text-muted-foreground">{item.rank ?? "—"}</span>
								<Link href={`/models/${item.modelId}`} className="flex min-w-0 items-center gap-2 hover:underline">
									<span className="relative hidden size-4 shrink-0 overflow-hidden rounded-[3px] bg-muted sm:block"><Logo id={item.organisationId ?? item.modelId} alt="" fill className="object-contain p-px" /></span>
									<span className="truncate">{item.modelName}</span>{item.selfReported ? <SelfReportedBadge className="hidden sm:inline-flex" /> : null}
								</Link>
								<span aria-hidden className="relative h-full">
									{gridlines}
									{item.ciLow != null && item.ciHigh != null ? (
										<span className="absolute top-1/2 h-0.5 -translate-y-1/2 rounded-sm" style={{ left: `${at(Math.max(min, item.ciLow))}%`, width: `${Math.max(0.5, at(Math.min(max, item.ciHigh)) - at(Math.max(min, item.ciLow)))}%`, backgroundColor: colour, opacity: 0.45 }} />
									) : null}
									<span className="absolute top-1/2 size-2.5 -translate-x-1/2 -translate-y-1/2 rounded-full border border-background" style={{ left: `${at(item.score)}%`, backgroundColor: colour }} />
								</span>
								<span className="text-right font-medium tabular-nums">{value}</span>
							</li>
						);
					})}
				</ol>
				<div aria-hidden className={cn(columns, "mt-1 border-t pt-1.5 text-[11px] text-muted-foreground")}>
					<span />
					<span className="truncate">{board.higherIsBetter ? boardT("higherIsBetter") : boardT("lowerIsBetter")}</span>
					<span className="relative h-4">
						{ticks.map((tick) => <span key={tick} className="absolute -translate-x-1/2 tabular-nums" style={{ left: `${at(tick)}%` }}>{formatBenchmarkValue(tick, scale, locale)}</span>)}
					</span>
					<span />
				</div>
			</div>
			<Link href={`/benchmarks/${board.id}`} className="inline-block text-xs text-muted-foreground hover:text-foreground hover:underline">{t("fullLeaderboard")}</Link>
		</section>
	);
}

function BoardList({ boards, names }: { boards: PublisherBoard[]; names: string[] }) {
	const categoryT = useTranslations("Catalogue.benchmarks.categories");
	const boardT = useTranslations("Catalogue.benchmarks.board");
	const locale = useLocale();
	const number = new Intl.NumberFormat(locale);
	return (
		<ul className="grid sm:grid-cols-2 sm:gap-x-10">
			{boards.map((board) => (
				<li key={board.id} className="border-b">
					<Link href={`/benchmarks/${board.id}`} title={board.name} className="group flex items-baseline justify-between gap-3 py-2.5">
						<span className="min-w-0">
							<span className="block truncate text-sm group-hover:underline">{publisherDisplayName(board.name, names)}</span>
							<span className="block truncate text-xs text-muted-foreground">{categoryT(board.category)}</span>
						</span>
						<span className="shrink-0 text-xs tabular-nums text-muted-foreground">{boardT("modelCount", { count: board.models, formatted: number.format(board.models) })}</span>
					</Link>
				</li>
			))}
		</ul>
	);
}

function Stat({ label, value }: { label: string; value: string }) {
	return (
		<div className="min-w-0">
			<dt className="text-xs text-muted-foreground">{label}</dt>
			<dd className="mt-0.5 text-lg font-semibold tabular-nums">{value}</dd>
		</div>
	);
}

/** A benchmark publisher's page: who they are, their indexes' leaders and every board they publish. */
export default function PublisherPage() {
	const t = useTranslations("Catalogue.benchmarks.publisherPage");
	const tBench = useTranslations("Catalogue.benchmarks");
	const groupT = useTranslations("Catalogue.benchmarks.profile.publishers");
	const tNav = useTranslations("Common.nav");
	const locale = useLocale();
	const { publisherId } = useParams({ from: "/{-$locale}/_dashboard/benchmarks/publishers/$publisherId/" });
	const { data } = useSuspenseQuery(publisherPageQuery(publisherId));
	if (!data) notFound();
	const number = new Intl.NumberFormat(locale);
	const names = boardNames(data);
	const groups = ROLES.map((role) => ({ role, boards: data.boards.filter((board) => board.role === role) })).filter((group) => group.boards.length);
	const groupTitle = (role: PublisherRole) => (role === "index" ? groupT("indexes") : role === "evaluation" ? groupT("evaluations") : groupT("performance"));
	const path = `/benchmarks/publishers/${data.slug}`;
	const description = t("metadataDescription", { publisher: data.publisher, count: data.boards.length, lead: data.leads[0]?.name ?? data.boards[0]?.name ?? "" });
	const structuredData = {
		"@context": "https://schema.org",
		"@type": "CollectionPage",
		name: t("metadataTitle", { publisher: data.publisher }),
		description,
		url: absoluteUrl(path),
		about: { "@type": "Organization", name: data.publisher, ...(data.website ? { url: data.website } : {}) },
		mainEntity: {
			"@type": "ItemList",
			numberOfItems: data.boards.length,
			itemListElement: data.boards.map((board, index) => ({ "@type": "ListItem", position: index + 1, name: board.name, url: absoluteUrl(`/benchmarks/${board.id}`) })),
		},
	};
	const breadcrumb = {
		"@context": "https://schema.org",
		"@type": "BreadcrumbList",
		itemListElement: [
			{ "@type": "ListItem", position: 1, name: tNav("home"), item: absoluteUrl("/") },
			{ "@type": "ListItem", position: 2, name: tBench("title"), item: absoluteUrl("/benchmarks") },
			{ "@type": "ListItem", position: 3, name: t("indexTitle"), item: absoluteUrl("/benchmarks/publishers") },
			{ "@type": "ListItem", position: 4, name: data.publisher, item: absoluteUrl(path) },
		],
	};
	const updated = relativeAge(data.updatedAt ?? undefined, locale);
	return (
		<>
			<JsonLdScript id="benchmark-publisher-schema" data={structuredData} />
			<JsonLdScript id="benchmark-publisher-breadcrumb-schema" data={breadcrumb} />
			<div className="container mx-auto space-y-10 px-4 py-6 md:py-8">
				<header className="space-y-5">
					<nav aria-label={t("breadcrumb")} className="text-xs text-muted-foreground">
						<Link href="/benchmarks" className="hover:text-foreground hover:underline">{tBench("title")}</Link>
						<span aria-hidden className="mx-1.5">/</span>
						<Link href="/benchmarks/publishers" className="hover:text-foreground hover:underline">{t("indexTitle")}</Link>
					</nav>
					<div className="flex flex-wrap items-start justify-between gap-4">
						<div className="flex min-w-0 items-center gap-4">
							<span className="flex size-16 shrink-0 items-center justify-center rounded-md border border-border/70 bg-card/40"><PublisherLogo publisher={data.publisher} size="lg" /></span>
							<div className="min-w-0">
								<h1 className="text-2xl font-semibold tracking-tight md:text-3xl">{data.publisher}</h1>
								<p className="mt-1.5 text-sm text-muted-foreground">{t("subtitle", { publisher: data.publisher })}</p>
							</div>
						</div>
						{data.website ? (
							<a href={data.website} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1.5 rounded-md border px-3 py-1.5 text-sm hover:bg-muted">
								{t("website", { host: new URL(data.website).hostname.replace(/^www\./, "") })}
								<ExternalLink className="size-3.5" />
							</a>
						) : null}
					</div>
					<dl className="grid max-w-xl grid-cols-3 gap-4">
						<Stat label={t("benchmarks")} value={number.format(data.boards.length)} />
						<Stat label={t("largestBoard")} value={number.format(data.models)} />
						<Stat label={t("updated")} value={updated ?? "—"} />
					</dl>
				</header>

				{data.leads.length ? (
					<section aria-labelledby="publisher-leaders-heading" className="space-y-4">
						<h2 id="publisher-leaders-heading" className="text-lg font-semibold">{data.leads.some((board) => board.role === "index") ? t("leadersIndexes") : t("leadersBoards")}</h2>
						<div className="grid gap-x-10 gap-y-8 md:grid-cols-2">
							{data.leads.map((board) => <LeadBoard key={board.id} board={board} names={names} />)}
						</div>
					</section>
				) : null}

				{data.leads.length ? <RankedChart leads={data.leads} names={names} /> : null}

				<section aria-labelledby="publisher-boards-heading" className="space-y-6">
					<h2 id="publisher-boards-heading" className="text-lg font-semibold">{t("allBenchmarks", { count: data.boards.length })}</h2>
					{groups.map((group) => (
						<div key={group.role} className="space-y-1">
							<h3 className="text-xs text-muted-foreground">{groupTitle(group.role)}</h3>
							<BoardList boards={group.boards} names={names} />
						</div>
					))}
				</section>

				<section aria-labelledby="publisher-about-heading" className="max-w-3xl space-y-2 text-sm text-muted-foreground">
					<h2 id="publisher-about-heading" className="text-base font-semibold text-foreground">{t("aboutTitle")}</h2>
					<p>{t("aboutBody", { publisher: data.publisher })}</p>
					{data.attribution ? <p>{t("attribution", { attribution: data.attribution })}</p> : null}
				</section>
			</div>
		</>
	);
}
