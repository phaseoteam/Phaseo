import type { PriceEdit as Change } from "./provider-hub-price-schema";

type Meter = { meter_key: string; price_nanos: number; unit: string; unit_quantity: number; conditions?: unknown[] };
export type PriceDocument = { data: { id: string; pricing?: Meter[]; service_tiers?: { service_tier: string; pricing: Meter[] }[] }[] };

// One USD per million tokens is exactly 1,000 nanos per token. A smaller
// unit may make the requested rate unrepresentable. Never round a billable rate.
function nanos(rate: number, quantity: number) {
	if (!Number.isFinite(rate) || rate < 0 || rate > 1e9 || !Number.isSafeInteger(quantity) || quantity <= 0) return null;
	const [mantissa, exponent] = String(rate).split("e");
	const [whole, fraction = ""] = mantissa.split(".");
	const scale = fraction.length - Number(exponent ?? 0);
	const numerator = BigInt(whole + fraction) * BigInt(quantity) * 1000n * 10n ** BigInt(Math.max(-scale, 0));
	const denominator = 10n ** BigInt(Math.max(scale, 0));
	if (numerator % denominator !== 0n) return null;
	const value = Number(numerator / denominator);
	return Number.isSafeInteger(value) ? value : null;
}

export function patchPrices<T extends PriceDocument>(source: T, change: Change): T | null {
	const document = structuredClone(source);
	const models = document.data.filter(model => model.id === change.model);
	if (models.length !== 1) return null;
	const model = models[0];
	const offers = model.service_tiers ? model.service_tiers.filter(t => t.service_tier === change.tier)
		: change.tier === "standard" ? [model] : [];
	if (offers.length !== 1) return null;
	const offer = offers[0];
	if (!offer?.pricing) return null;
	const keys = { input: ["input_text_tokens", "input_tokens"], output: ["output_text_tokens", "output_tokens"],
		cache: ["cached_read_text_tokens", "implicit_cached_input_text_tokens", "cached_read_tokens"] };
	let changed = false;
	for (const key of ["input", "output", "cache"] as const) {
		const matches = offer.pricing.filter(meter => keys[key].includes(meter.meter_key));
		const before = change.before[key], after = change.after[key];
		if (before === null && after === null && !matches.length) continue;
		const meter = matches[0];
		if (matches.length !== 1 || before === null || after === null || meter.unit !== "token" || meter.conditions?.length
			|| nanos(before, meter.unit_quantity) !== meter.price_nanos) return null;
		const next = nanos(after, meter.unit_quantity);
		if (next == null) return null;
		if (next !== meter.price_nanos) changed = true;
		meter.price_nanos = next;
	}
	return changed ? document : null;
}
