import { computeRoutingCosts, DEFAULT_OUTPUT_TOKENS, DEFAULT_PROMPT_TOKENS } from "../../../../../../api/src/pipeline/execute/routing-cost-model";
import type { ExperimentReport, ExperimentEdit } from "../../../../../../web-api/src/routes/account/provider-hub-experiment-schema";
import type { HubReport as TrafficReport } from "../../../../../../web-api/src/routes/account/provider-hub-report";

export type { ExperimentReport, ExperimentEdit };
export type HubReport = TrafficReport & {
	publication?: { version: string; remote: boolean } | null;
	experiment?: ExperimentReport;
	experimentUnavailable?: boolean;
	schedules?: import("./providerDraft").Schedule[];
};
export type Offer = { slug: string; model: string };
export type Publication = Offer & Pick<HubReport,"schedules"> & NonNullable<HubReport["publication"]>;
export type Tier = HubReport["tiers"][number];
export type Rates = NonNullable<Tier["rates"]>;
type Workload = { prompt: number; output: number; hit: number };
export type Draft = Record<"input" | "output" | "cache" | "prompt" | "completion" | "hit" | "speed" | "ttft", string>;

export function initialDraft(tier: Tier, rates: Rates): Draft {
	return {
		input: String(rates.input), output: String(rates.output), cache: rates.cache == null ? "" : String(rates.cache),
		prompt: String(tier.mix?.prompt || DEFAULT_PROMPT_TOKENS), completion: String(tier.mix?.output || DEFAULT_OUTPUT_TOKENS),
		hit: String(tier.cachePct1h ?? 0), speed: tier.speed == null ? "" : String(tier.speed), ttft: tier.ttft == null ? "" : String(tier.ttft),
	};
}

// Scale the original rates, never a previously discounted draft. Work in decimal
// digits so a binary rounding artefact cannot change the reviewed amount.
export function adjustRates(initial: Draft, basisPoints: number) {
	if (!Number.isInteger(basisPoints) || basisPoints < -10000 || basisPoints > 10000) return null;
	const adjust = (rate: string) => {
		if (rate === "") return "";
		const [mantissa, exponent = "0"] = rate.split("e");
		const [whole, fraction = ""] = mantissa.split(".");
		const scaled = BigInt(whole + fraction) * BigInt(10000 + basisPoints);
		return String(Number(String(scaled) + "e" + (Number(exponent) - fraction.length - 4)));
	};
	return { input: adjust(initial.input), cache: adjust(initial.cache), output: adjust(initial.output) };
}

function cost(rates: Rates, mix: Workload) {
	return (mix.prompt * ((1 - mix.hit) * rates.input + mix.hit * (rates.cache ?? rates.input)) + mix.output * rates.output) / 1_000_000;
}

// Use the same request and public peer measurements in both runs. Historical totals
// aren't live decayed evidence, so leave the v11 confidence adjustment at zero.
function share(tier: Tier, rates: Rates, mix: Workload, speed: number, ttft: number) {
	if (!tier.textActive || !tier.signal || !tier.peers.length || tier.poolSize !== tier.peers.length + 1) return null;
	const pool = [{ ...tier.signal, speed, ttft, rates }, ...tier.peers];
	const scores = computeRoutingCosts(pool.map((offer, i) => ({
		key: String(i), errorRate: offer.failure, rateLimitedShare: offer.capacity,
		prices: {
			input: offer.rates.input / 1e6, output: offer.rates.output / 1e6,
			cachedRead: offer.rates.cache == null ? null : offer.rates.cache / 1e6,
		},
		health: {
			lat_ewma_60s: offer.ttft, tp_ewma_60s: offer.speed, rec_ok_ew_60s: 0,
			tok_weight: 1, prompt_tok_ewma: mix.prompt, cached_tok_ewma: mix.prompt * mix.hit, out_tok_ewma: mix.output,
		},
	})), "routing-cost-v11");
	const total = [...scores.values()].reduce((sum, row) => sum + row.shareWeight, 0);
	return scores.get("0")!.shareWeight / total;
}

export function simulate(tier: Tier, draft: Draft) {
	if (!tier.rates) return null;
	const rates = { input: Number(draft.input), output: Number(draft.output), cache: draft.cache === "" ? null : Number(draft.cache) };
	const mix = { prompt: Number(draft.prompt), output: Number(draft.completion), hit: Number(draft.hit) / 100 };
	const speed = Number(draft.speed);
	const ttft = Number(draft.ttft);
	if (!draft.input || !draft.output || !draft.hit || !Number.isFinite(mix.hit) || mix.hit < 0 || mix.hit > 1
		|| [mix.prompt, mix.output].some(n => !Number.isSafeInteger(n) || n < 1 || n > 100_000_000)
		|| Object.values(rates).some(n => n != null && (!Number.isFinite(n) || n < 0 || n > 1e9))
		|| (tier.signal && [speed, ttft].some(n => !Number.isFinite(n) || n <= 0 || n > 1e9))) return null;
	return {
		base: { cost: cost(tier.rates, mix), share: share(tier, tier.rates, mix, tier.speed!, tier.ttft!) },
		scenario: { cost: cost(rates, mix), share: share(tier, rates, mix, speed, ttft) },
	};
}

export function trafficTotals(hours: Tier["hours"]) {
	const total = (field: Exclude<keyof Tier["hours"][number], "start">) => hours.reduce((sum, row) => sum + row[field], 0);
	const eligible = total("eligible");
	return {
		completed: total("completed"), requests: total("requests"), eligible,
		success: eligible ? total("succeeded") / eligible : null, capacity: total("capacity"),
		unreachable: total("unreachable"), errors: total("errors"), limited: total("limited"),
	};
}
