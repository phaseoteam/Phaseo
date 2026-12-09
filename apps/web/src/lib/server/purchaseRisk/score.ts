// Purchase risk score: how likely it is that this credit purchase is NOT being made by the
// account's usual owner (a stolen session, a taken-over account, or a script). Each signal adds
// points; the total picks what happens next:
//   allow          (< 30)  the purchase goes ahead
//   confirm        (30-59) "Confirm it's you" first; a confirmation in the last 10 minutes counts
//   confirm_fresh  (>= 60) "Confirm it's you" for this purchase specifically
//   hold           (>= 60, and the only way to confirm is an email code while the email or password
//                   changed recently) the purchase is refused and support reviews it, because an
//                   email code proves nothing if someone else has taken over the inbox
// Every assessment is logged with its signals (private.purchase_risk_assessments) so the weights
// can be tuned against what really happened.
//
// History is thin (most workspaces have bought credits a few times at most), so every signal
// that compares against "usual" needs enough history to mean anything and stays silent otherwise.

export type RiskBand = "allow" | "confirm" | "confirm_fresh" | "hold";

export type RiskSignalCode =
	| "amount_far_above_history"
	| "amount_far_above_usual"
	| "large_first_purchase"
	| "new_account_purchase"
	| "many_purchases_today"
	| "high_spend_today"
	| "new_card_large_purchase"
	| "email_change_recent"
	| "password_reset_recent"
	| "new_authenticator"
	| "country_mismatch"
	| "new_country"
	| "timezone_mismatch"
	| "unfamiliar_timezone"
	| "new_device"
	| "fresh_session_purchase"
	| "dormant_account"
	| "unusual_hour"
	| "night_hour"
	| "automation_detected"
	| "access_added_recently"
	| "missing_browser_signals"
	| "location_cap"
	| "instant_purchase"
	| "familiar_pattern"
	/** Not scored: the person's settings or the workspace's policy ask before every purchase. */
	| "confirm_every_purchase";

export type RiskSignal = { code: RiskSignalCode; points: number };

/** One browser the person has used, as recorded by private.account_devices. */
export type KnownDevice = {
	current: boolean;
	uaFamily: string | null;
	ipCountry: string | null;
	timeZone: string | null;
	firstSeenAt: string;
	lastSeenAt: string;
};

/** What the database knows about the person and workspace (public.purchase_risk_features). */
export type PurchaseRiskFeatures = {
	accountCreatedAt: string | null;
	emailChangeRequestedAt: string | null;
	/** The latest session signed in through a password reset link. */
	recoveryCompletedAt: string | null;
	/** An authenticator app can confirm: one is set up and none was added in the last day. */
	hasTotp: boolean;
	totpCreatedAt: string | null;
	sessionCreatedAt: string | null;
	/** The latest API key, management key or member added to the workspace in the last hour. */
	accessAddedAt?: string | null;
	/** Latest sign-in, session refresh or day of API use before this session started (or before a day ago, in a longer session). */
	lastActivityBeforeSession: string | null;
	paidCount: number;
	paidMaxCents: number | null;
	paidMedianCents: number | null;
	/** Times of the most recent paid purchases (newest first, at most 20). */
	paidAt: string[];
	/** Purchases in the last 24 hours: paid ones plus ones let through that may not have settled yet. */
	recent24hCount: number;
	recent24hCents: number;
	displayTimeZone: string | null;
	devices: KnownDevice[];
};

/** What this request says about the purchase. */
export type PurchaseRiskContext = {
	amountCents: number;
	now: Date;
	/** The country picked in the purchase dialog. */
	purchaseCountry: string | null;
	/** Cloudflare's country and time zone for the request IP. */
	ipCountry: string | null;
	ipTimeZone: string | null;
	browserTimeZone: string | null;
	uaFamily: string | null;
	automationHint: boolean;
	/** How long the purchase dialog was open before Pay, as the browser reports it. */
	dialogOpenMs: number | null;
	/** When the saved card being charged was added (null for Checkout, which takes a new card). */
	cardCreatedAt: Date | null;
	/** The browser sent no time zone or no device id (both are always sent by the purchase dialog). */
	browserSignalsMissing?: boolean;
};

export type PurchaseRiskResult = { score: number; band: RiskBand; signals: RiskSignal[] };

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const DOLLARS = 100;

export const CONFIRM_SCORE = 30;
export const CONFIRM_FRESH_SCORE = 60;

function ageMs(iso: string | null | undefined, now: Date): number | null {
	if (!iso) return null;
	const time = Date.parse(iso);
	return Number.isFinite(time) ? now.getTime() - time : null;
}

