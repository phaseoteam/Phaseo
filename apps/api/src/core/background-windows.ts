// Purpose: OpenAI discounted background completion windows on the Responses API (public beta, 2026-11-18).
// Why: `background_options.completion_window` "2h" / "8h" bills tokens 30% / 40% below Standard, but only
//      on OpenAI, only for some models, only with background=true, no streaming, and only when the request
//      runs on Standard processing. Every rule lives here so routing, the executor and billing agree.
// How: Pure helpers: read and validate the window, decide which routes can serve it, and price it.

import type { PriceCard } from "@pipeline/pricing/types";
import { canonicalPricingPlan } from "@pipeline/pricing/service-tiers";

export const BACKGROUND_COMPLETION_WINDOWS = ["soonest", "2h", "8h"] as const;
export type BackgroundCompletionWindow = (typeof BACKGROUND_COMPLETION_WINDOWS)[number];
export type DiscountedCompletionWindow = Exclude<BackgroundCompletionWindow, "soonest">;

export type BackgroundOptions = {
	completionWindow?: BackgroundCompletionWindow;
	continuationId?: string;
};

/** Multiplier on Standard token rates for each discounted window, in tenths (OpenAI: 30% and 40% below Standard). */
export const DISCOUNTED_WINDOW_RATE_TENTHS: Record<DiscountedCompletionWindow, number> = {
	"2h": 7,
	"8h": 6,
};

/** Pricing plan names used when a discounted window is billed. Derived from standard rules, never stored. */
export const DISCOUNTED_WINDOW_PRICING_PLAN: Record<DiscountedCompletionWindow, string> = {
	"2h": "background_2h",
	"8h": "background_8h",
};

// OpenAI direct only. openai-eu is left out until OpenAI documents the windows for EU data residency.
const WINDOW_PROVIDERS = new Set(["openai"]);

// Upstream model IDs OpenAI lists for the beta. Pro variants and older models answer
// 400 "Background completion windows are not supported for this model." (probed 2026-11-19).
// GPT-6.3 Astra and Sol are assumed to keep 6.2's windows: OpenAI gave 6.2 no Flex and says Flex
// won't be added to new models. Unconfirmed until 6.3 launches.
const WINDOW_MODELS = new Set(["gpt-6.3-astra", "gpt-6.3-sol", "gpt-6.2-astra", "gpt-6.2-sol", "gpt-6.1-terra", "gpt-6-luna"]);

