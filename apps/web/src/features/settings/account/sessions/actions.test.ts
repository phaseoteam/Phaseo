import { describe, expect, it } from "vitest";
import { splitUaFamily, toAccountSessions } from "./actions";

describe("splitUaFamily", () => {
	it("splits the recorded browser family and drops unknown parts", () => {
		expect(splitUaFamily("Chrome/Windows")).toEqual({ browser: "Chrome", os: "Windows" });
		expect(splitUaFamily("Other/macOS")).toEqual({ browser: null, os: "macOS" });
		expect(splitUaFamily(null)).toEqual({ browser: null, os: null });
	});
});

describe("toAccountSessions", () => {
	const row = (id: string, extra: Record<string, unknown> = {}) => ({
		id, created_at: "2026-12-01T10:00:00Z", last_active_at: "2026-12-09T10:00:00Z", aal: "aal1", ua_family: "Safari/iOS", country: "GB", city: "Leeds", ...extra,
	});

	it("puts this device first and marks it, keeping the rest in activity order", () => {
		const sessions = toAccountSessions([row("a"), row("b", { aal: "aal2" }), row("c")], "b");
		expect(sessions.map((s) => [s.id, s.current])).toEqual([["b", true], ["a", false], ["c", false]]);
		expect(sessions[0]).toMatchObject({ browser: "Safari", os: "iOS", country: "GB", city: "Leeds", twoFactor: true });
	});

	it("marks nothing as this device when the token has no session id", () => {
		expect(toAccountSessions([row("a")], null).some((s) => s.current)).toBe(false);
	});
});
