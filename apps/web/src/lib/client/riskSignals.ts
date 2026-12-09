// Browser signals for the purchase risk score (lib/server/purchaseRisk). All advisory: a script
// can fake them, so they only ever add risk, never vouch for a purchase on their own.

const DEVICE_KEY = "phaseo-device-id";
const SEEN_KEY = "phaseo-device-seen";

/** A random id this browser keeps, so the account's device history can tell browsers apart. */
export function browserDeviceId(): string | null {
	try {
		const existing = window.localStorage.getItem(DEVICE_KEY);
		if (existing && /^[A-Za-z0-9_-]{16,64}$/.test(existing)) return existing;
		const bytes = new Uint8Array(24);
		crypto.getRandomValues(bytes);
		const id = btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
		window.localStorage.setItem(DEVICE_KEY, id);
		return id;
	} catch {
		return null;
	}
}

export function browserTimeZone(): string | null {
	try {
		return Intl.DateTimeFormat().resolvedOptions().timeZone || null;
	} catch {
		return null;
	}
}

export function collectRiskSignals(dialogOpenedAt: number | null) {
	return {
		deviceId: browserDeviceId(),
		timeZone: browserTimeZone(),
		webdriver: typeof navigator !== "undefined" && navigator.webdriver === true,
		dialogOpenMs: dialogOpenedAt === null ? null : Math.round(performance.now() - dialogOpenedAt),
	};
}

/** How often a signed-in page records the browser: often enough for "last active" on the Sessions page. */
export const DEVICE_RECORD_INTERVAL_MS = 10 * 60 * 1000;

/** Until the Sessions page is on for the account, the device history only needs a daily record. */
export const DEVICE_RECORD_IDLE_MS = 24 * 60 * 60 * 1000;

/** True at most every `intervalMs` per browser and account: time to record the device again. */
export function shouldRecordDevice(userId: string, intervalMs = DEVICE_RECORD_INTERVAL_MS, now = new Date()): boolean {
	try {
		const [lastUser, lastAt] = String(window.localStorage.getItem(SEEN_KEY) ?? "").split("|");
		if (lastUser === userId && now.getTime() - Number(lastAt) < intervalMs) return false;
		window.localStorage.setItem(SEEN_KEY, `${userId}|${now.getTime()}`);
		return true;
	} catch {
		return false;
	}
}
