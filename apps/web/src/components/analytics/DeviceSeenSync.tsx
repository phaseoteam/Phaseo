// Records this browser in the signed-in account's device history once a day, so the purchase
// risk score can tell a familiar browser and location from a new one.
import { useEffect } from "react";
import { recordDeviceSeen } from "@/features/step-up/actions";
import { browserDeviceId, browserTimeZone, shouldRecordDevice } from "@/lib/client/riskSignals";

export function DeviceSeenSync({ userId }: { userId: string | null }) {
	useEffect(() => {
		if (!userId || !shouldRecordDevice(userId)) return;
		const deviceId = browserDeviceId();
		if (!deviceId) return;
		// Off the critical path: after the page settles, and failures are ignored.
		const timer = window.setTimeout(() => {
			recordDeviceSeen({ data: { deviceId, timeZone: browserTimeZone() } }).catch(() => undefined);
		}, 3000);
		return () => window.clearTimeout(timer);
	}, [userId]);

	return null;
}