/** Minutes east of UTC for a time zone at a moment, or null when the zone is unknown. */
export function utcOffsetMinutes(timeZone: string | null | undefined, at: Date): number | null {
	if (!timeZone) return null;
	try {
		const parts = new Intl.DateTimeFormat("en-US", {
			timeZone,
			hourCycle: "h23",
			year: "numeric",
			month: "numeric",
			day: "numeric",
			hour: "numeric",
			minute: "numeric",
		}).formatToParts(at);
		const get = (type: string) => Number(parts.find((part) => part.type === type)?.value);
		const asUtc = Date.UTC(get("year"), get("month") - 1, get("day"), get("hour"), get("minute"));
		return Math.round((asUtc - Math.floor(at.getTime() / 60_000) * 60_000) / 60_000);
	} catch {
		return null;
	}
}

function localHour(timeZone: string, at: Date): number | null {
	const offset = utcOffsetMinutes(timeZone, at);
	if (offset === null) return null;
	return new Date(at.getTime() + offset * 60_000).getUTCHours();
}

function hourDistance(a: number, b: number): number {
	const diff = Math.abs(a - b) % 24;
	return Math.min(diff, 24 - diff);
}

function offsetsFarApart(a: number | null, b: number | null): boolean {
	return a !== null && b !== null && Math.abs(a - b) >= 180;
}

