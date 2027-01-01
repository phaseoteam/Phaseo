import { Empty, EmptyDescription, EmptyHeader } from "@/components/ui/empty";
import { useTranslations } from "@/i18n/react";
import type { BenchmarkComparisonChart } from "@/lib/fetchers/models/getModelBenchmarkData";
import { ModelBenchmarksComparisonGrid } from "./ModelBenchmarksComparisonGrid";

interface ModelBenchmarksComparisonProps {
	comparisons: BenchmarkComparisonChart[];
}

export default function ModelBenchmarksComparison({
	comparisons,
}: ModelBenchmarksComparisonProps) {
	const tUi = useTranslations("Common.ui");

	if (!comparisons.length) {
		return (
			<Empty className="rounded-xl border border-dashed border-border/80 p-8">
				<EmptyHeader>
					<EmptyDescription>{tUi("benchmarkComparison.noComparisonData")}</EmptyDescription>
				</EmptyHeader>
			</Empty>
		);
	}

	return (
		<section className="mt-12 space-y-4">
			<div>
				<h3 className="text-lg font-medium">
					{tUi("benchmarkComparison.comparisonHeading")}
				</h3>
				<p className="text-sm text-muted-foreground">
					{tUi("benchmarkComparison.description")}
				</p>
			</div>
			<ModelBenchmarksComparisonGrid comparisons={comparisons} />
		</section>
	);
}
