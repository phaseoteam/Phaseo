import { useMemo, useState } from "react";
import { ChevronRight, Search } from "lucide-react";
import { useQueryState } from "nuqs";
import { Link } from "@/i18n/navigation";
import { useLocale, useTranslations } from "@/i18n/react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { CATEGORY_SECTIONS, directoryCategories, normalizeCategory, type BenchmarkCategory } from "@/lib/benchmarks/boardResults";
import { groupFamilies, type DirectoryFamily } from "@/lib/benchmarks/directoryFamilies";
import { BenchmarkRowHoverCard } from "./BenchmarkRowHoverCard";
import type { BenchmarkDirectoryEntry } from "@/lib/fetchers/benchmarks/types";
import { cn } from "@/lib/utils";

const PAGE_SIZE = 60;
const ALL = "all";
type Sort = "models" | "updated" | "name";

export function relativeAge(value: string | undefined, locale: string, now = Date.now()): string | null {
	if (!value) return null;
	const time = new Date(value).getTime();
	if (Number.isNaN(time)) return null;
	const days = Math.round((time - now) / 86_400_000);
	const format = new Intl.RelativeTimeFormat(locale, { numeric: "auto" });
	if (Math.abs(days) < 1) return format.format(0, "day");
	if (Math.abs(days) < 45) return format.format(days, "day");
	if (Math.abs(days) < 540) return format.format(Math.round(days / 30), "month");
	return format.format(Math.round(days / 365), "year");
}

type Entry = BenchmarkDirectoryEntry & { categoryKey: BenchmarkCategory };

/**
 * Every benchmark with public results, browsable by category and source. Rows arrive pre-aggregated. A board's
 * variants from the same source (LMArena Text by language and topic) fold into one row that opens to list them.
 */