export function isDiscountedCompletionWindow(value: unknown): value is DiscountedCompletionWindow {
	return value === "2h" || value === "8h";
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

/** The request's `background_options`, normalized. Unknown values are left to schema validation. */
export function readBackgroundOptions(body: unknown): BackgroundOptions | undefined {
	if (!isRecord(body)) return undefined;
	const raw = body.background_options;
	if (!isRecord(raw)) return undefined;
	const out: BackgroundOptions = {};
	const window = typeof raw.completion_window === "string" ? raw.completion_window.trim().toLowerCase() : "";
	if ((BACKGROUND_COMPLETION_WINDOWS as readonly string[]).includes(window)) {
		out.completionWindow = window as BackgroundCompletionWindow;
	}
	const continuationId = typeof raw.continuation_id === "string" ? raw.continuation_id.trim() : "";
	if (continuationId) out.continuationId = continuationId;
	return Object.keys(out).length ? out : undefined;
}

export function readDiscountedWindow(body: unknown): DiscountedCompletionWindow | undefined {
	const window = readBackgroundOptions(body)?.completionWindow;
	return isDiscountedCompletionWindow(window) ? window : undefined;
}

/** Whether a route can run `background_options` at all (any window, or a continuation ID). */
export function routeSupportsBackgroundOptions(providerId: string | null | undefined): boolean {
	return WINDOW_PROVIDERS.has(String(providerId ?? "").trim().toLowerCase());
}

/** Whether a route can run a discounted (2h / 8h) window. */
export function routeSupportsDiscountedWindow(
	providerId: string | null | undefined,
	apiModelId: string | null | undefined,
): boolean {
	if (!routeSupportsBackgroundOptions(providerId)) return false;
	const model = String(apiModelId ?? "").trim().toLowerCase().replace(/^openai\//, "");
	return WINDOW_MODELS.has(model);
}

/**
 * Model pages present the windows as "Flex 2h" and "Flex 8h", so callers may ask for them the way
 * they ask for Flex: `service_tier: "flex"` plus `background_options.completion_window`. OpenAI only
 * discounts the window on Standard processing, so flex becomes "default" here. A window also
 * implies `background: true` when the caller left it out. Runs before validation and routing.
 */
export function normalizeFlexWindowRequest<T>(endpoint: string, body: T): T {
	if (endpoint !== "responses" || !isRecord(body)) return body;
	const window = readBackgroundOptions(body)?.completionWindow;
	if (!window) return body;
	const tier = typeof body.service_tier === "string" ? body.service_tier.trim().toLowerCase() : "";
	const flexToStandard = tier === "flex" && isDiscountedCompletionWindow(window);
	const impliedBackground = body.background === undefined;
	if (!flexToStandard && !impliedBackground) return body;
	const next: Record<string, unknown> = { ...body };
	if (flexToStandard) next.service_tier = "default";
	if (impliedBackground) next.background = true;
	return next as T;
}

export type BackgroundOptionsIssue = { path: (string | number)[]; message: string };

/**
 * Request-level rules OpenAI enforces, checked before routing so the caller gets a
 * gateway error instead of an upstream 400 (messages match OpenAI's wording).
 */
export function validateBackgroundOptions(body: Record<string, unknown>): BackgroundOptionsIssue[] {
	const window = readDiscountedWindow(body);
	if (!window) return [];
	const issues: BackgroundOptionsIssue[] = [];
	// A missing `background` is implied by the window (see normalizeFlexWindowRequest); only an explicit false conflicts.
	if (body.background === false) {
		issues.push({ path: ["background_options", "completion_window"], message: "A completion window runs in the background. Remove background: false." });
	}
	if (body.stream === true) {
		issues.push({ path: ["stream"], message: "A completion window requires stream to be false." });
	}
	const tier = typeof body.service_tier === "string" ? body.service_tier.trim().toLowerCase() : "";
	if (tier && !["auto", "default", "standard", "flex"].includes(tier)) {
		issues.push({
			path: ["service_tier"],
			message: "A completion window runs on Flex pricing. Set service_tier to \"flex\" or leave it unset.",
		});
	}
	return issues;
}

type CandidateLike = { providerId: string; apiModelId?: string | null };

/**
 * Keeps only routes that can serve the request's background options. A discounted window needs a
 * supported OpenAI model; "soonest" or a bare continuation ID only needs OpenAI. Requests without
 * background_options keep every route.
 */
export function filterBackgroundWindowCandidates<T extends CandidateLike>(
	body: unknown,
	providers: T[],
): { providers: T[]; droppedProviderIds: string[]; window?: BackgroundCompletionWindow } {
	const options = readBackgroundOptions(body);
	if (!options) return { providers, droppedProviderIds: [] };
	const discounted = isDiscountedCompletionWindow(options.completionWindow);
	const kept: T[] = [];
	const dropped: string[] = [];
	for (const candidate of providers) {
		const ok = discounted
			? routeSupportsDiscountedWindow(candidate.providerId, candidate.apiModelId)
			: routeSupportsBackgroundOptions(candidate.providerId);
		if (ok) kept.push(candidate);
		else dropped.push(candidate.providerId);
	}
	return { providers: kept, droppedProviderIds: dropped, window: options.completionWindow };
}

/**
 * The card a discounted window is billed with: each standard rule scaled by the window's rate
 * and relabelled with the window's plan. Rules for other plans are dropped, since OpenAI only
 * discounts Standard processing. Returns null when the card has no standard rules.
 */
export function deriveDiscountedWindowPriceCard(card: PriceCard | null | undefined, window: DiscountedCompletionWindow): PriceCard | null {
	if (!card || !Array.isArray(card.rules)) return null;
	const rate = DISCOUNTED_WINDOW_RATE_TENTHS[window];
	const plan = DISCOUNTED_WINDOW_PRICING_PLAN[window];
	const rules = card.rules
		.filter((rule) => canonicalPricingPlan(rule.pricing_plan) === "standard")
		.map((rule) => ({
			...rule,
			pricing_plan: plan,
			price_per_unit: scalePrice(rule.price_per_unit, rate),
		}));
	if (!rules.length) return null;
	return { ...card, rules } as PriceCard;
}

/**
 * Exact decimal scaling of a stored price string by `tenths / 10` (prices are strings to keep
 * precision; float math would turn "0.0000001" × 0.7 into "7e-8" or 6.999…e-8).
 */
export function scalePrice(value: unknown, tenths: number): string {
	const text = String(value ?? "").trim();
	const match = /^(\d*)(?:\.(\d*))?$/.exec(text);
	if (!match || (!match[1] && !match[2])) return text || "0";
	const intPart = match[1] || "0";
	const fracPart = match[2] ?? "";
	const scaled = BigInt(intPart + fracPart) * BigInt(tenths);
	const scale = fracPart.length + 1;
	const digits = scaled.toString().padStart(scale + 1, "0");
	const whole = digits.slice(0, digits.length - scale).replace(/^0+(?=\d)/, "");
	const frac = digits.slice(digits.length - scale).replace(/0+$/, "");
	return frac ? `${whole}.${frac}` : whole;
}
