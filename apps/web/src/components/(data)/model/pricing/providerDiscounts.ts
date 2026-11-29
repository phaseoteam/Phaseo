// Active discounts on a provider's prices, and the table badge that summarises them.

import {
	buildProviderSections,
	type QualityRow,
	type ResolutionRow,
	type TokenTier,
	type TokenTriple,
	type UsageRow,
} from "@/components/(data)/model/pricing/pricingHelpers";

type ActiveDiscountEntry = {
	endsAt: string | null;
	percentOff: number | null;
};

function getPercentOff(basePrice: number | null | undefined, discountedPrice: number | null | undefined): number | null {
	const base = Number(basePrice);
	const discounted = Number(discountedPrice);
	if (!Number.isFinite(base) || !Number.isFinite(discounted) || base <= 0 || discounted < 0) {
		return null;
	}
	if (discounted >= base) return null;
	const percent = ((base - discounted) / base) * 100;
	return Number.isFinite(percent) && percent > 0 ? percent : null;
}

export function formatDiscountBadge(
	entries: ActiveDiscountEntry[],
	labels: { discount: string; off: string; upToDiscount: (percent: number) => string },
): string | null {
	const roundedPercents = entries
		.map((entry) => entry.percentOff)
		.filter((value): value is number => value != null && Number.isFinite(value) && value > 0)
		.map((value) => Math.max(1, Math.round(value)));

	if (!roundedPercents.length) return entries.length ? labels.discount : null;

	const min = Math.min(...roundedPercents);
	const max = Math.max(...roundedPercents);
	if (min === max) return `${max}% ${labels.off}`;
	return labels.upToDiscount(max);
}

function collectDiscountEntriesFromTiers(tiers?: TokenTier[] | null): ActiveDiscountEntry[] {
	if (!tiers?.length) return [];
	return tiers
		.filter((tier) => tier.basePrice != null || tier.basePer1M != null)
		.map((tier) => {
			const base = tier.basePer1M ?? tier.basePrice ?? null;
			const discounted = tier.basePer1M != null ? tier.per1M : tier.price;
			return {
				endsAt: tier.discountEndsAt ?? null,
				percentOff: getPercentOff(base, discounted),
			};
		})
		.filter((entry) => entry.percentOff != null);
}

function collectDiscountEntriesFromTriple(triple?: TokenTriple | null): ActiveDiscountEntry[] {
	if (!triple) return [];
	return [
		...collectDiscountEntriesFromTiers(triple.in),
		...collectDiscountEntriesFromTiers(triple.cached),
		...collectDiscountEntriesFromTiers(triple.write),
		...collectDiscountEntriesFromTiers(triple.out),
	];
}

function collectDiscountEntriesFromUsage(rows?: UsageRow[] | null): ActiveDiscountEntry[] {
	if (!rows?.length) return [];
	return rows
		.filter((row) => row.basePrice != null)
		.map((row) => ({
			endsAt: row.discountEndsAt ?? null,
			percentOff: getPercentOff(row.basePrice, row.price),
		}))
		.filter((entry) => entry.percentOff != null);
}

function collectDiscountEntriesFromImage(rows?: QualityRow[] | null): ActiveDiscountEntry[] {
	if (!rows?.length) return [];
	return rows.flatMap((row) =>
		row.items
			.filter((item) => item.basePrice != null)
			.map((item) => ({
				endsAt: item.discountEndsAt ?? null,
				percentOff: getPercentOff(item.basePrice, item.price),
			}))
			.filter((entry) => entry.percentOff != null),
	);
}

function collectDiscountEntriesFromVideo(rows?: ResolutionRow[] | null): ActiveDiscountEntry[] {
	if (!rows?.length) return [];
	return rows
		.filter((row) => row.basePrice != null)
		.map((row) => ({
			endsAt: row.discountEndsAt ?? null,
			percentOff: getPercentOff(row.basePrice, row.price),
		}))
		.filter((entry) => entry.percentOff != null);
}

function collectDiscountEntriesFromOtherRules(
	rows?: ReturnType<typeof buildProviderSections>["otherRules"] | null,
): ActiveDiscountEntry[] {
	if (!rows?.length) return [];
	return rows
		.filter((row) => row.basePrice != null)
		.map((row) => ({
			endsAt: row.discountEndsAt ?? null,
			percentOff: getPercentOff(row.basePrice, row.price),
		}))
		.filter((entry) => entry.percentOff != null);
}

export function collectDiscountEntriesFromSections(
	sections: ReturnType<typeof buildProviderSections>,
) {
	const textInputs = sections.mediaInputs?.filter((row) => row.mod === "text") ?? [];
	const imageInputs = sections.mediaInputs?.filter((row) => row.mod === "image") ?? [];
	const videoInputs = sections.mediaInputs?.filter((row) => row.mod === "video") ?? [];
	return [
		...collectDiscountEntriesFromTriple(sections.textTokens),
		...collectDiscountEntriesFromTriple(sections.audioTokens),
		...collectDiscountEntriesFromTriple(sections.imageTokens),
		...collectDiscountEntriesFromTriple(sections.videoTokens),
		...collectDiscountEntriesFromTriple(sections.embeddingTokens),
		...collectDiscountEntriesFromTriple(sections.decisionTokens),
		...collectDiscountEntriesFromUsage(textInputs),
		...collectDiscountEntriesFromUsage(imageInputs),
		...collectDiscountEntriesFromUsage(videoInputs),
		...collectDiscountEntriesFromImage(sections.imageGen),
		...collectDiscountEntriesFromVideo(sections.videoGen),
		...collectDiscountEntriesFromTiers(sections.requests),
		...collectDiscountEntriesFromOtherRules(sections.otherRules),
	];
}

export function getProviderTableDiscountBadge(
	sections: ReturnType<typeof buildProviderSections>,
	labels: Parameters<typeof formatDiscountBadge>[1],
): string | null {
	const entries = collectDiscountEntriesFromSections(sections);
	return entries.length ? formatDiscountBadge(entries, labels) : null;
}