export function BenchmarksDirectory({ entries }: { entries: BenchmarkDirectoryEntry[] }) {
	const t = useTranslations("Catalogue.benchmarks");
	const categoryT = useTranslations("Catalogue.benchmarks.categories");
	const locale = useLocale();
	const number = new Intl.NumberFormat(locale);
	const [search, setSearch] = useQueryState("search", { defaultValue: "" });
	const [categoryParam, setCategory] = useQueryState("category", { defaultValue: "", shallow: true, scroll: false });
	const [sourceParam, setSource] = useQueryState("source", { defaultValue: "", shallow: true, scroll: false });
	const [sortParam, setSort] = useQueryState("sort", { defaultValue: "models", shallow: true, scroll: false });
	const [limit, setLimit] = useState(PAGE_SIZE);
	const [opened, setOpened] = useState<ReadonlySet<string>>(new Set());
	const sort: Sort = sortParam === "updated" || sortParam === "name" ? sortParam : "models";

	const withCategory = useMemo<Entry[]>(() => entries.map((entry) => ({ ...entry, categoryKey: normalizeCategory(entry.category) })), [entries]);
	const sources = useMemo(() => {
		const counts = new Map<string, { id: string; label: string; count: number }>();
		for (const entry of withCategory) {
			if (!entry.sourceId) continue;
			const current = counts.get(entry.sourceId) ?? { id: entry.sourceId, label: entry.publisher && entry.sourceName && entry.publisher !== entry.sourceName ? `${entry.sourceName} (${entry.publisher})` : entry.sourceName ?? entry.publisher ?? entry.sourceId, count: 0 };
			current.count += 1;
			counts.set(entry.sourceId, current);
		}
		return [...counts.values()].sort((a, b) => a.label.localeCompare(b.label, locale));
	}, [withCategory, locale]);
	const source = sources.some((item) => item.id === sourceParam) ? sourceParam : null;
	const query = search.trim().toLocaleLowerCase();
	const matchesText = (entry: Entry) => !query || `${entry.name} ${entry.id} ${entry.sourceName ?? ""} ${entry.publisher ?? ""}`.toLocaleLowerCase().includes(query);
	const families = useMemo(() => groupFamilies(source ? withCategory.filter((entry) => entry.sourceId === source) : withCategory), [withCategory, source]);
	// While searching, a family keeps only the variants that match, and opens to show them.
	const matched = families.flatMap((family): Array<DirectoryFamily<Entry> & { searchOpen: boolean }> => {
		if (!query) return [{ ...family, searchOpen: false }];
		const members = family.members.filter(matchesText);
		const headMatches = family.head ? matchesText(family.head) : family.label.toLocaleLowerCase().includes(query);
		if (!headMatches && !members.length) return [];
		return [{ ...family, members: headMatches && !members.length ? family.members : members, searchOpen: members.length > 0 }];
	});
	const inScope = matched.flatMap((family) => (family.head ? [family.head, ...family.members] : family.members));
	const { category, counts: categories } = directoryCategories(inScope.map((entry) => entry.categoryKey), categoryParam);
	const filtered = matched
		.filter((family) => !category || family.categoryKey === category)
		.sort((a, b) => {
			if (sort === "name") return a.label.localeCompare(b.label, locale);
			if (sort === "updated") return (b.updatedAt ?? "").localeCompare(a.updatedAt ?? "") || b.models - a.models;
			return b.models - a.models || a.label.localeCompare(b.label, locale);
		});
	const toggle = (key: string) => setOpened((current) => {
		const next = new Set(current);
		if (!next.delete(key)) next.add(key);
		return next;
	});
	const counted = new Map(categories);
	const sections = CATEGORY_SECTIONS.map((section) => ({ ...section, categories: section.categories.filter((key) => counted.has(key)) })).filter((section) => section.categories.length);
	const orderedCategories: BenchmarkCategory[] = [...sections.flatMap((section) => section.categories), ...(counted.has("other") ? ["other" as const] : [])];
	const reset = () => setLimit(PAGE_SIZE);
	const sortLabel = sort === "name" ? t("nameAlphabetically") : sort === "updated" ? t("directory.recentlyUpdated") : t("mostModels");

	const categoryButton = (key: BenchmarkCategory | null, count: number) => (
		<button
			key={key ?? ALL}
			type="button"
			aria-pressed={category === key}
			onClick={() => { void setCategory(key); reset(); }}
			className={cn("flex w-full items-center justify-between gap-3 rounded-md px-2.5 py-1 text-left text-sm transition-colors hover:bg-muted", category === key ? "bg-muted font-medium text-foreground" : "text-muted-foreground")}
		>
			<span className="truncate">{key ? categoryT(key) : t("directory.allCategories")}</span>
			<span className="text-xs tabular-nums">{number.format(count)}</span>
		</button>
	);

	return (
		<section className="space-y-5" aria-label={t("allBenchmarks")}>
			<div className="flex flex-wrap items-end justify-between gap-3">
				<div>
					<h2 className="text-lg font-semibold">{t("allBenchmarks")}</h2>
					<p className="mt-1 text-sm text-muted-foreground">{t("directory.summary", { benchmarks: number.format(entries.length), sources: number.format(sources.length) })}</p>
				</div>
				<div className="flex w-full flex-wrap gap-2 sm:w-auto">
					<div className="relative min-w-48 flex-1 sm:w-64 sm:flex-none">
						<Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
						<Input aria-label={t("searchPlaceholder")} placeholder={t("searchPlaceholder")} value={search} onChange={(event) => { void setSearch(event.target.value); reset(); }} className="pl-9" />
					</div>
					{sources.length > 1 || source ? (
						<Select value={source ?? ALL} onValueChange={(value: string) => { void setSource(value === ALL ? null : value); reset(); }}>
							<SelectTrigger aria-label={t("directory.source")} className="w-44 shrink-0"><SelectValue>{source ? sources.find((item) => item.id === source)?.label : t("directory.allSources")}</SelectValue></SelectTrigger>
							<SelectContent align="end" alignItemWithTrigger={false} className="max-h-80">
								<SelectItem value={ALL}>{t("directory.allSources")}</SelectItem>
								{sources.map((item) => <SelectItem key={item.id} value={item.id}>{item.label} <span className="text-muted-foreground">({number.format(item.count)})</span></SelectItem>)}
							</SelectContent>
						</Select>
					) : null}
					<Select value={sort} onValueChange={(value: string) => { void setSort(value === "models" ? null : value); }}>
						<SelectTrigger aria-label={t("sortBenchmarks")} className="shrink-0"><SelectValue>{sortLabel}</SelectValue></SelectTrigger>
						<SelectContent align="end" alignItemWithTrigger={false}>
							<SelectItem value="models">{t("mostModels")}</SelectItem>
							<SelectItem value="updated">{t("directory.recentlyUpdated")}</SelectItem>
							<SelectItem value="name">{t("nameAlphabetically")}</SelectItem>
						</SelectContent>
					</Select>
				</div>
			</div>

			<div className="grid gap-6 lg:grid-cols-[13rem_minmax(0,1fr)]">
				<nav aria-label={t("directory.categories")} className="hidden lg:block">
					{/* Scrolls on its own, so every category stays in reach beside a long list. */}
					<div className="sticky top-20">
						<ScrollArea viewportClassName="max-h-[calc(100dvh-6rem)] overscroll-contain pr-3">
							<div className="space-y-4 pb-4">
								{categoryButton(null, inScope.length)}
								{sections.map((section) => (
									<div key={section.key} className="space-y-0.5">
										<p className="px-2.5 pb-1 text-xs font-medium text-muted-foreground/80">{t(`directory.sections.${section.key}`)}</p>
										{section.categories.map((key) => categoryButton(key, counted.get(key) ?? 0))}
									</div>
								))}
								{counted.has("other") ? <div className="border-t pt-2">{categoryButton("other", counted.get("other") ?? 0)}</div> : null}
							</div>
						</ScrollArea>
					</div>
				</nav>
				<div className="lg:hidden">
					<Select value={category ?? ALL} onValueChange={(value: string) => { void setCategory(value === ALL ? null : value); reset(); }}>
						<SelectTrigger aria-label={t("directory.categories")} className="w-full"><SelectValue>{category ? categoryT(category) : t("directory.allCategories")}</SelectValue></SelectTrigger>
						<SelectContent className="max-h-80">
							<SelectItem value={ALL}>{t("directory.allCategories")} ({number.format(inScope.length)})</SelectItem>
							{orderedCategories.map((key) => <SelectItem key={key} value={key}>{categoryT(key)} ({number.format(counted.get(key) ?? 0)})</SelectItem>)}
						</SelectContent>
					</Select>
				</div>

				<div className="min-w-0">
					<div className="hidden grid-cols-[minmax(0,1fr)_9rem_5rem_7rem] gap-4 border-b pb-2 text-xs text-muted-foreground sm:grid">
						<span>{t("directory.benchmark")}</span>
						<span>{t("directory.category")}</span>
						<span className="text-right">{t("models")}</span>
						<span className="text-right">{t("directory.updated")}</span>
					</div>
					<ul>
						{filtered.slice(0, limit).map((family) => (
							<FamilyRow key={family.key} family={family} open={family.searchOpen || opened.has(family.key)} onToggle={() => toggle(family.key)} />
						))}
					</ul>
					{!filtered.length ? <p className="py-10 text-center text-sm text-muted-foreground">{t("noResults")}</p> : null}
					{filtered.length > limit ? (
						<div className="pt-4 text-center">
							<Button variant="outline" onClick={() => setLimit((value) => value + PAGE_SIZE)}>{t("showMoreBenchmarks")}</Button>
							<p className="mt-2 text-xs text-muted-foreground">{t("showingCount", { shown: number.format(limit), total: number.format(filtered.length) })}</p>
						</div>
					) : null}
				</div>
			</div>
		</section>
	);
}

