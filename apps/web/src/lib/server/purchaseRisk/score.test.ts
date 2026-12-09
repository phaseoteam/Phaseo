import { describe, expect, it } from "vitest";
import { scorePurchaseRisk, utcOffsetMinutes, type PurchaseRiskContext, type PurchaseRiskFeatures } from "./score";

const NOW = new Date("2026-12-09T14:00:00Z");
const daysAgo = (days: number) => new Date(NOW.getTime() - days * 86_400_000).toISOString();
const hoursAgo = (hours: number) => new Date(NOW.getTime() - hours * 3_600_000).toISOString();

// A settled customer: a year old, buys $20-$50 in the afternoon (London), from one browser.
function regular(overrides: Partial<PurchaseRiskFeatures> = {}): PurchaseRiskFeatures {
	return {
		accountCreatedAt: daysAgo(365),
		emailChangeRequestedAt: null,
		recoveryCompletedAt: null,
		hasTotp: false,
		totpCreatedAt: null,
		sessionCreatedAt: daysAgo(3),
		lastActivityBeforeSession: daysAgo(4),
		paidCount: 4,
		paidMaxCents: 5000,
		paidMedianCents: 2500,
		paidAt: ["2026-11-20T15:10:00Z", "2026-10-21T14:00:00Z", "2026-09-19T16:30:00Z", "2026-08-02T13:45:00Z"],
		recent24hCount: 0,
		recent24hCents: 0,
		displayTimeZone: "Europe/London",
		devices: [
			{ current: true, uaFamily: "Chrome/Windows", ipCountry: "GB", timeZone: "Europe/London", firstSeenAt: daysAgo(200), lastSeenAt: daysAgo(0) },
		],
		...overrides,
	};
}

function purchase(overrides: Partial<PurchaseRiskContext> = {}): PurchaseRiskContext {
	return {
		amountCents: 2500,
		now: NOW,
		purchaseCountry: "GB",
		ipCountry: "GB",
		ipTimeZone: "Europe/London",
		browserTimeZone: "Europe/London",
		uaFamily: "Chrome/Windows",
		automationHint: false,
		dialogOpenMs: 12_000,
		cardCreatedAt: new Date(daysAgo(300)),
		...overrides,
	};
}

const codes = (result: ReturnType<typeof scorePurchaseRisk>) => result.signals.map((signal) => signal.code);

