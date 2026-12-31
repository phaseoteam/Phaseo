export type PercentPointsOptions = {
	maximumFractionDigits: number;
	minimumFractionDigits?: number;
	/** Shown for null, undefined, NaN and ±Infinity. Without it, the value goes to Intl as it is ("NaN%"). */
	invalidLabel?: string;
	/** Shown for a value above 0 and below 1, which would otherwise round down towards 0%. */
	belowOneLabel?: string;
};

// Scores and interval bounds usually share one locale and precision.
let lastPercent: {
	locale: string;
	minimumFractionDigits?: number;
	maximumFractionDigits: number;
	formatter: Intl.NumberFormat;
} | undefined;

/**
 * A percentage given in points (57.3 for 57.3%), with the locale's percent sign and spacing: "57.3%", "57,3 %".
 * A fraction (0.573) is not this helper's input.
 */
export function formatPercentPoints(
	value: number | null | undefined,
	locale: string,
	options: PercentPointsOptions,
): string {
	const { maximumFractionDigits, minimumFractionDigits, invalidLabel, belowOneLabel } = options;
	if (invalidLabel !== undefined && (value == null || !Number.isFinite(value))) return invalidLabel;
	const points = value as number;
	if (belowOneLabel !== undefined && points > 0 && points < 1) return belowOneLabel;
	if (
		lastPercent &&
		lastPercent.locale === locale &&
		lastPercent.minimumFractionDigits === minimumFractionDigits &&
		lastPercent.maximumFractionDigits === maximumFractionDigits
	) {
		return lastPercent.formatter.format(points / 100);
	}
	const formatter = new Intl.NumberFormat(locale, {
		style: "percent",
		...(minimumFractionDigits === undefined ? {} : { minimumFractionDigits }),
		maximumFractionDigits,
	});
	lastPercent = { locale, minimumFractionDigits, maximumFractionDigits, formatter };
	return formatter.format(points / 100);
}
