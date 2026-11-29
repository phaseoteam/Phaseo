// Time-windowed prices: the local/UTC display preference and how a pricing window's days and hours read.

import { useDisplayFormatters } from "@/components/providers/DisplayPreferencesProvider";
import type { ProviderPricing } from "@/lib/fetchers/models/getModelPricing";

function parseUtcClockMinutes(value: string | null | undefined): number | null {
	const match = String(value ?? "").match(/^([01]\d|2[0-3]):([0-5]\d)$/);
	if (!match) return null;
	return Number(match[1]) * 60 + Number(match[2]);
}

export function isUtcTimeWindowActiveNow(
	window: NonNullable<ProviderPricing["pricing_rules"][number]["time_windows"]>[number],
	now: Date,
): boolean {
	if (window.timezone !== "UTC") return false;
	const utcDay = PRICING_UTC_DAY_KEYS[now.getUTCDay()];
	if (window.days_of_week?.length && !window.days_of_week.includes(utcDay)) {
		return false;
	}
	const start = parseUtcClockMinutes(window.start_time);
	const end = parseUtcClockMinutes(window.end_time);
	if (start == null || end == null) return false;
	const nowMinutes = now.getUTCHours() * 60 + now.getUTCMinutes();
	if (start === end) return true;
	if (start < end) return nowMinutes >= start && nowMinutes < end;
	return nowMinutes >= start || nowMinutes < end;
}

export type PricingTimezoneMode = "local" | "utc";

export const PRICING_TIMEZONE_MODE_KEY = "phaseo:pricing-timezone-mode:v1";

export const PRICING_TIMEZONE_MODE_EVENT = "phaseo:pricing-timezone-mode-change";

const PRICING_UTC_DAY_KEYS = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"] as const;

export function getPricingTimezoneModeSnapshot(): PricingTimezoneMode {
	const mode = window.localStorage.getItem(PRICING_TIMEZONE_MODE_KEY);
	return mode === "utc" ? "utc" : "local";
}

export function getServerPricingTimezoneModeSnapshot(): PricingTimezoneMode {
	return "local";
}

export function subscribeToPricingTimezoneMode(onChange: () => void): () => void {
	window.addEventListener(PRICING_TIMEZONE_MODE_EVENT, onChange);
	window.addEventListener("storage", onChange);
	return () => {
		window.removeEventListener(PRICING_TIMEZONE_MODE_EVENT, onChange);
		window.removeEventListener("storage", onChange);
	};
}

export function formatPricingWindowDays(days: string[] | undefined, locale: string, everyDay: string): string {
	if (!days?.length) return everyDay;
	const dayIndex: Record<string, number> = {
		mon: 0,
		tue: 1,
		wed: 2,
		thu: 3,
		fri: 4,
		sat: 5,
		sun: 6,
	};
	return days
		.map((day) => {
			const index = dayIndex[day];
			if (index == null) return day;
			const date = new Date(Date.UTC(2024, 0, index + 1));
			return new Intl.DateTimeFormat(locale, { weekday: "short", timeZone: "UTC" }).format(date);
		})
		.join(", ");
}

export function formatPricingWindowRange(
	window: NonNullable<ProviderPricing["pricing_rules"][number]["time_windows"]>[number],
	mode: PricingTimezoneMode,
	now: Date,
	formatDateParts: ReturnType<typeof useDisplayFormatters>["dateParts"],
	formatTime: ReturnType<typeof useDisplayFormatters>["time"],
): string {
	if (mode === "utc") return `${window.start_time}–${window.end_time} UTC`;
	const start = parseUtcClockMinutes(window.start_time);
	const end = parseUtcClockMinutes(window.end_time);
	if (start == null || end == null) return `${window.start_time}–${window.end_time} UTC`;
	const allowedDays: Set<string> | null = window.days_of_week?.length ? new Set(window.days_of_week) : null;
	const day = new Date(now);
	day.setUTCHours(0, 0, 0, 0);
	for (let offset = 0; offset < 8; offset += 1) {
		const candidateDay = new Date(day.getTime() + offset * 86_400_000);
		if (allowedDays && !allowedDays.has(PRICING_UTC_DAY_KEYS[candidateDay.getUTCDay()])) continue;
		const startAt = new Date(candidateDay.getTime() + start * 60_000);
		const endAt = new Date(candidateDay.getTime() + end * 60_000 + (end <= start ? 86_400_000 : 0));
		const weekday = formatDateParts(startAt, { weekday: "short" });
		return `${weekday} ${formatTime(startAt)}–${formatTime(endAt)}`;
	}
	return `${window.start_time}–${window.end_time} UTC`;
}