const ROW_GRID = "grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-4 gap-y-0.5 sm:grid-cols-[minmax(0,1fr)_9rem_5rem_7rem]";

/** A variant's name without the part its family row already shows: "English" under "LMArena Text". */
function variantLabel(entry: Entry, family: DirectoryFamily<Entry>): string {
	const rest = family.head ? entry.name.slice(family.head.name.length) : entry.name.slice(family.label.length);
	return rest.replace(/^[:\s]+/, "") || entry.name;
}

/** A board, or a family of variants, as one directory row; its variants list under it once opened. */
function FamilyRow({ family, open, onToggle }: { family: DirectoryFamily<Entry>; open: boolean; onToggle: () => void }) {
	const t = useTranslations("Catalogue.benchmarks");
	const categoryT = useTranslations("Catalogue.benchmarks.categories");
	const locale = useLocale();
	const number = new Intl.NumberFormat(locale);
	const variants = family.members.length;
	const lead = family.head ?? family.members[0];
	return (
		<li className="border-b">
			<div className={cn(ROW_GRID, "group relative py-3")}>
				<span className="min-w-0">
					<span className="flex min-w-0 items-center gap-2">
						{family.head ? (
							<BenchmarkRowHoverCard entry={family.head}>
								{/* The link covers the row; the variants button sits above it. */}
								<Link href={`/benchmarks/${family.head.id}`} className="truncate text-sm font-medium after:absolute after:inset-0 group-hover:underline">{family.label}</Link>
							</BenchmarkRowHoverCard>
						) : (
							<button type="button" aria-expanded={open} onClick={onToggle} className="truncate text-left text-sm font-medium after:absolute after:inset-0 hover:underline">{family.label}</button>
						)}
						{variants ? (
							<button type="button" aria-expanded={open} onClick={onToggle} className="relative z-10 inline-flex shrink-0 items-center gap-0.5 rounded-md px-1.5 py-0.5 text-xs text-muted-foreground transition-colors hover:bg-muted hover:text-foreground">
								<ChevronRight className={cn("size-3.5 transition-transform duration-150", open && "rotate-90")} aria-hidden />
								{family.head ? t("directory.variants", { count: variants, formatted: number.format(variants) }) : t("directory.boards", { count: variants, formatted: number.format(variants) })}
							</button>
						) : null}
					</span>
					<span className="block truncate text-xs text-muted-foreground">{lead.publisher ?? lead.sourceName ?? t("directory.curated")}</span>
				</span>
				<span className="hidden truncate text-sm text-muted-foreground sm:block">{categoryT(family.categoryKey)}</span>
				<span className="text-right text-sm tabular-nums">{number.format(family.models)}<span className="sr-only"> {t("models")}</span></span>
				<span className="col-span-2 text-xs text-muted-foreground sm:col-span-1 sm:text-right">{relativeAge(family.updatedAt, locale) ?? "—"}</span>
			</div>
			{open && variants ? (
				<ul className="mb-3 ml-1 border-l pl-4">
					{family.members.map((entry) => (
						<li key={entry.id}>
							<BenchmarkRowHoverCard entry={entry}>
								<Link href={`/benchmarks/${entry.id}`} className={cn(ROW_GRID, "group py-1.5")}>
									<span className="truncate text-sm group-hover:underline">{variantLabel(entry, family)}</span>
									<span className="hidden sm:block" />
									<span className="text-right text-sm tabular-nums text-muted-foreground">{number.format(entry.models)}</span>
									<span className="hidden text-right text-xs text-muted-foreground sm:block">{relativeAge(entry.updatedAt, locale) ?? "—"}</span>
								</Link>
							</BenchmarkRowHoverCard>
						</li>
					))}
				</ul>
			) : null}
		</li>
	);
}
