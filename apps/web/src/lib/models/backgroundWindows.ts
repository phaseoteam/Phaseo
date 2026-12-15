// OpenAI's discounted background completion windows: Responses API requests with `background: true`
// and `background_options.completion_window` "2h" or "8h" are billed at a fixed fraction of the
// route's Standard prices. The catalogue keeps them on the route, not as SKUs, so the model page
// derives each window's prices from Standard and shows it as its own service tier.

export type BackgroundCompletionWindow = {
	window: string;
	standard_multiplier: number;
};

export type BackgroundCompletionWindows = {
	status: "official" | "assumed_predecessor";
	source_url?: string | null;
	checked_at?: string | null;
	windows: BackgroundCompletionWindow[];
};

/** Matches the gateway's billing plan names, e.g. "background_2h". */
const BACKGROUND_WINDOW_PLAN_PATTERN = /^background_([1-9]\d{0,2})h$/;
const WINDOW_PATTERN = /^[1-9]\d{0,2}h$/;
const STATUSES = new Set(["official", "assumed_predecessor"]);

function isRecord(value: unknown): value is Record<string, unknown> {
	return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

export function backgroundWindowPlan(window: string): string {
	return `background_${window}`;
}

export function isBackgroundWindowPlan(plan: string | null | undefined): boolean {
	return BACKGROUND_WINDOW_PLAN_PATTERN.test(String(plan ?? "").trim().toLowerCase());
}

/** The window's length in hours for a plan like "background_8h", or null for other plans. */
export function backgroundWindowHours(plan: string | null | undefined): number | null {
	const match = BACKGROUND_WINDOW_PLAN_PATTERN.exec(String(plan ?? "").trim().toLowerCase());
	return match ? Number(match[1]) : null;
}

/** "2h" for "background_2h". */
export function backgroundWindowLabel(plan: string | null | undefined): string | null {
	const hours = backgroundWindowHours(plan);
	return hours == null ? null : `${hours}h`;
}

/** Tiers that run asynchronously, so live latency, throughput and uptime do not describe them. */
export function isAsynchronousServiceTier(plan: string | null | undefined): boolean {
	return String(plan ?? "").trim().toLowerCase() === "batch" || isBackgroundWindowPlan(plan);
}

/**
 * Resolve aliases and specialized plans to their semantic tier for presentation.
 * Background windows reuse Flex colours; Fast and Highspeed are Priority aliases.
 */
export function getServiceTierVisualPlan(plan: string): string {
	const normalizedPlan = String(plan ?? "").trim().toLowerCase();
	if (isBackgroundWindowPlan(normalizedPlan)) return "flex";
	if (["fast", "highspeed", "high-speed"].includes(normalizedPlan)) return "priority";
	return normalizedPlan;
}

/** Validated windows; malformed entries are dropped and null is returned when none are left. */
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
		if (typeof multiplier !== "number" || !Number.isFinite(multiplier) || multiplier <= 0 || multiplier >= 1) continue;
		seen.add(window);
		windows.push({ window, standard_multiplier: multiplier });
	}
	if (windows.length === 0) return null;
	return {
		status: status as BackgroundCompletionWindows["status"],
		source_url: typeof value.source_url === "string" ? value.source_url : null,
		checked_at: typeof value.checked_at === "string" ? value.checked_at : null,
		windows,
	};
}
