// Records this browser in the signed-in account's device history, so the purchase risk score can
// tell a familiar browser and location from a new one: once a day, or every 10 minutes while the
// Sessions page is on for the account (Statsig gate account_sessions), so it can show where each
// session is and when it was last active.
import { useEffect } from "react";
import { useQuery } from "@tanstack/react-query";
import { useLocale } from "@/i18n/react";
import { shellDataQuery } from "@/components/header/shellData";
import { recordDeviceSeen } from "@/features/step-up/actions";
import { DEVICE_RECORD_IDLE_MS, DEVICE_RECORD_INTERVAL_MS, browserDeviceId, browserTimeZone, shouldRecordDevice } from "@/lib/client/riskSignals";

export function DeviceSeenSync({ userId }: { userId: string | null }) {
	const { data } = useQuery(shellDataQuery(useLocale()));
	const sessions = data?.capabilities.accountSessions === true;

	useEffect(() => {
		if (!userId) return;
		const intervalMs = sessions ? DEVICE_RECORD_INTERVAL_MS : DEVICE_RECORD_IDLE_MS;
		const record = () => {
			if (document.visibilityState === "hidden" || !shouldRecordDevice(userId, intervalMs)) return;
			const deviceId = browserDeviceId();
			if (!deviceId) return;
			recordDeviceSeen({ data: { deviceId, timeZone: browserTimeZone() } }).catch(() => undefined);
		};
		// Off the critical path: after the page settles, then while the tab stays open. Failures are ignored.
		const first = window.setTimeout(record, 3000);
		const repeat = sessions ? window.setInterval(record, DEVICE_RECORD_INTERVAL_MS) : null;
		return () => {
			window.clearTimeout(first);
			if (repeat !== null) window.clearInterval(repeat);
		};
	}, [userId, sessions]);

	return null;
}
