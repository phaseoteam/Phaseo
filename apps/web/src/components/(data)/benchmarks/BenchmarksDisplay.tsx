import { Suspense } from "react";
import { useSuspenseQuery } from "@tanstack/react-query";
import { ArrowRight } from "lucide-react";
import { Link } from "@/i18n/navigation";
import { useLocale, useTranslations } from "@/i18n/react";
import { Logo } from "@/components/Logo";
import { Skeleton } from "@/components/ui/skeleton";
import { PublisherLogo } from "@/components/(data)/benchmark/PublisherLogo";
import { SelfReportedBadge } from "@/components/(data)/benchmark/board/BenchmarkLeaderboard";
import { overallBoardsQuery, type OverallBoard } from "@/features/benchmarks/overall.functions";
import { formatBenchmarkValue, publisherDisplayName, publisherShortName } from "@/lib/benchmarks/boardResults";
import type { BenchmarkCard, BenchmarkDirectoryEntry } from "@/lib/fetchers/benchmarks/types";
import { BenchmarksDirectory } from "./BenchmarksDirectory";

export default function BenchmarksDisplay({ benchmarks, directory = [] }: { benchmarks: BenchmarkCard[]; directory?: BenchmarkDirectoryEntry[] }) {
	const t = useTranslations("Catalogue.benchmarks");
	// Before the directory endpoint is live the plain benchmark list stands in, with counts only.
	const entries: BenchmarkDirectoryEntry[] = directory.length ? directory : benchmarks.filter((benchmark) => benchmark.benchmark_id !== "artificial-analysis" && (benchmark.total_models ?? 0) > 0).map((benchmark) => ({ id: benchmark.benchmark_id, name: benchmark.benchmark_name, higherIsBetter: true, models: benchmark.total_models ?? 0, results: benchmark.total_models ?? 0, independent: 0 }));
	return (
		<div className="space-y-10">
			<div>
				<h1 className="text-3xl font-semibold tracking-tight">{t("title")}</h1>
				<p className="mt-2 text-sm text-muted-foreground">{t("directoryDescription")}</p>
			</div>
			<Suspense fallback={<OverallScoresFallback />}>
				<OverallScores />
			</Suspense>
			<BenchmarksDirectory entries={entries} />
		</div>
	);
}

/**
 * The publishers that combine many evaluations into one overall score, each with its score's leading models. They
 * lead the page because they're the quickest answer to "which model is best"; everything else is in the directory.
 */
function OverallScores() {
	const t = useTranslations("Catalogue.benchmarks.overall");
	const { data: boards } = useSuspenseQuery(overallBoardsQuery());
	if (!boards.length) return null;
	return (
		<section aria-labelledby="overall-scores-heading" className="space-y-3">
			<div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
				<div>
					<h2 id="overall-scores-heading" className="text-lg font-semibold">{t("title")}</h2>
					<p className="mt-0.5 text-sm text-muted-foreground">{t("description")}</p>
				</div>
				<Link href="/benchmarks/publishers" className="text-xs text-muted-foreground hover:text-foreground hover:underline">{t("allPublishers")}</Link>
			</div>
			<ul className="grid gap-px overflow-hidden rounded-md border bg-border sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-5">
				{boards.map((board) => <OverallCard key={board.boardId} board={board} />)}
			</ul>
		</section>
	);
}

function OverallCard({ board }: { board: OverallBoard }) {
	const t = useTranslations("Catalogue.benchmarks.overall");
	const locale = useLocale();
	const number = new Intl.NumberFormat(locale);
	const scale = { unit: board.unit, type: board.type };
	return (
		<li className="flex flex-col gap-3 bg-card p-4">
			<div className="min-w-0">
				<Link href={board.href} className="flex items-center gap-2 text-sm font-semibold hover:underline">
					<PublisherLogo publisher={board.publisher} size="sm" />
					<span className="truncate" title={board.publisher}>{publisherShortName(board.publisher)}</span>
				</Link>
				<Link href={`/benchmarks/${board.boardId}`} className="mt-1 block truncate text-xs text-muted-foreground hover:text-foreground hover:underline" title={board.boardName}>
					{publisherDisplayName(board.boardName, [board.publisher])}
				</Link>
			</div>
			<ol className="space-y-2">
				{board.leaders.map((leader) => (
					<li key={leader.modelId} className="text-sm">
						<span className="flex items-center gap-2">
							<span className="w-3 shrink-0 text-xs tabular-nums text-muted-foreground">{leader.rank ?? "—"}</span>
							<span className="relative size-4 shrink-0 overflow-hidden rounded-[3px] bg-muted"><Logo id={leader.organisationId ?? leader.modelId} alt="" fill className="object-contain p-px" /></span>
							<Link href={`/models/${leader.modelId}`} className="min-w-0 flex-1 truncate hover:underline" title={leader.modelName}>{leader.modelName}</Link>
							<span className="shrink-0 font-medium tabular-nums">{formatBenchmarkValue(leader.score, scale, locale)}</span>
						</span>
						{/* Under the name, so a narrow card keeps the name readable. */}
						{leader.selfReported ? <SelfReportedBadge className="ml-11 mt-1" /> : null}
					</li>
				))}
			</ol>
			<div className="mt-auto flex items-center justify-between gap-2 border-t pt-2.5 text-xs text-muted-foreground">
				<span className="tabular-nums">{t("models", { count: board.models, formatted: number.format(board.models) })}</span>
				<Link href={board.href} className="group inline-flex items-center gap-1 hover:text-foreground">
					{t("boards", { count: board.boards, formatted: number.format(board.boards) })}
					<ArrowRight className="size-3 transition-transform group-hover:translate-x-0.5" />
				</Link>
			</div>
		</li>
	);
}

function OverallScoresFallback() {
	return (
		<div className="space-y-3">
			<Skeleton className="h-6 w-40" />
			<div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-5">
				{Array.from({ length: 5 }).map((_, index) => <Skeleton key={index} className="h-48 rounded-md" />)}
			</div>
		</div>
	);
}
