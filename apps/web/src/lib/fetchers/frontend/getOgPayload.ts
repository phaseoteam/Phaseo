import { formatUsdHeadlinePrice } from "@phaseo/app-kit/format";
import type { ModelOverviewPage } from "@/lib/fetchers/models/getModel";
import type { PricingRule, ProviderPricing } from "@/lib/fetchers/models/getModelPricing";
import { audienceLabel, withoutAudienceConditions } from "@/lib/pricing/promotionAudience";

export type OgEntity = "organisations" | "models" | "benchmarks" | "api-providers" | "countries" | "subscription-plans";
export type OgStat = {
	label: string;
	value: string;
	originalValue?: string;
	helper?: string;
	promotion?: string;
};
/** The headline promotional price, shown as a banner on the model OG image. */
export type OgPromotion = {
	/** For example "20% off". */
	label: string;
	/** ISO end of the promotional price, when it has one. */
	endsAt?: string;
	/** The app the price is limited to, for example "Claude Code". */
	audience?: string;
};
export type OgPayload = {
	id: string;
	name: string;
	logoId?: string;
	subtitle?: string;
	badge?: string;
	stats?: OgStat[];
	promotion?: OgPromotion;
	flagEmoji?: string;
};

type PriceCandidate = {
	providerId: string;
	rule: PricingRule;
	pricePerMillion: number;
};

const OG_METER_NAMES = {
	input: new Set(["input_tokens", "input_text_tokens"]),
	output: new Set(["output_tokens", "output_text_tokens"]),
} as const;

function formatOgContext(value: number): string {
	if (value >= 1_000_000) return `${(value / 1_000_000).toFixed(value % 1_000_000 === 0 ? 0 : 2).replace(/\.0+$/, "")}M`;
	if (value >= 1_000) return `${(value / 1_000).toFixed(value % 1_000 === 0 ? 0 : 1).replace(/\.0$/, "")}K`;
	return value.toLocaleString("en-US");
}

function formatOgDate(value: string | null | undefined): string | undefined {
	if (!value) return undefined;
	const date = new Date(value);
	if (Number.isNaN(date.getTime())) return undefined;
	return new Intl.DateTimeFormat("en-US", {
		month: "short",
		day: "numeric",
		year: "numeric",
		timeZone: "UTC",
	}).format(date);
}

function isCurrentPricingRule(rule: PricingRule, nowMs: number): boolean {
	const effectiveFrom = rule.effective_from ? Date.parse(rule.effective_from) : Number.NEGATIVE_INFINITY;
	const effectiveTo = rule.effective_to ? Date.parse(rule.effective_to) : Number.POSITIVE_INFINITY;
	return (
		(!Number.isFinite(effectiveFrom) || effectiveFrom <= nowMs) &&
		(!Number.isFinite(effectiveTo) || effectiveTo > nowMs)
	);
}

function parsePromotionPercent(note: string | null | undefined): number | null {
	const match = String(note ?? "").match(/(\d+(?:\.\d+)?)\s*%\s*(?:off|discount)/i);
	if (!match) return null;
	const percent = Number(match[1]);
	return Number.isFinite(percent) && percent > 0 && percent < 100 ? percent : null;
}

function formatPromotionPercent(percent: number): string {
	const formatted = Number.isInteger(percent) ? String(percent) : percent.toFixed(1).replace(/\.0$/, "");
	return `${formatted}% off`;
}

// A rule that only adds audience conditions (the calling app) to the list price's
// conditions is a promotion of that price, not a different price.
function pricingMatchSignature(rule: PricingRule): string {
	return JSON.stringify(withoutAudienceConditions(rule.match));
}

function pricingEffectiveFromMs(rule: PricingRule): number {
	const value = Date.parse(rule.effective_from);
	return Number.isFinite(value) ? value : Number.NEGATIVE_INFINITY;
}

function pricingBaselineKey(candidate: PriceCandidate): string {
	return [candidate.providerId, candidate.rule.meter, candidate.rule.pricing_plan].join("\u0000");
}

function getPromotionCandidate(listCandidate: PriceCandidate, candidates: PriceCandidate[]): PriceCandidate | null {
	const matchingPromotions = candidates
		.filter((peer) =>
			peer.providerId === listCandidate.providerId &&
			peer.rule.meter === listCandidate.rule.meter &&
			peer.rule.pricing_plan === listCandidate.rule.pricing_plan &&
			pricingMatchSignature(peer.rule) === pricingMatchSignature(listCandidate.rule) &&
			peer.rule.priority > listCandidate.rule.priority &&
			peer.pricePerMillion < listCandidate.pricePerMillion,
		);
	return matchingPromotions.sort((a, b) =>
		b.rule.priority - a.rule.priority ||
		pricingEffectiveFromMs(b.rule) - pricingEffectiveFromMs(a.rule) ||
		a.pricePerMillion - b.pricePerMillion,
	)[0] ?? null;
}

