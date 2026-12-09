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

/** True once a day per browser and account: time to record the device again. */
export function shouldRecordDevice(userId: string, now = new Date()): boolean {
	const today = `${userId}:${now.toISOString().slice(0, 10)}`;
	try {
		if (window.localStorage.getItem(SEEN_KEY) === today) return false;
		window.localStorage.setItem(SEEN_KEY, today);
		return true;
	} catch {
		return false;
	}
}