describe("scorePurchaseRisk", () => {
	it("lets a usual purchase straight through", () => {
		const result = scorePurchaseRisk(regular(), purchase());
		expect(result.band).toBe("allow");
		expect(result.score).toBe(0);
		expect(codes(result)).toEqual(["familiar_pattern"]);
	});

	it("lets a small first purchase on a new account through", () => {
		const result = scorePurchaseRisk(
			regular({ accountCreatedAt: hoursAgo(2), paidCount: 0, paidMaxCents: null, paidMedianCents: null, paidAt: [], devices: [] }),
			purchase({ amountCents: 2000, cardCreatedAt: null }),
		);
		expect(result.band).toBe("allow");
	});

	it("asks for a first purchase over $300 (over $250, and a day's total over $300)", () => {
		const first = (amountCents: number) => scorePurchaseRisk(regular({ paidCount: 0, paidMaxCents: null, paidMedianCents: null, paidAt: [] }), purchase({ amountCents }));
		expect(first(30_000).band).toBe("allow");
		const result = first(40_000);
		expect(codes(result)).toEqual(expect.arrayContaining(["large_first_purchase", "high_spend_today"]));
		expect(result.band).toBe("confirm");
	});

	it("asks for this purchase specifically when a brand-new account buys big", () => {
		const result = scorePurchaseRisk(
			regular({ accountCreatedAt: hoursAgo(3), paidCount: 0, paidMaxCents: null, paidAt: [], devices: [] }),
			purchase({ amountCents: 120_000 }),
		);
		expect(codes(result)).toEqual(expect.arrayContaining(["large_first_purchase", "new_account_purchase", "high_spend_today"]));
		expect(result.band).toBe("confirm_fresh");
		// A new account weighs less: whoever made it owns its inbox. $300 asks once per session.
		const smaller = scorePurchaseRisk(
			regular({ accountCreatedAt: hoursAgo(3), paidCount: 0, paidMaxCents: null, paidAt: [], devices: [] }),
			purchase({ amountCents: 30_000 }),
		);
		expect(smaller.band).toBe("confirm");
	});

	it("asks when the amount is 5x or more the largest purchase before", () => {
		expect(scorePurchaseRisk(regular(), purchase({ amountCents: 25_000 })).band).toBe("confirm");
		const tenTimes = scorePurchaseRisk(regular(), purchase({ amountCents: 50_000 }));
		expect(tenTimes.signals.find((signal) => signal.code === "amount_far_above_history")?.points).toBe(40);
		// 4.9x is not flagged.
		expect(codes(scorePurchaseRisk(regular(), purchase({ amountCents: 24_500 })))).not.toContain("amount_far_above_history");
		// Nor is a small amount, however many times the last: $25 after a $5 trial.
		const trial = regular({ paidCount: 1, paidMaxCents: 500, paidMedianCents: 500 });
		expect(codes(scorePurchaseRisk(trial, purchase({ amountCents: 2500 })))).not.toContain("amount_far_above_history");
		expect(scorePurchaseRisk(trial, purchase({ amountCents: 2500 })).band).toBe("allow");
	});

	it("compares against the usual amount too, when one big purchase hides it", () => {
		const usual = regular({ paidCount: 5, paidMaxCents: 10_000, paidMedianCents: 2_000 });
		const result = scorePurchaseRisk(usual, purchase({ amountCents: 30_000 }));
		expect(codes(result)).toContain("amount_far_above_usual");
		expect(codes(result)).not.toContain("amount_far_above_history");
	});

	it("doesn't let a hijacked session on the owner's device buy fast at familiar amounts", () => {
		// $50 at a time is usual here, but a fourth in a day and $300 in total asks.
		const result = scorePurchaseRisk(regular({ recent24hCount: 3, recent24hCents: 27_500 }), purchase({ amountCents: 5_000 }));
		expect(codes(result)).toEqual(expect.arrayContaining(["many_purchases_today", "high_spend_today"]));
		expect(codes(result)).not.toContain("familiar_pattern");
		expect(result.band).toBe("confirm");
	});

	it("counts speed: a fourth purchase in a day and a large day's total", () => {
		const result = scorePurchaseRisk(regular({ recent24hCount: 3, recent24hCents: 95_000 }), purchase({ amountCents: 10_000 }));
		expect(codes(result)).toEqual(expect.arrayContaining(["many_purchases_today", "high_spend_today"]));
		expect(result.band).not.toBe("allow");
	});

	it("does not call a big day unusual for a workspace that always buys big", () => {
		const result = scorePurchaseRisk(regular({ paidMaxCents: 200_000, recent24hCents: 150_000, recent24hCount: 1 }), purchase({ amountCents: 100_000 }));
		expect(codes(result)).not.toContain("high_spend_today");
	});

	it("flags a card added today for a purchase over $200", () => {
		const result = scorePurchaseRisk(regular({ paidMaxCents: 50_000 }), purchase({ amountCents: 30_000, cardCreatedAt: new Date(hoursAgo(1)) }));
		expect(codes(result)).toContain("new_card_large_purchase");
	});

	it("asks after a long quiet spell, signed in moments ago, from a new browser in a new country", () => {
		const result = scorePurchaseRisk(
			regular({
				lastActivityBeforeSession: daysAgo(120),
				sessionCreatedAt: new Date(NOW.getTime() - 3 * 60_000).toISOString(),
				devices: [
					{ current: true, uaFamily: "Firefox/Linux", ipCountry: "RO", timeZone: "Europe/Bucharest", firstSeenAt: hoursAgo(0.05), lastSeenAt: hoursAgo(0) },
					{ current: false, uaFamily: "Chrome/Windows", ipCountry: "GB", timeZone: "Europe/London", firstSeenAt: daysAgo(200), lastSeenAt: daysAgo(120) },
				],
			}),
			purchase({ amountCents: 15_000, ipCountry: "RO", ipTimeZone: "Europe/Bucharest", browserTimeZone: "Europe/Bucharest", uaFamily: "Firefox/Linux" }),
		);
		expect(codes(result)).toEqual(expect.arrayContaining(["dormant_account", "new_device", "new_country", "country_mismatch", "fresh_session_purchase"]));
		expect(codes(result)).not.toContain("familiar_pattern");
		expect(result.band).toBe("confirm_fresh");
	});

	it("does not call every browser new while the device history is still being built", () => {
		const result = scorePurchaseRisk(
			regular({ devices: [{ current: true, uaFamily: "Chrome/Windows", ipCountry: "GB", timeZone: "Europe/London", firstSeenAt: hoursAgo(1), lastSeenAt: hoursAgo(0) }] }),
			purchase(),
		);
		expect(codes(result)).not.toContain("new_device");
	});

	it("notices a browser clock far from the IP's time zone and from the person's usual one", () => {
		const result = scorePurchaseRisk(regular(), purchase({ browserTimeZone: "Asia/Shanghai" }));
		expect(codes(result)).toEqual(expect.arrayContaining(["timezone_mismatch", "unfamiliar_timezone"]));
	});

	it("does not treat a VPN-free trip within the same offset as unusual", () => {
		const result = scorePurchaseRisk(regular(), purchase({ browserTimeZone: "Europe/Dublin", ipTimeZone: "Europe/Dublin", ipCountry: "IE", purchaseCountry: "GB" }));
		expect(codes(result)).not.toContain("timezone_mismatch");
		expect(codes(result)).not.toContain("unfamiliar_timezone");
	});

	it("notices a purchase at an hour far from the usual ones, and the small hours", () => {
		const night = new Date("2026-12-09T03:00:00Z");
		const result = scorePurchaseRisk(regular(), purchase({ now: night }));
		expect(codes(result)).toEqual(expect.arrayContaining(["unusual_hour", "night_hour"]));
		expect(result.band).toBe("allow");
	});

	it("treats a script as a script", () => {
		const result = scorePurchaseRisk(regular(), purchase({ automationHint: true, dialogOpenMs: 200 }));
		expect(codes(result)).toEqual(expect.arrayContaining(["automation_detected", "instant_purchase"]));
		expect(codes(result)).not.toContain("familiar_pattern");
		expect(result.band).toBe("confirm");
	});

	it("holds a risky purchase when sign-in details just changed and only email can confirm", () => {
		const features = regular({ emailChangeRequestedAt: daysAgo(1), recoveryCompletedAt: hoursAgo(2) });
		const result = scorePurchaseRisk(features, purchase({ amountCents: 30_000 }));
		expect(result.score).toBeGreaterThanOrEqual(60);
		expect(result.band).toBe("hold");
		// With an authenticator app, the person can still prove it's them.
		expect(scorePurchaseRisk({ ...features, hasTotp: true }, purchase({ amountCents: 30_000 })).band).toBe("confirm_fresh");
	});

	it("flags an authenticator added today on an established account", () => {
		const result = scorePurchaseRisk(regular({ hasTotp: true, totpCreatedAt: hoursAgo(5) }), purchase());
		expect(codes(result)).toContain("new_authenticator");
	});

	it("counts all four location signals together for at most 30", () => {
		// A traveller on a new laptop: chosen GB, IP in Japan, browser on New York time.
		const result = scorePurchaseRisk(
			regular({ devices: [
				{ current: false, uaFamily: "Chrome/Windows", ipCountry: "GB", timeZone: "Europe/London", firstSeenAt: daysAgo(200), lastSeenAt: daysAgo(1) },
			] }),
			purchase({ ipCountry: "JP", ipTimeZone: "Asia/Tokyo", browserTimeZone: "America/New_York" }),
		);
		expect(codes(result)).toEqual(expect.arrayContaining(["country_mismatch", "new_country", "timezone_mismatch", "unfamiliar_timezone", "location_cap"]));
		const location = result.signals.filter((signal) => ["country_mismatch", "new_country", "timezone_mismatch", "unfamiliar_timezone", "location_cap"].includes(signal.code));
		expect(location.reduce((total, signal) => total + signal.points, 0)).toBe(30);
	});

	it("learns usual countries and time zones only from browsers older than a week", () => {
		// Someone registers a second browser from Japan today: Japan still isn't usual.
		const result = scorePurchaseRisk(
			regular({ devices: [
				{ current: false, uaFamily: "Chrome/Windows", ipCountry: "GB", timeZone: "Europe/London", firstSeenAt: daysAgo(200), lastSeenAt: daysAgo(1) },
				{ current: false, uaFamily: "Firefox/Linux", ipCountry: "JP", timeZone: "Asia/Tokyo", firstSeenAt: hoursAgo(1), lastSeenAt: hoursAgo(1) },
			] }),
			purchase({ purchaseCountry: "JP", ipCountry: "JP", ipTimeZone: "Asia/Tokyo", browserTimeZone: "Asia/Tokyo" }),
		);
		expect(codes(result)).toEqual(expect.arrayContaining(["new_country", "unfamiliar_timezone"]));
	});

	it("adds 10 when the browser sends no time zone or device id", () => {
		expect(scorePurchaseRisk(regular(), purchase({ browserSignalsMissing: true })).signals).toContainEqual({ code: "missing_browser_signals", points: 10 });
	});

	it("counts a key or member added in the hour before buying, on an established account", () => {
		expect(codes(scorePurchaseRisk(regular({ accessAddedAt: hoursAgo(0.5) }), purchase()))).toContain("access_added_recently");
		expect(codes(scorePurchaseRisk(regular({ accessAddedAt: hoursAgo(2) }), purchase()))).not.toContain("access_added_recently");
		// Setting up a brand-new account always adds a key first.
		expect(codes(scorePurchaseRisk(regular({ accountCreatedAt: hoursAgo(3), accessAddedAt: hoursAgo(0.5) }), purchase()))).not.toContain("access_added_recently");
	});

	it("keeps the score between 0 and 100", () => {
		const worst = scorePurchaseRisk(
			regular({ accountCreatedAt: hoursAgo(1), paidCount: 0, paidMaxCents: null, recent24hCount: 5, recent24hCents: 500_000, emailChangeRequestedAt: hoursAgo(1), recoveryCompletedAt: hoursAgo(1) }),
			purchase({ amountCents: 500_000, automationHint: true, dialogOpenMs: 10, ipCountry: "T1", browserTimeZone: "Pacific/Auckland" }),
		);
		expect(worst.score).toBe(100);
	});
});

describe("utcOffsetMinutes", () => {
	it("reads offsets including daylight saving", () => {
		expect(utcOffsetMinutes("Europe/London", new Date("2026-07-01T12:00:00Z"))).toBe(60);
		expect(utcOffsetMinutes("Europe/London", new Date("2026-12-01T12:00:00Z"))).toBe(0);
		expect(utcOffsetMinutes("Asia/Kolkata", NOW)).toBe(330);
		expect(utcOffsetMinutes("America/New_York", NOW)).toBe(-300);
		expect(utcOffsetMinutes("Not/AZone", NOW)).toBeNull();
		expect(utcOffsetMinutes(null, NOW)).toBeNull();
	});
});
