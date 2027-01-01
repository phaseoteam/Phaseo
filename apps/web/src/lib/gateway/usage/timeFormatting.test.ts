import { expect, test, vi } from "vitest";
import { createWordyDateTimeFormatter, formatWordyDateTime } from "./timeFormatting";

test("request timestamps reuse one formatter per year style", () => {
	vi.useFakeTimers();
	try {
		vi.setSystemTime(new Date(2026, 5, 1));
		const current = new Date(2026, 0, 1, 0, 1);
		const previous = new Date(2025, 11, 31, 23, 59);
		const options = {
			month: "short", day: "2-digit", hour: "2-digit", minute: "2-digit", hour12: false,
		} as const;
		const short = new Intl.DateTimeFormat("fr-FR", options).format(current);
		const long = new Intl.DateTimeFormat("fr-FR", { ...options, year: "numeric" }).format(previous);
		const constructors = vi.spyOn(Intl, "DateTimeFormat");
		const format = createWordyDateTimeFormatter({ locale: "fr-FR", includeTime: true });
		expect(format(null)).toBe("-");
		expect(format(new Date(NaN))).toBe("-");
		expect(format("malformed")).toBe("malformed");
		expect(constructors).not.toHaveBeenCalled();
		expect([current, previous, current.toISOString(), previous.toISOString()].map(format))
			.toEqual([short, long, short, long]);
		expect(constructors).toHaveBeenCalledTimes(2);
	} finally {
		vi.restoreAllMocks();
		vi.useRealTimers();
	}
});

test("single dates respect explicit year and date-only options", () => {
	const date = new Date(2001, 4, 6);
	expect(formatWordyDateTime(date, { includeYear: false })).toBe(
		new Intl.DateTimeFormat("en-US", { month: "short", day: "2-digit" }).format(date),
	);
});
