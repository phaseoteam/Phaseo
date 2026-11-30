export type PercentPointsOptions = {
	maximumFractionDigits: number;
	minimumFractionDigits?: number;
	/** Shown for null, undefined, NaN and ±Infinity. Without it, the value goes to Intl as it is ("NaN%"). */
	invalidLabel?: string;
	/** Shown for a value above 0 and below 1, which would otherwise round down towards 0%. */
	belowOneLabel?: string;
};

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
	return new Intl.NumberFormat(locale, {
		style: "percent",
		...(minimumFractionDigits === undefined ? {} : { minimumFractionDigits }),
		maximumFractionDigits,
	}).format(points / 100);
}
