import { formatUsageUsd } from "@phaseo/app-kit/format";
import { useTranslations } from "@/i18n/react";

/** What the filtered requests cost, in the usage dashboard's style: "$0.00003", "$12.50". */
export function formatLabelSpend(nanos: number): string {
	return formatUsageUsd(Number.isFinite(nanos) ? nanos / 1e9 : 0);
}

/**
 * One quiet line under the toolbar while a label filter is on: how many
 * requests match and what they cost. The filter chip already names the label.
 */
export default function LabelFilterSummary({
	requestCount,
	totalCostNanos,
	isSampled,
}: {
	requestCount: number;
	totalCostNanos: number;
	isSampled?: boolean;
}) {
	const t = useTranslations("SettingsUI.requestClassifierUsage");
	return (
		<p className="text-sm text-muted-foreground">
			{t.rich("filterSummary", {
				count: requestCount,
				spend: formatLabelSpend(totalCostNanos),
				strong: (chunks) => <span className="font-medium tabular-nums text-foreground">{chunks}</span>,
			})}
			{isSampled ? <span> · {t("filterSummarySampled")}</span> : null}
		</p>
	);
}
