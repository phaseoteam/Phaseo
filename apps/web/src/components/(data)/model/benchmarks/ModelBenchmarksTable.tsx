import { Empty, EmptyDescription, EmptyHeader } from "@/components/ui/empty";
import React, { useState } from "react";
import Link from "@/components/link";
import { ExternalLink, ChevronDown, ChevronRight } from "lucide-react";
import { useTranslations } from "@/i18n/react";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";

import type { ModelBenchmarkResult } from "@/lib/fetchers/models/getModelBenchmarkData";
import { isArtificialAnalysisCostBenchmark } from "@/lib/benchmarks/artificialAnalysis";

interface ModelBenchmarksTableProps {
	grouped: Record<string, ModelBenchmarkResult[]>;
}

function getScoreDisplay(result: ModelBenchmarkResult) {
	if (isArtificialAnalysisCostBenchmark(result.benchmark_id) && result.score != null) {
		return new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" }).format(result.score);
	}
	if (result.benchmark.max_score != null && result.score != null) {
		const formatted =
			result.score % 1 === 0
				? result.score.toFixed(0)
				: result.score.toFixed(2);
		return `${formatted}/${result.benchmark.max_score}`;
	}
	return result.score_display || "-";
}

function sortResults(results: ModelBenchmarkResult[]) {
	const isLowerBetter =
		results[0]?.benchmark.order === "lower" ||
		results[0]?.benchmark.ascending_order === false;

	return [...results].sort((a, b) => {
		if (a.rank != null && b.rank != null) {
			const diff = a.rank - b.rank;
			if (diff !== 0) return diff;
		}
		if (a.score != null && b.score != null) {
			return isLowerBetter ? a.score - b.score : b.score - a.score;
		}
		return (a.score_display || "").localeCompare(b.score_display || "");
	});
}

