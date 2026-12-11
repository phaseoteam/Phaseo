// OpenAI's discounted background completion windows (Responses API, `background: true` with
// `background_options.completion_window` "2h" or "8h"). They are billed as a fixed fraction of the
// route's Standard prices, so the catalogue keeps them as route metadata
// (`v2_model_provider_routes.metadata.background_completion_windows`) rather than as SKUs: a SKU on an
// unknown tier would be read as Standard and lower the model's headline price.

export type BackgroundCompletionWindow = {
	window: string;
	standard_multiplier: number;
};

export type BackgroundCompletionWindows = {
	status: "official" | "assumed_predecessor";
	source_url: string | null;
	checked_at: string | null;
	windows: BackgroundCompletionWindow[];
};

const STATUSES = new Set(["official", "assumed_predecessor"]);
const WINDOW_PATTERN = /^[1-9]\d{0,2}h$/;

function isRecord(value: unknown): value is Record<string, unknown> {
	return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

/** The route's windows, validated. Malformed entries are dropped; null when nothing valid is left. */
export function parseBackgroundCompletionWindows(value: unknown): BackgroundCompletionWindows | null {
	if (!isRecord(value)) return null;
	const status = typeof value.status === "string" ? value.status.trim().toLowerCase() : "";
	if (!STATUSES.has(status) || !Array.isArray(value.windows)) return null;
	const seen = new Set<string>();
	const windows: BackgroundCompletionWindow[] = [];
	for (const entry of value.windows) {
		if (!isRecord(entry)) continue;
		const window = typeof entry.window === "string" ? entry.window.trim().toLowerCase() : "";
		const multiplier = entry.standard_multiplier;
		if (!WINDOW_PATTERN.test(window) || seen.has(window)) continue;
		// A window is a discount on Standard; anything else is a data error.
		if (typeof multiplier !== "number" || !Number.isFinite(multiplier) || multiplier <= 0 || multiplier >= 1) continue;
		seen.add(window);
		windows.push({ window, standard_multiplier: multiplier });
	}
	if (windows.length === 0) return null;
	windows.sort((left, right) => Number.parseInt(left.window, 10) - Number.parseInt(right.window, 10));
	const sourceUrl = typeof value.source_url === "string" && /^https:\/\//i.test(value.source_url.trim()) ? value.source_url.trim() : null;
	const checkedAt = typeof value.checked_at === "string" && value.checked_at.trim() ? value.checked_at.trim() : null;
	return { status: status as BackgroundCompletionWindows["status"], source_url: sourceUrl, checked_at: checkedAt, windows };
}

/** The windows on route metadata, validated. */
export function routeBackgroundCompletionWindows(metadata: unknown): BackgroundCompletionWindows | null {
	return isRecord(metadata) ? parseBackgroundCompletionWindows(metadata.background_completion_windows) : null;
}

type RuleLike = { model_key?: unknown; pricing_plan?: unknown; effective_to?: unknown };
type ModelLike = { id?: unknown; api_provider_id?: unknown; model_id?: unknown; background_completion_windows?: unknown };

function text(value: unknown): string {
	return String(value ?? "").trim();
}

/** Whether a route has a Standard price that is current or upcoming; windows are derived from it. */
function hasActiveStandardRule(rules: RuleLike[], routePrefix: string, nowMs: number): boolean {
	return rules.some((rule) => {
		if ((text(rule.pricing_plan).toLowerCase() || "standard") !== "standard") return false;
		if (!text(rule.model_key).startsWith(routePrefix)) return false;
		const to = rule.effective_to ? Date.parse(String(rule.effective_to)) : Number.POSITIVE_INFINITY;
		return !(nowMs >= to);
	});
}

/**
 * Sets `background_completion_windows` on each provider model where the route has an active
 * Standard price, and leaves the field off everywhere else. Windows come from `windowsByRouteId` (keyed by provider model id) or,
 * when that is omitted, from the field already on the model.
 */
export function attachBackgroundCompletionWindows<T extends { provider_models?: unknown; pricing_rules?: unknown }>(
	providers: T[],
	windowsByRouteId?: Map<string, BackgroundCompletionWindows>,
	nowMs = Date.now(),
): T[] {
	return providers.map((provider) => {
		if (!Array.isArray(provider.provider_models)) return provider;
		const rules = Array.isArray(provider.pricing_rules) ? provider.pricing_rules as RuleLike[] : [];
		return {
			...provider,
			provider_models: (provider.provider_models as ModelLike[]).map((model) => {
				const windows = windowsByRouteId
					? windowsByRouteId.get(text(model.id)) ?? null
					: parseBackgroundCompletionWindows(model.background_completion_windows);
				const routePrefix = `${text(model.api_provider_id)}:${text(model.model_id)}:`;
				const next: ModelLike = { ...model };
				delete next.background_completion_windows;
				if (windows && hasActiveStandardRule(rules, routePrefix, nowMs)) next.background_completion_windows = windows;
				return next;
			}),
		};
	});
}