export function scorePurchaseRisk(features: PurchaseRiskFeatures, context: PurchaseRiskContext): PurchaseRiskResult {
	const { now, amountCents } = context;
	const signals: RiskSignal[] = [];
	const add = (code: RiskSignalCode, points: number) => signals.push({ code, points });
	const accountAge = ageMs(features.accountCreatedAt, now);
	const established = accountAge !== null && accountAge > 7 * DAY;

	// Amount against this workspace's own history. Small amounts never count, however many times
	// the last one: $25 after a $5 trial is normal.
	if (features.paidCount > 0 && features.paidMaxCents && features.paidMaxCents > 0) {
		const ratio = amountCents / features.paidMaxCents;
		if (ratio >= 10 && amountCents >= 250 * DOLLARS) add("amount_far_above_history", 40);
		else if (ratio >= 5 && amountCents >= 100 * DOLLARS) add("amount_far_above_history", 30);
		// One big purchase long ago hides how much is usually bought: the median shows that.
		else if (features.paidCount >= 3 && features.paidMedianCents && amountCents >= 10 * features.paidMedianCents && amountCents >= 250 * DOLLARS) {
			add("amount_far_above_usual", 20);
		}
	} else if (amountCents > 1000 * DOLLARS) {
		add("large_first_purchase", 35);
	} else if (amountCents > 250 * DOLLARS) {
		add("large_first_purchase", 20);
	}
	// A new account can't have been taken over, and whoever made it owns its inbox, so this weighs less.
	if (accountAge !== null && accountAge < DAY && amountCents > 100 * DOLLARS) add("new_account_purchase", 15);

	// Speed: a fourth purchase in a day, or a day's total well beyond anything bought before.
	if (features.recent24hCount >= 3) add("many_purchases_today", 30);
	const dayTotal = features.recent24hCents + amountCents;
	if (dayTotal > Math.max(300 * DOLLARS, 3 * (features.paidMaxCents ?? 0))) add("high_spend_today", 25);

	if (context.cardCreatedAt && now.getTime() - context.cardCreatedAt.getTime() < DAY && amountCents > 200 * DOLLARS) {
		add("new_card_large_purchase", 20);
	}

	// Recent changes to how the account signs in: the usual first steps of a takeover.
	const emailChange = ageMs(features.emailChangeRequestedAt, now);
	if (emailChange !== null && emailChange < 7 * DAY) add("email_change_recent", 25);
	const recovery = ageMs(features.recoveryCompletedAt, now);
	if (recovery !== null && recovery < DAY) add("password_reset_recent", 20);
	// A new key or member just before buying: what someone who took over an account does first.
	const accessAge = ageMs(features.accessAddedAt, now);
	if (established && accessAge !== null && accessAge < HOUR) add("access_added_recently", 15);
	const totpAge = ageMs(features.totpCreatedAt, now);
	if (established && totpAge !== null && totpAge < DAY) add("new_authenticator", 15);

	// Where the request comes from, against what the person says and has done before. Only
	// browsers first seen over a week ago say what is usual: a new one could be the buyer's own.
	if (context.ipCountry && context.purchaseCountry && context.ipCountry !== context.purchaseCountry) add("country_mismatch", 15);
	const otherDevices = features.devices.filter((device) => !device.current);
	const settledDevices = otherDevices.filter((device) => (ageMs(device.firstSeenAt, now) ?? 0) > 7 * DAY);
	const knownCountries = new Set(settledDevices.map((device) => device.ipCountry).filter(Boolean));
	if (context.ipCountry && knownCountries.size > 0 && !knownCountries.has(context.ipCountry)) add("new_country", 15);

	// The browser's clock against the IP's location (remote control and some proxies), and
	// against the time zones the person usually uses.
	const browserOffset = utcOffsetMinutes(context.browserTimeZone, now);
	if (offsetsFarApart(browserOffset, utcOffsetMinutes(context.ipTimeZone, now))) add("timezone_mismatch", 10);
	const usualOffsets = [features.displayTimeZone, ...settledDevices.map((device) => device.timeZone)]
		.map((zone) => utcOffsetMinutes(zone, now))
		.filter((offset): offset is number => offset !== null);
	if (browserOffset !== null && usualOffsets.length > 0 && usualOffsets.every((offset) => offsetsFarApart(offset, browserOffset))) {
		add("unfamiliar_timezone", 15);
	}
	// A traveller on a new laptop trips all four; together they count for at most 30.
	const locationPoints = signals
		.filter((signal) => ["country_mismatch", "new_country", "timezone_mismatch", "unfamiliar_timezone"].includes(signal.code))
		.reduce((total, signal) => total + signal.points, 0);
	if (locationPoints > 30) add("location_cap", 30 - locationPoints);

	// A browser seen for the first time today, on an account with an older one on record.
	const current = features.devices.find((device) => device.current);
	const currentAge = ageMs(current?.firstSeenAt, now);
	const hasEstablishedDevice = settledDevices.length > 0;
	if (hasEstablishedDevice && (currentAge === null || currentAge < DAY)) add("new_device", 15);

	// Signed in moments ago and buying straight away.
	const sessionAge = ageMs(features.sessionCreatedAt, now);
	if (established && sessionAge !== null && sessionAge < 10 * 60_000 && amountCents > 100 * DOLLARS) add("fresh_session_purchase", 10);

	// Quiet for weeks, then a purchase.
	const quiet = ageMs(features.lastActivityBeforeSession, now);
	if (established && quiet !== null) {
		if (quiet > 90 * DAY) add("dormant_account", 30);
		else if (quiet > 30 * DAY) add("dormant_account", 20);
	}

	// The hour of day, in the person's own time zone, against when they usually buy.
	const zone = context.browserTimeZone ?? features.displayTimeZone;
	const hourNow = zone ? localHour(zone, now) : null;
	if (zone && hourNow !== null) {
		const pastHours = features.paidAt
			.map((iso) => localHour(zone, new Date(iso)))
			.filter((hour): hour is number => hour !== null);
		if (pastHours.length >= 3 && pastHours.every((hour) => hourDistance(hour, hourNow) >= 5)) add("unusual_hour", 10);
		if (hourNow >= 1 && hourNow < 5 && !pastHours.some((hour) => hourDistance(hour, hourNow) <= 1)) add("night_hour", 5);
	}

	// A script rather than a person.
	if (context.automationHint) add("automation_detected", 40);
	// The dialog always sends both; leaving them out also hides the time zone and device signals.
	if (context.browserSignalsMissing) add("missing_browser_signals", 10);
	if (context.dialogOpenMs !== null && context.dialogOpenMs >= 0 && context.dialogOpenMs < 1500) add("instant_purchase", 10);

	// The usual: an amount bought before, from somewhere and something seen before.
	// Not when buying fast: a hijacked session on the owner's own device buys amounts seen before.
	const unfamiliar = signals.some((signal) => ["new_device", "new_country", "unfamiliar_timezone", "automation_detected", "many_purchases_today", "high_spend_today"].includes(signal.code));
	if (features.paidCount >= 2 && features.paidMaxCents && amountCents <= features.paidMaxCents && !unfamiliar) add("familiar_pattern", -15);

	const score = Math.max(0, Math.min(100, signals.reduce((total, signal) => total + signal.points, 0)));
	let band: RiskBand = score >= CONFIRM_FRESH_SCORE ? "confirm_fresh" : score >= CONFIRM_SCORE ? "confirm" : "allow";
	const takeoverRisk = signals.some((signal) => signal.code === "email_change_recent" || signal.code === "password_reset_recent");
	if (band === "confirm_fresh" && takeoverRisk && !features.hasTotp) band = "hold";
	return { score, band, signals };
}
