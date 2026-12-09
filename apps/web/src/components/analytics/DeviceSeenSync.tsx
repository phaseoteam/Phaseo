// Records this browser in the signed-in account's device history and against its session, at most
// every 10 minutes, so the purchase risk score can tell a familiar browser and location from a new
// one and the Sessions page can show where each session is.
import { useEffect } from "react";
import { recordDeviceSeen } from "@/features/step-up/actions";
import { DEVICE_RECORD_INTERVAL_MS, browserDeviceId, browserTimeZone, shouldRecordDevice } from "@/lib/client/riskSignals";

export function DeviceSeenSync({ userId }: { userId: string | null }) {
	useEffect(() => {
		if (!userId) return;
		const record = () => {
			if (document.visibilityState === "hidden" || !shouldRecordDevice(userId)) return;
			const deviceId = browserDeviceId();
			if (!deviceId) return;
			recordDeviceSeen({ data: { deviceId, timeZone: browserTimeZone() } }).catch(() => undefined);
		};
		// Off the critical path: after the page settles, then while the tab stays open. Failures are ignored.
		const first = window.setTimeout(record, 3000);
		const repeat = window.setInterval(record, DEVICE_RECORD_INTERVAL_MS);
		return () => {
			window.clearTimeout(first);
			window.clearInterval(repeat);
		};
	}, [userId]);

	return null;
}