function getPromotionPercent(listCandidate: PriceCandidate, candidates: PriceCandidate[]): number | null {
	const promotion = getPromotionCandidate(listCandidate, candidates);
	if (!promotion || listCandidate.pricePerMillion <= 0) return null;

	const explicitPercent = parsePromotionPercent(promotion.rule.note);
	if (explicitPercent != null) return explicitPercent;

	const percent = Math.round(
		((listCandidate.pricePerMillion - promotion.pricePerMillion) / listCandidate.pricePerMillion) * 100,
	);
	return percent > 0 && percent < 100 ? percent : null;
}

function collectOgPriceCandidates(pricing: ProviderPricing[], nowMs: number): {
	standardCandidates: PriceCandidate[];
	listCandidates: PriceCandidate[];
} {
	const standardCandidates = pricing.flatMap((entry): PriceCandidate[] =>
		entry.pricing_rules
			.filter((rule) => rule.pricing_plan.toLowerCase() === "standard" && isCurrentPricingRule(rule, nowMs))
			.map((rule) => ({
				providerId: entry.provider.api_provider_id,
				rule,
				pricePerMillion:
					Number(rule.price_per_unit) * (1_000_000 / Number(rule.unit_size || 1_000_000)),
			}))
			.filter((candidate) => Number.isFinite(candidate.pricePerMillion) && candidate.pricePerMillion >= 0),
	);
	const unconditionalCandidates = standardCandidates.filter((candidate) => candidate.rule.match.length === 0);
	const unconditionalKeys = new Set(unconditionalCandidates.map(pricingBaselineKey));
	const baselinePriorities = new Map<string, number>();
	for (const candidate of standardCandidates) {
		const key = pricingBaselineKey(candidate);
		if (unconditionalKeys.has(key) && candidate.rule.match.length !== 0) continue;
		const existing = baselinePriorities.get(key);
		if (existing == null || candidate.rule.priority < existing) {
			baselinePriorities.set(key, candidate.rule.priority);
		}
	}
	const listCandidates = standardCandidates.filter((candidate) => {
		const key = pricingBaselineKey(candidate);
		return baselinePriorities.get(key) === candidate.rule.priority &&
			(!unconditionalKeys.has(key) || candidate.rule.match.length === 0);
	});
	return { standardCandidates, listCandidates };
}

// The list price with the lowest price a caller pays today. Several providers often
// share a list price, and only one of them may run a promotion, so compare prices
// after promotions and prefer the promoted one on a tie.
function cheapestListCandidate(
	meter: string,
	listCandidates: PriceCandidate[],
	standardCandidates: PriceCandidate[],
): PriceCandidate | null {
	let best: { candidate: PriceCandidate; price: number; promoted: boolean } | null = null;
	for (const candidate of listCandidates) {
		if (
			!OG_METER_NAMES[meter as keyof typeof OG_METER_NAMES]?.has(candidate.rule.meter) ||
			!["token", "tokens"].includes(candidate.rule.unit.toLowerCase())
		) continue;
		const promotion = getPromotionPercent(candidate, standardCandidates) == null
			? null
			: getPromotionCandidate(candidate, standardCandidates);
		const price = promotion?.pricePerMillion ?? candidate.pricePerMillion;
		const promoted = promotion != null;
		if (best == null || price < best.price || (price === best.price && promoted && !best.promoted)) {
			best = { candidate, price, promoted };
		}
	}
	return best?.candidate ?? null;
}

/**
 * The promotional price to headline on the model OG image: the largest current
 * discount on the input or output list price, with its end time and the app it is
 * limited to. Null when the model has no current promotion.
 */
