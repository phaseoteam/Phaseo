import { useQuery } from "@tanstack/react-query";
import { Link } from "@/i18n/navigation";
import { useLocale, useTranslations } from "@/i18n/react";
import { benchmarkDirectoryQuery } from "@/features/benchmarks/page.queries";
import { PublisherLogo } from "@/components/(data)/benchmark/PublisherLogo";
import { normalizeCategory, publisherDisplayName, publisherRole, type PublisherRole } from "@/lib/benchmarks/boardResults";

const LIMIT = 12;
const ROLE_ORDER: Record<PublisherRole, number> = { index: 0, evaluation: 1, performance: 2 };

/**
 * The publisher's other boards, indexes first, so a board such as GPQA Diamond (AA) leads back to the
 * Intelligence Index it feeds and to the rest of the suite. Read from the cached benchmarks directory.
 */
export function PublisherBoards({ benchmarkId, publisher, sourceId }: { benchmarkId: string; publisher?: string | null; sourceId?: string | null }) {
	const t = useTranslations("Catalogue.benchmarks.board");
	const locale = useLocale();
	// Client-side on purpose: an optional section at the end of the page shouldn't put the whole directory into every
	// board's server render, so it appears once the cached directory loads.
	const { data: directory = [] } = useQuery({ ...benchmarkDirectoryQuery(), enabled: Boolean(publisher) });
	if (!publisher) return null;
	// The directory's publisher has no name fallback, so a source without a publisher matches by its id.
	const sameSource = (entry: { publisher?: string; sourceId?: string }) => (entry.publisher ? entry.publisher === publisher : Boolean(sourceId) && entry.sourceId === sourceId);
	const boards = directory
		.filter((entry) => sameSource(entry) && entry.id !== benchmarkId)
		.map((entry) => ({ entry, role: publisherRole({ benchmarkId: entry.id, category: normalizeCategory(entry.category) }) }))
		.sort((a, b) => ROLE_ORDER[a.role] - ROLE_ORDER[b.role] || b.entry.models - a.entry.models || a.entry.name.localeCompare(b.entry.name));
	if (!boards.length) return null;
	const names = [publisher, ...new Set(boards.flatMap(({ entry }) => (entry.sourceName ? [entry.sourceName] : [])))];
	const shortNames = boards.map(({ entry }) => publisherDisplayName(entry.name, names));
	// Versions of one index share a name (Intelligence Index v4 and v5); the id carries the version.
	const label = (index: number, id: string) => {
		const version = id.match(/-v(\d+)$/)?.[1];
		return version && shortNames.filter((value) => value === shortNames[index]).length > 1 ? `${shortNames[index]} v${version}` : shortNames[index];
	};
	const number = new Intl.NumberFormat(locale);
	// The directory filters by one source; a publisher with several (Epoch AI) is found by searching its name.
	const singleSource = sourceId && boards.every(({ entry }) => entry.sourceId === sourceId);
	const allHref = singleSource ? `/benchmarks?source=${encodeURIComponent(sourceId)}` : `/benchmarks?search=${encodeURIComponent(publisher)}`;
	return (
		<section id="publisher-boards" aria-labelledby="publisher-boards-heading" className="scroll-mt-36">
			<div className="flex items-center justify-between gap-4 border-b pb-2">
				<h2 id="publisher-boards-heading" className="flex items-center gap-2 text-base font-semibold"><PublisherLogo publisher={publisher} size="md" />{t("moreFromPublisher", { publisher })}</h2>
				{boards.length > LIMIT ? (
					<Link href={allHref} className="shrink-0 text-xs text-muted-foreground hover:text-foreground hover:underline">
						{t("allFromPublisher", { count: boards.length + 1 })}
					</Link>
				) : null}
			</div>
			<ul className="grid sm:grid-cols-2 sm:gap-x-10 lg:grid-cols-3">
				{boards.slice(0, LIMIT).map(({ entry, role }, index) => (
					<li key={entry.id} className="border-b">
						<Link href={`/benchmarks/${entry.id}`} title={entry.name} className="group flex items-baseline justify-between gap-3 py-2.5">
							<span className="min-w-0 truncate text-sm group-hover:underline">
								{label(index, entry.id)}
								{role === "index" ? <span className="ml-2 text-xs text-muted-foreground">{t("indexTag")}</span> : null}
							</span>
							<span className="shrink-0 text-xs tabular-nums text-muted-foreground">{t("modelCount", { count: entry.models, formatted: number.format(entry.models) })}</span>
						</Link>
					</li>
				))}
			</ul>
		</section>
	);
}