export function ModelBenchmarksTable({ grouped }: ModelBenchmarksTableProps) {
	const [openRows, setOpenRows] = useState<Record<string, boolean>>({});
	const t = useTranslations("Catalogue.models.detail.benchmarksTable");


	if (!Object.keys(grouped).length) {
		return (
			<Empty className="rounded-xl border border-dashed border-border/80 p-8">
				<EmptyHeader>
					<EmptyDescription>{t("noHistory")}</EmptyDescription>
				</EmptyHeader>
			</Empty>
		);
	}

	return (
		<div className="mb-12 overflow-x-auto">
			<Table wrapInContainer={false} className="min-w-full overflow-hidden rounded-2xl border border-zinc-200 text-sm shadow-xs dark:border-zinc-800">
				<TableHeader className="bg-zinc-100 dark:bg-zinc-800 [&_tr]:border-0">
					<TableRow className="hover:bg-transparent dark:hover:bg-transparent">
						<TableHead className="h-auto font-bold text-inherit dark:text-inherit px-4 py-2 text-left">{t("benchmark")}</TableHead>
						<TableHead className="h-auto font-bold text-inherit dark:text-inherit px-4 py-2 text-left">{t("category")}</TableHead>
						<TableHead className="h-auto font-bold text-inherit dark:text-inherit px-4 py-2 text-left">{t("topScore")}</TableHead>
						<TableHead className="h-auto font-bold text-inherit dark:text-inherit px-4 py-2 text-left">{t("info")}</TableHead>
						<TableHead className="h-auto font-bold text-inherit dark:text-inherit px-4 py-2 text-center">{t("selfReported")}</TableHead>
						<TableHead className="h-auto font-bold text-inherit dark:text-inherit px-4 py-2 text-left">{t("source")}</TableHead>
					</TableRow>
				</TableHeader>
				<TableBody>
					{Object.entries(grouped)
						.sort(([a], [b]) => a.localeCompare(b))
						.map(([name, arr]) => {
							const sortedArr = sortResults(arr);
							const top = sortedArr[0];
							const anySelfReported = sortedArr.some(
								(item) => item.is_self_reported
							);
							const hasMultiple = sortedArr.length > 1;
							const isOpen = openRows[name] || false;
							const toggleRow = () =>
								setOpenRows((prev) => ({
									...prev,
									[name]: !isOpen,
								}));

							return (
								<React.Fragment key={name}>
									<TableRow
										className={`border-t border-zinc-200 dark:border-zinc-800 ${
											hasMultiple && isOpen
												? "rounded-t-xl"
												: "rounded-xl"
										}`}
									>
										<TableCell className="px-4 py-2 font-semibold">
											{hasMultiple && (
												<button
													type="button"
													className="mr-2 inline-flex h-5 w-5 items-center justify-center text-indigo-600 underline decoration-transparent hover:decoration-current transition-colors duration-200 focus:outline-hidden align-middle"
													onClick={toggleRow}
													aria-label={
														isOpen
										? t("hideAllScores")
										: t("showAllScores")
													}
												>
													{isOpen ? (
														<ChevronDown className="h-4 w-4" />
													) : (
														<ChevronRight className="h-4 w-4" />
													)}
												</button>
											)}
											<Link
												href={`/benchmarks/${top.benchmark_id}`}
											>
												<span className="relative inline-block align-middle truncate font-semibold underline decoration-transparent hover:decoration-current transition-colors duration-200">
													{name}
												</span>
											</Link>
										</TableCell>
										<TableCell className="px-4 py-2 text-left">
											{top.benchmark.category || "-"}
										</TableCell>
										<TableCell className="px-4 py-2 font-mono">
											{getScoreDisplay(top)}
										</TableCell>
										<TableCell className="px-4 py-2 text-xs text-zinc-500 dark:text-zinc-300">
											{top.other_info || "-"}
										</TableCell>
										<TableCell className="px-4 py-2 text-center">
											<span
												className={
													anySelfReported
														? "rounded bg-yellow-100 px-2 py-1 text-xs font-semibold text-yellow-800 dark:bg-yellow-900 dark:text-yellow-200"
														: "rounded bg-green-100 px-2 py-1 text-xs font-semibold text-green-800 dark:bg-green-900 dark:text-green-200"
												}
											>
								{anySelfReported ? t("yes") : t("no")}
											</span>
										</TableCell>
										<TableCell className="px-4 py-2 text-left">
											{top.source_link ? (
												<a
													href={top.source_link}
													target="_blank"
													rel="noopener noreferrer"
													className="group inline-flex items-center text-indigo-600 dark:text-indigo-400"
												>
													<span className="relative inline-block align-middle truncate text-sm font-normal underline decoration-transparent group-hover:decoration-current transition-colors duration-200">
															{t("source")}
													</span>
													<ExternalLink className="ml-1 h-3 w-3 text-indigo-500 opacity-0 transition-all group-hover:opacity-100 group-hover:text-indigo-700 dark:text-indigo-400 dark:group-hover:text-indigo-300" />
												</a>
											) : (
												"-"
											)}
										</TableCell>
									</TableRow>

									{hasMultiple &&
										isOpen &&
										sortedArr.slice(1).map((item, idx) => (
											<TableRow
												key={`${item.id}-${idx}`}
												className={`border-t border-zinc-200 bg-zinc-50 text-xs dark:border-zinc-800 dark:bg-zinc-900 ${
													idx === sortedArr.length - 2
														? "rounded-b-xl"
														: ""
												}`}
											>
												<TableCell
													className="px-4 py-2 pl-8 font-mono"
													colSpan={2}
												></TableCell>
												<TableCell className="px-4 py-2 font-mono">
													{getScoreDisplay(item)}
												</TableCell>
												<TableCell className="px-4 py-2 text-xs text-zinc-500 dark:text-zinc-300">
													{item.other_info || "-"}
												</TableCell>
												<TableCell className="px-4 py-2 text-center">
													<span
														className={
															item.is_self_reported
																? "rounded bg-yellow-100 px-2 py-1 text-xs font-semibold text-yellow-800 dark:bg-yellow-900 dark:text-yellow-200"
																: "rounded bg-green-100 px-2 py-1 text-xs font-semibold text-green-800 dark:bg-green-900 dark:text-green-200"
														}
														title={
															item.is_self_reported
										? t("selfReportedTooltip")
										: t("notSelfReportedTooltip")
														}
													>
														{item.is_self_reported
									? t("yes")
									: t("no")}
													</span>
												</TableCell>
												<TableCell className="px-4 py-2">
													{item.source_link ? (
														<Link
															href={
																item.source_link
															}
															target="_blank"
															rel="noopener noreferrer"
															className="group inline-flex items-center text-indigo-600 dark:text-indigo-400"
														>
															<span className="relative inline-block align-middle truncate text-sm font-normal underline decoration-transparent group-hover:decoration-current transition-colors duration-200">
																		{t("source")}
															</span>
															<ExternalLink className="ml-1 h-3 w-3 text-indigo-500 opacity-0 transition-all group-hover:opacity-100 group-hover:text-indigo-700 dark:text-indigo-400 dark:group-hover:text-indigo-300" />
														</Link>
													) : (
														"-"
													)}
												</TableCell>
											</TableRow>
										))}
								</React.Fragment>
							);
						})}
				</TableBody>
			</Table>
		</div>
	);
}
