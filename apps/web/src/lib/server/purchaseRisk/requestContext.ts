// What a request says about where and what it comes from, for the purchase risk score and the
// device record. Cloudflare adds the IP's country (cf-ipcountry) and, on request.cf, its time
// zone; the browser sends its own time zone and a random per-browser device id.

/** Signals the browser sends with a purchase (all optional, all advisory). */
export type ClientRiskSignals = {
	deviceId?: unknown;
	timeZone?: unknown;
	webdriver?: unknown;
	dialogOpenMs?: unknown;
};

export type RequestRiskContext = {
	ipCountry: string | null;
	ipTimeZone: string | null;
	userAgent: string | null;
	uaFamily: string | null;
	browserTimeZone: string | null;
	deviceId: string | null;
	automationHint: boolean;
	dialogOpenMs: number | null;
};

const DEVICE_ID = /^[A-Za-z0-9_-]{16,64}$/;

function validTimeZone(value: unknown): string | null {
	if (typeof value !== "string" || !value || value.length > 64) return null;
	try {
		new Intl.DateTimeFormat("en-US", { timeZone: value });
		return value;
	} catch {
		return null;
	}
}

/** A coarse browser + OS label, e.g. "Chrome/Windows"; enough to tell one browser from another. */
export function userAgentFamily(userAgent: string | null | undefined): string | null {
	if (!userAgent) return null;
	const ua = userAgent;
	const browser = /Edg\//.test(ua) ? "Edge"
		: /OPR\/|Opera/.test(ua) ? "Opera"
		: /Firefox\//.test(ua) ? "Firefox"
		: /HeadlessChrome/.test(ua) ? "HeadlessChrome"
		: /Chrome\/|CriOS\//.test(ua) ? "Chrome"
		: /Safari\//.test(ua) ? "Safari"
		: "Other";
	const os = /Windows/.test(ua) ? "Windows"
		: /iPhone|iPad|iPod/.test(ua) ? "iOS"
		: /Android/.test(ua) ? "Android"
		: /Mac OS X|Macintosh/.test(ua) ? "macOS"
		: /CrOS/.test(ua) ? "ChromeOS"
		: /Linux/.test(ua) ? "Linux"
		: "Other";
	return `${browser}/${os}`;
}

const AUTOMATION_UA = /HeadlessChrome|PhantomJS|puppeteer|playwright|selenium|python-requests|curl\/|wget\//i;

function headerCountry(request: Request): string | null {
	const value = (request.headers.get("cf-ipcountry") ?? "").trim().toUpperCase();
	// XX = unknown. T1 (Tor) is kept: it never matches a real country, so it counts as a mismatch.
	return /^[A-Z][A-Z0-9]$/.test(value) && value !== "XX" ? value : null;
}

function cfTimeZone(request: Request): string | null {
	const cf = (request as Request & { cf?: { timezone?: unknown } }).cf;
	return validTimeZone(cf?.timezone);
}

export function readRequestRiskContext(request: Request | null, client: ClientRiskSignals | null | undefined): RequestRiskContext {
	const userAgent = request?.headers.get("user-agent")?.slice(0, 512) ?? null;
	const dialogOpenMs = typeof client?.dialogOpenMs === "number" && Number.isFinite(client.dialogOpenMs)
		? Math.max(0, Math.round(client.dialogOpenMs))
		: null;
	return {
		ipCountry: request ? headerCountry(request) : null,
		ipTimeZone: request ? cfTimeZone(request) : null,
		userAgent,
		uaFamily: userAgentFamily(userAgent),
		browserTimeZone: validTimeZone(client?.timeZone),
		deviceId: typeof client?.deviceId === "string" && DEVICE_ID.test(client.deviceId) ? client.deviceId : null,
		automationHint: client?.webdriver === true || (userAgent !== null && AUTOMATION_UA.test(userAgent)),
		dialogOpenMs,
	};
}

/** The device id as stored: a hash, so the table never holds the value the browser keeps. */
export async function hashDeviceId(deviceId: string): Promise<string> {
	const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(`phaseo-device:${deviceId}`));
	return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
}
