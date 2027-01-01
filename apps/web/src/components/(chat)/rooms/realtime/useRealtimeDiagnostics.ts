// Hook with the realtime diagnostics log and the Google response timeout.
import { useCallback } from "react";
import { useDisplayFormatters } from "@/components/providers/DisplayPreferencesProvider";
import type { RealtimeDiagnosticLevel } from "./realtimeTypes";
import { SHOW_REALTIME_DIAGNOSTIC_DETAILS, formatDiagnosticDetail } from "./realtimeSessionUtils";
import type { RealtimeSessionRefs } from "./useRealtimeSessionRefs";
import type { RealtimeRoomSetters } from "./realtimeRoomSetters";

type UseRealtimeDiagnosticsOptions = Pick<RealtimeRoomSetters, "setDiagnosticLogs" | "setLastEventType" | "setPersonaState"> & {
	refs: RealtimeSessionRefs;
	lastEventType: string;
};

export function useRealtimeDiagnostics({
	setDiagnosticLogs,
	setLastEventType,
	setPersonaState,
	refs,
	lastEventType,
}: UseRealtimeDiagnosticsOptions) {
	const format = useDisplayFormatters();
	const {
		googleResponseTimeoutRef,
		usageAggregateRef,
	} = refs;
	const addDiagnosticLog = useCallback(
		(
			message: string,
			detail?: unknown,
			level: RealtimeDiagnosticLevel = "info",
		) => {
			setDiagnosticLogs((logs) => [
				{
					id: crypto.randomUUID(),
					at: format.time(new Date(), { includeSeconds: true }),
					level,
					message,
					detail: SHOW_REALTIME_DIAGNOSTIC_DETAILS
						? formatDiagnosticDetail(detail)
						: undefined,
				},
				...logs,
			].slice(0, 16));
		},
		[setDiagnosticLogs],
	);

	const clearGoogleResponseTimeout = useCallback(() => {
		if (googleResponseTimeoutRef.current == null) return;
		window.clearTimeout(googleResponseTimeoutRef.current);
		googleResponseTimeoutRef.current = null;
	}, [googleResponseTimeoutRef]);

	const scheduleGoogleResponseTimeout = useCallback(() => {
		clearGoogleResponseTimeout();
		googleResponseTimeoutRef.current = window.setTimeout(() => {
			googleResponseTimeoutRef.current = null;
			addDiagnosticLog(
				"Google has not returned model output after audioStreamEnd.",
				{
					inputAudioMs: usageAggregateRef.current.input_audio_ms ?? 0,
					outputAudioMs: usageAggregateRef.current.output_audio_ms ?? 0,
					lastEventType,
				},
				"warning",
			);
			setLastEventType("google_response_timeout");
			setPersonaState("listening");
		}, 12_000);
	}, [addDiagnosticLog, clearGoogleResponseTimeout, lastEventType, usageAggregateRef, setLastEventType, googleResponseTimeoutRef, setPersonaState]);

	return {
		addDiagnosticLog,
		clearGoogleResponseTimeout,
		scheduleGoogleResponseTimeout,
	};
}

export type RealtimeDiagnostics = ReturnType<typeof useRealtimeDiagnostics>;
