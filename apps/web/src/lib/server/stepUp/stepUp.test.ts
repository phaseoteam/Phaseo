import { describe, expect, it } from "vitest";
import { generateStepUpCode, latestTotpVerification, sessionIdFromClaims, stepUpCodeHash, totpConfirms } from "./stepUp";
import { readRequestRiskContext, userAgentFamily } from "@/lib/server/purchaseRisk/requestContext";
import { stepUpEmailContent } from "./stepUpEmail";

const NOW = Date.parse("2026-12-09T14:00:00Z");
const at = (secondsAgo: number) => Math.floor(NOW / 1000) - secondsAgo;

describe("authenticator-app confirmation from the session token", () => {
	const claims = (amr: unknown) => ({ session_id: "4b0e5c0e-8d1e-4c5a-9a55-0f5c1d2e3f40", amr });

	it("reads the session id", () => {
		expect(sessionIdFromClaims(claims([]))).toBe("4b0e5c0e-8d1e-4c5a-9a55-0f5c1d2e3f40");
		expect(sessionIdFromClaims({ session_id: "nope" })).toBeNull();
		expect(sessionIdFromClaims(null)).toBeNull();
	});

	it("only counts totp entries", () => {
		expect(latestTotpVerification(claims([{ method: "password", timestamp: at(5) }]))).toBeNull();
		expect(latestTotpVerification(claims([{ method: "totp", timestamp: at(500) }, { method: "totp", timestamp: at(30) }]))).toBe(at(30));
	});

	it("accepts a verification within 10 minutes for a session-wide confirmation", () => {
		expect(totpConfirms(claims([{ method: "totp", timestamp: at(9 * 60) }]), { since: null, assessmentId: null }, NOW)).toBe(true);
		expect(totpConfirms(claims([{ method: "totp", timestamp: at(11 * 60) }]), { since: null, assessmentId: null }, NOW)).toBe(false);
	});

	it("needs a verification after the purchase asked, for a purchase-specific confirmation", () => {
		const since = new Date(NOW - 60_000);
		expect(totpConfirms(claims([{ method: "totp", timestamp: at(120) }]), { since, assessmentId: "a" }, NOW)).toBe(false);
		expect(totpConfirms(claims([{ method: "totp", timestamp: at(10) }]), { since, assessmentId: "a" }, NOW)).toBe(true);
	});

	it("ignores the sign-in password, however recent", () => {
		expect(totpConfirms(claims([{ method: "password", timestamp: at(1) }]), { since: null, assessmentId: null }, NOW)).toBe(false);
	});
});

describe("email codes", () => {
	it("are six digits", () => {
		for (let i = 0; i < 50; i += 1) expect(generateStepUpCode()).toMatch(/^[0-9]{6}$/);
	});

	it("hash per session, so a code from one session is useless in another", async () => {
		const a = await stepUpCodeHash("s1", "123456");
		expect(a).toMatch(/^[0-9a-f]{64}$/);
		expect(await stepUpCodeHash("s1", "123456")).toBe(a);
		expect(await stepUpCodeHash("s2", "123456")).not.toBe(a);
	});

	it("say what is being confirmed, and escape it", () => {
		const content = stepUpEmailContent({ code: "042137", amountCents: 31_500 });
		expect(content.subject).toBe("042137 is your Phaseo confirmation code");
		expect(content.text).toContain("a $315.00 credit purchase");
		expect(content.html).toContain("042137");
		expect(content.html).not.toContain("{{");
	});
});

describe("request risk context", () => {
	const request = (headers: Record<string, string>, cf?: unknown) => Object.assign(new Request("https://phaseo.app/", { headers }), cf ? { cf } : {});

	it("reads Cloudflare's country and time zone", () => {
		const context = readRequestRiskContext(request({ "cf-ipcountry": "gb", "user-agent": "Mozilla/5.0 (Windows NT 10.0) Chrome/130.0 Safari/537.36" }, { timezone: "Europe/London" }), { timeZone: "Europe/Paris", deviceId: "abcdefghijklmnop1234" });
		expect(context).toMatchObject({ ipCountry: "GB", ipTimeZone: "Europe/London", browserTimeZone: "Europe/Paris", uaFamily: "Chrome/Windows", deviceId: "abcdefghijklmnop1234", automationHint: false });
	});

	it("drops unknown or malformed values", () => {
		const context = readRequestRiskContext(request({ "cf-ipcountry": "XX" }), { timeZone: "Mars/Olympus", deviceId: "short", dialogOpenMs: "fast" });
		expect(context).toMatchObject({ ipCountry: null, browserTimeZone: null, deviceId: null, dialogOpenMs: null });
		expect(readRequestRiskContext(request({ "cf-ipcountry": "T1" }), null).ipCountry).toBe("T1");
	});

	it("spots automation from the browser flag or the user agent", () => {
		expect(readRequestRiskContext(request({}), { webdriver: true }).automationHint).toBe(true);
		expect(readRequestRiskContext(request({ "user-agent": "Mozilla/5.0 HeadlessChrome/130.0" }), null).automationHint).toBe(true);
		expect(readRequestRiskContext(request({ "user-agent": "python-requests/2.32" }), null).automationHint).toBe(true);
	});

	it("names browser families", () => {
		expect(userAgentFamily("Mozilla/5.0 (Macintosh; Intel Mac OS X 14_0) AppleWebKit/605.1.15 Version/17.0 Safari/605.1.15")).toBe("Safari/macOS");
		expect(userAgentFamily("Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) CriOS/130.0 Mobile Safari/604.1")).toBe("Chrome/iOS");
		expect(userAgentFamily("Mozilla/5.0 (Windows NT 10.0) Chrome/130.0 Safari/537.36 Edg/130.0")).toBe("Edge/Windows");
		expect(userAgentFamily(null)).toBeNull();
	});
});