export function buildModelOgPromotion(pricing: ProviderPricing[], nowMs: number = Date.now()): OgPromotion | null {
	const { standardCandidates, listCandidates } = collectOgPriceCandidates(pricing, nowMs);
	let best: { percent: number; rule: PricingRule } | null = null;
	for (const meter of ["input", "output"]) {
		const cheapest = cheapestListCandidate(meter, listCandidates, standardCandidates);
		if (!cheapest) continue;
		const promotion = getPromotionCandidate(cheapest, standardCandidates);
		const percent = getPromotionPercent(cheapest, standardCandidates);
		if (!promotion || percent == null) continue;
		if (!best || percent > best.percent) best = { percent, rule: promotion.rule };
	}
	if (!best) return null;
	const endsAt = best.rule.effective_to && Number.isFinite(Date.parse(best.rule.effective_to))
		? best.rule.effective_to
		: undefined;
	const audience = audienceLabel(best.rule.match);
	return {
		label: formatPromotionPercent(best.percent),
		...(endsAt ? { endsAt } : {}),
		...(audience ? { audience } : {}),
	};
}

/** The lines under the discount on the OG banner: the app it is limited to and when it ends. */
export function promotionDetailLines(promotion: OgPromotion): string[] {
	const lines: string[] = [];
	if (promotion.audience) lines.push(`In ${promotion.audience}`);
	const endsAt = promotion.endsAt ? new Date(promotion.endsAt) : null;
	if (endsAt && !Number.isNaN(endsAt.getTime())) {
		const day = new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", timeZone: "UTC" }).format(endsAt);
		const time = new Intl.DateTimeFormat("en-US", { hour: "2-digit", minute: "2-digit", hour12: false, timeZone: "UTC" }).format(endsAt);
		lines.push(`Ends ${day}, ${time} UTC`);
	}
	return lines;
}

export function buildModelOgStats(model: ModelOverviewPage | null, pricing: ProviderPricing[]): OgStat[] {
	const contextLengths = pricing
		.flatMap((entry) => entry.provider_models)
		.map((providerModel) => Number(providerModel.context_length ?? 0))
		.filter((value) => Number.isFinite(value) && value > 0);
	const detailContext = model?.model_details.find((detail) => detail.detail_name === "input_context_length")?.detail_value;
	if (detailContext != null) contextLengths.push(Number(detailContext));
	const context = contextLengths.length ? Math.max(...contextLengths) : null;

	const { standardCandidates, listCandidates } = collectOgPriceCandidates(pricing, Date.now());
	const priceFor = (meter: string): { value: number; originalValue?: number; promotion?: string; audience?: string } | null => {
		const cheapest = cheapestListCandidate(meter, listCandidates, standardCandidates);
		if (!cheapest) return null;
		const promotionCandidate = getPromotionCandidate(cheapest, standardCandidates);
		const promotionPercent = getPromotionPercent(cheapest, standardCandidates);
		const hasPromotion = promotionCandidate != null && promotionPercent != null;
		const audience = hasPromotion ? audienceLabel(promotionCandidate.rule.match) : undefined;
		return {
			value: promotionCandidate && promotionPercent != null
				? promotionCandidate.pricePerMillion
				: cheapest.pricePerMillion,
			...(hasPromotion ? { originalValue: cheapest.pricePerMillion } : {}),
			...(promotionPercent != null ? { promotion: formatPromotionPercent(promotionPercent) } : {}),
			// A price limited to one app says which, so other apps do not look eligible.
			...(audience ? { audience } : {}),
		};
	};

	const stats: OgStat[] = [];
	if (context) stats.push({ label: "CONTEXT", value: formatOgContext(context), helper: "tokens" });
	const inputPrice = priceFor("input");
	if (inputPrice != null) {
		stats.push({
			label: "INPUT",
			value: formatUsdHeadlinePrice(inputPrice.value),
			...(inputPrice.originalValue == null ? {} : { originalValue: formatUsdHeadlinePrice(inputPrice.originalValue) }),
			helper: inputPrice.audience ? `per 1M tokens in ${inputPrice.audience}` : "per 1M tokens",
			promotion: inputPrice.promotion,
		});
	}
	const outputPrice = priceFor("output");
	if (outputPrice != null) {
		stats.push({
			label: "OUTPUT",
			value: formatUsdHeadlinePrice(outputPrice.value),
			...(outputPrice.originalValue == null ? {} : { originalValue: formatUsdHeadlinePrice(outputPrice.originalValue) }),
			helper: outputPrice.audience ? `per 1M tokens in ${outputPrice.audience}` : "per 1M tokens",
			promotion: outputPrice.promotion,
		});
	}
	const releaseDate = formatOgDate(model?.release_date);
	const announcementDate = formatOgDate(model?.announcement_date);
	if (releaseDate) stats.push({ label: "RELEASED", value: releaseDate });
	else if (announcementDate) stats.push({ label: "ANNOUNCED", value: announcementDate });
	return stats;
}
