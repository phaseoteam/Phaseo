import type { ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import { Link } from "@/i18n/navigation";
import { useLocale, useTranslations } from "@/i18n/react";
import { benchmarkDirectoryQuery } from "@/features/benchmarks/page.queries";
import { PublisherLogo } from "@/components/(data)/benchmark/PublisherLogo";
import { normalizeCategory, publisherDisplayName, publisherRole, type PublisherRole } from "@/lib/benchmarks/boardResults";
import { publisherHref } from "@/lib/benchmarks/publishers";
import type { BenchmarkDirectoryEntry } from "@/lib/fetchers/benchmarks/types";

const LIMIT = 12;
/** At most this many boards from one source in a category's list. */
const PER_SOURCE = 2;
const ROLE_ORDER: Record<PublisherRole, number> = { index: 0, evaluation: 1, performance: 2 };

type Related = { entry: BenchmarkDirectoryEntry; role: PublisherRole };

/**
 * Where a board leads next. A main publisher's board lists the publisher's other boards, indexes first, so a board
 * such as GPQA Diamond (AA) leads back to the Intelligence Index it feeds and to the rest of the suite. Any other
 * board lists the widest benchmarks in its category: its source collects or runs benchmarks, it doesn't make a
 * suite of them. Read from the cached benchmarks directory.
 */
export function PublisherBoards({ benchmarkId, publisher, sourceId }: { benchmarkId: string; publisher?: string | null; sourceId?: string | null }) {
	const t = useTranslations("Catalogue.benchmarks.board");
	const categoryT = useTranslations("Catalogue.benchmarks.categories");
	const locale = useLocale();
	// Client-side on purpose: an optional section at the end of the page shouldn't put the whole directory into every
	// board's server render, so it appears once the cached directory loads.
	const { data: directory = [] } = useQuery(benchmarkDirectoryQuery());
	const allHref = publisher ? publisherHref(publisher) : null;
	const number = new Intl.NumberFormat(locale);
	const others = directory.filter((entry) => entry.id !== benchmarkId);
	const withRole = (entry: BenchmarkDirectoryEntry): Related => ({ entry, role: publisherRole({ benchmarkId: entry.id, category: normalizeCategory(entry.category) }) });

	if (publisher && allHref) {
		// The directory's publisher has no name fallback, so a source without a publisher matches by its id.
		const sameSource = (entry: BenchmarkDirectoryEntry) => (entry.publisher ? entry.publisher === publisher : Boolean(sourceId) && entry.sourceId === sourceId);
		const boards = others.filter(sameSource).map(withRole)
			.sort((a, b) => ROLE_ORDER[a.role] - ROLE_ORDER[b.role] || b.entry.models - a.entry.models || a.entry.name.localeCompare(b.entry.name));
		if (!boards.length) return null;
		const names = [publisher, ...new Set(boards.flatMap(({ entry }) => (entry.sourceName ? [entry.sourceName] : [])))];
		const shortNames = boards.map(({ entry }) => publisherDisplayName(entry.name, names));
		// Versions of one index share a name (Intelligence Index v4 and v5); the id carries the version.
		const label = (index: number, id: string) => {
			const version = id.match(/-v(\d+)$/)?.[1];
			return version && shortNames.filter((value) => value === shortNames[index]).length > 1 ? `${shortNames[index]} v${version}` : shortNames[index];
		};
		return (
			<RelatedBoards
				heading={<><PublisherLogo publisher={publisher} size="md" /><Link href={allHref} className="hover:underline">{t("moreFromPublisher", { publisher })}</Link></>}
				all={<Link href={allHref} className="shrink-0 text-xs text-muted-foreground hover:text-foreground hover:underline">{t("allFromPublisher", { count: boards.length + 1 })}</Link>}
				boards={boards}
				label={(index, entry) => label(index, entry.id)}
				modelCount={(models) => t("modelCount", { count: models, formatted: number.format(models) })}
				indexTag={t("indexTag")}
			/>
		);
	}

	const own = directory.find((entry) => entry.id === benchmarkId);
	const category = own ? normalizeCategory(own.category) : null;
	// "More other benchmarks" would lead nowhere in particular.
	if (!category || category === "other") return null;
	const boards = others.filter((entry) => normalizeCategory(entry.category) === category).map(withRole)
		.filter(({ role }) => role !== "performance" || publisherRole({ benchmarkId, category }) === "performance")
		.sort((a, b) => b.entry.models - a.entry.models || a.entry.name.localeCompare(b.entry.name))
		// A suite's many sub-boards (LMArena Text by language) would fill the list; two per source keeps it varied.
		.filter(((seen) => ({ entry }: Related) => {
			const key = entry.publisher ?? entry.sourceId ?? entry.id;
			seen.set(key, (seen.get(key) ?? 0) + 1);
			return seen.get(key)! <= PER_SOURCE;
		})(new Map<string, number>()));
	if (!boards.length) return null;
	return (
		<RelatedBoards
			heading={t("moreInCategory", { category: categoryT(category) })}
			boards={boards}
			label={(_, entry) => entry.name}
			modelCount={(models) => t("modelCount", { count: models, formatted: number.format(models) })}
			indexTag={t("indexTag")}
		/>
	);
}

function RelatedBoards({ heading, all, boards, label, modelCount, indexTag }: { heading: ReactNode; all?: ReactNode; boards: Related[]; label: (index: number, entry: BenchmarkDirectoryEntry) => string; modelCount: (models: number) => string; indexTag: string }) {
	return (
		<section id="publisher-boards" aria-labelledby="publisher-boards-heading" className="scroll-mt-36">
			<div className="flex items-center justify-between gap-4 border-b pb-2">
				<h2 id="publisher-boards-heading" className="flex items-center gap-2 text-base font-semibold">{heading}</h2>
				{all}
			</div>
			<ul className="grid sm:grid-cols-2 sm:gap-x-10 lg:grid-cols-3">
				{boards.slice(0, LIMIT).map(({ entry, role }, index) => (
					<li key={entry.id} className="border-b">
						<Link href={`/benchmarks/${entry.id}`} title={entry.name} className="group flex items-baseline justify-between gap-3 py-2.5">
							<span className="min-w-0 truncate text-sm group-hover:underline">
								{label(index, entry)}
								{role === "index" ? <span className="ml-2 text-xs text-muted-foreground">{indexTag}</span> : null}
							</span>
							<span className="shrink-0 text-xs tabular-nums text-muted-foreground">{modelCount(entry.models)}</span>
						</Link>
					</li>
				))}
			</ul>
		</section>
	);
}
