// Hook that polls the gateway's billing ledger for the current realtime session.
import { useEffect } from "react";
import { fetchChatWebApi } from "@/lib/web-api/client";
import type { SessionStatus, RealtimeLedger } from "./realtimeTypes";
import type { RealtimeSessionRefs } from "./useRealtimeSessionRefs";
import type { RealtimeRoomSetters } from "./realtimeRoomSetters";

type UseRealtimeLedgerOptions = Pick<RealtimeRoomSetters, "setActualCostUsd" | "setBillingReadFailed" | "setLedger"> & {
	refs: RealtimeSessionRefs;
	billingApi: string;
	billingSessionId: string | null;
	status: SessionStatus;
	ledger: RealtimeLedger | null;
};

export function useRealtimeLedger({
	setActualCostUsd,
	setBillingReadFailed,
	setLedger,
	refs,
	billingApi,
	billingSessionId,
	status,
	ledger,
}: UseRealtimeLedgerOptions) {
	const {
		liveWebRTCSessionIdRef,
	} = refs;
	useEffect(() => {
		if (!billingSessionId) return;
		const controller = new AbortController();
		let timer: ReturnType<typeof setTimeout>;
		const deadline = Date.now() + (status === "connected" || status === "connecting" ? 30 * 60_000 : 120_000);
		const poll = async () => {
			let terminal = false;
			try {
				const response = await fetchChatWebApi(`/api/chat/${billingApi}/session/${encodeURIComponent(billingSessionId)}`, { signal: controller.signal });
				if (response.ok) {
					const value = await response.json();
					if (!controller.signal.aborted) { setLedger(value); setBillingReadFailed(false); }
					terminal = ["completed", "cancelled", "failed", "expired", "billing_unresolved"].includes(value.status);
				} else if (!controller.signal.aborted) setBillingReadFailed(true);
			} catch { if (!controller.signal.aborted) setBillingReadFailed(true); }
			if (!terminal && !controller.signal.aborted && Date.now() < deadline) timer = setTimeout(poll, 5000);
		};
		void poll();
		return () => { controller.abort(); clearTimeout(timer); };
	}, [billingApi, billingSessionId, status, setLedger, setBillingReadFailed]);
	// A WebRTC call has no relay socket for live usage: its cost is the gateway's running estimate.
	useEffect(() => {
		if (!ledger || !billingSessionId || billingSessionId !== liveWebRTCSessionIdRef.current) return;
		setActualCostUsd(Number(ledger.final_cost_nanos ?? ledger.estimated_cost_nanos ?? 0) / 1e9);
	}, [billingSessionId, ledger, liveWebRTCSessionIdRef, setActualCostUsd]);
}
