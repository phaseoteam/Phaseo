// Hook that reports usage, stops and drains realtime sessions, and enforces the session budget.
import { useCallback, useEffect } from "react";
import { useTranslations } from "@/i18n/react";
import { toast } from "sonner";
import type {
	SessionStatus,
	RealtimeModel,
	RealtimeSessionResponse,
	RealtimeUsageAggregate,
} from "./realtimeTypes";
import {
	BUDGET_CLOSING_INSTRUCTIONS,
	PROVIDER_DRAIN_TIMEOUT_MS,
	OUTPUT_DRAIN_PADDING_MS,
	appendTextLine,
} from "./realtimeSessionUtils";
import type { RealtimeSessionRefs } from "./useRealtimeSessionRefs";
import type { RealtimeDiagnostics } from "./useRealtimeDiagnostics";
import type { RealtimeRoomSetters } from "./realtimeRoomSetters";

type UseRealtimeSessionLifecycleOptions = Pick<RealtimeRoomSetters, "setStatus" | "setStartedAt" | "setElapsedMs" | "setSessionBilling" | "setBudgetState" | "setTranscript" | "setLastEventType" | "setPersonaState" | "setIsFinishing" | "setLiveStandby"> & {
	refs: RealtimeSessionRefs;
	status: SessionStatus;
	startedAt: number | null;
	sessionBilling: RealtimeSessionResponse["billing"] | null;
	lastEventType: string;
	selectedModel: RealtimeModel | null;
	displayedCostUsd: number;
	budgetRatio: number;
	addDiagnosticLog: RealtimeDiagnostics["addDiagnosticLog"];
	clearGoogleResponseTimeout: RealtimeDiagnostics["clearGoogleResponseTimeout"];
};

export function useRealtimeSessionLifecycle({
	setStatus,
	setStartedAt,
	setElapsedMs,
	setSessionBilling,
	setBudgetState,
	setTranscript,
	setLastEventType,
	setPersonaState,
	setIsFinishing,
	setLiveStandby,
	refs,
	status,
	startedAt,
	sessionBilling,
	lastEventType,
	selectedModel,
	displayedCostUsd,
	budgetRatio,
	addDiagnosticLog,
	clearGoogleResponseTimeout,
}: UseRealtimeSessionLifecycleOptions) {
	const t = useTranslations("Product.chatRooms");
	const {
		peerConnectionRef,
		dataChannelRef,
		localStreamRef,
		webSocketRef,
		inputAudioContextRef,
		outputAudioContextRef,
		pcmCaptureRef,
		liveAudioSenderRef,
		startupAttemptRef,
		outputScheduleRef,
		xaiInputSpeechStartedAtRef,
		gracefulStopRequestedRef,
		assistantResponseInFlightRef,
		pendingStopStatusRef,
		budgetStopTimerRef,
		providerDrainTimerRef,
		outputDrainTimerRef,
		googleResponseCompleteRef,
		googleUsageMetadataSeenRef,
		googleUserTranscriptIdRef,
		googleAssistantTranscriptIdRef,
		currentSessionIdRef,
		finalizedSessionIdRef,
		lastExtendedReservedNanosRef,
		usageAggregateRef,
		relaySessionRef,
		liveSessionRef,
		liveWebRTCRef,
	} = refs;
	const currentUsagePayload = useCallback(
		(): RealtimeUsageAggregate => ({
			...usageAggregateRef.current,
			...(assistantResponseInFlightRef.current
				? { assistant_response_in_flight: true }
				: {}),
		}),
		[assistantResponseInFlightRef, usageAggregateRef],
	);

	const finalizeCurrentSession = useCallback(
		async (status: "completed" | "cancelled" | "expired" = "completed") => {
			if (relaySessionRef.current) return;
			const sessionId = currentSessionIdRef.current;
			if (!sessionId || finalizedSessionIdRef.current === sessionId) return;
			finalizedSessionIdRef.current = sessionId;
			await fetch(`/api/chat/realtime/session/${encodeURIComponent(sessionId)}/finalize`, {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({
					status,
					usage: currentUsagePayload(),
					disconnect_reason:
						status === "expired" ? "reserved_credit_exhausted" : "client_closed",
				}),
			}).catch(() => undefined);
		},
		[currentUsagePayload, currentSessionIdRef, relaySessionRef, finalizedSessionIdRef],
	);

	const markSessionConnected = useCallback(async (session: RealtimeSessionResponse) => {
		const sessionId = session.session_id ?? session.id;
		if (!sessionId) return;
		await fetch(`/api/chat/realtime/session/${encodeURIComponent(sessionId)}/connected`, {
			method: "POST",
		}).catch(() => undefined);
	}, []);

	const ensureMicrophoneAccess = useCallback(async () => {
		if (localStreamRef.current?.active) return localStreamRef.current;
		const attempt = startupAttemptRef.current;
		if (!navigator.mediaDevices?.getUserMedia) {
			throw new Error(
				t("realtimeMicrophoneUnavailable"),
			);
		}
		try {
			const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
			if (attempt !== startupAttemptRef.current) {
				stream.getTracks().forEach((track) => track.stop());
				throw new Error("Microphone check cancelled.");
			}
			localStreamRef.current = stream;
			return stream;
		} catch (error) {
			throw error;
		}
	}, [t, localStreamRef, startupAttemptRef]);

	const persistCurrentUsage = useCallback(async (estimatedCostUsd?: number) => {
		if (relaySessionRef.current) return;
		const sessionId = currentSessionIdRef.current;
		if (!sessionId || finalizedSessionIdRef.current === sessionId) return;
		await fetch(`/api/chat/realtime/session/${encodeURIComponent(sessionId)}/usage`, {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({
				usage: currentUsagePayload(),
				estimated_cost_nanos: Math.round(
					(estimatedCostUsd ?? displayedCostUsd) * 1_000_000_000,
				),
			}),
		}).catch(() => undefined);
	}, [currentUsagePayload, displayedCostUsd, currentSessionIdRef, finalizedSessionIdRef, relaySessionRef]);

	const clearStopTimers = useCallback(() => {
		if (budgetStopTimerRef.current != null) {
			window.clearTimeout(budgetStopTimerRef.current);
			budgetStopTimerRef.current = null;
		}
		if (providerDrainTimerRef.current != null) {
			window.clearTimeout(providerDrainTimerRef.current);
			providerDrainTimerRef.current = null;
		}
		if (outputDrainTimerRef.current != null) {
			window.clearTimeout(outputDrainTimerRef.current);
			outputDrainTimerRef.current = null;
		}
	}, [providerDrainTimerRef, outputDrainTimerRef, budgetStopTimerRef]);

	const stopInputCapture = useCallback(() => {
		startupAttemptRef.current += 1;
		liveAudioSenderRef.current = null;
		pcmCaptureRef.current?.stop();
		pcmCaptureRef.current = null;
		void inputAudioContextRef.current?.close().catch(() => undefined);
		inputAudioContextRef.current = null;
		localStreamRef.current?.getTracks().forEach((track) => track.stop());
		localStreamRef.current = null;
		xaiInputSpeechStartedAtRef.current = null;
	}, [inputAudioContextRef, pcmCaptureRef, startupAttemptRef, localStreamRef, xaiInputSpeechStartedAtRef, liveAudioSenderRef]);

	const stopSession = useCallback(
		(
			updateStatus = true,
			terminalStatus?: "completed" | "cancelled" | "expired",
		) => {
			if (updateStatus) {
				if (!relaySessionRef.current) {
					void finalizeCurrentSession(
						terminalStatus ??
							(gracefulStopRequestedRef.current ? "expired" : "cancelled"),
					);
				}
			}
			clearGoogleResponseTimeout();
			clearStopTimers();
			dataChannelRef.current?.close();
			dataChannelRef.current = null;
			peerConnectionRef.current?.close();
			peerConnectionRef.current = null;
			webSocketRef.current?.close();
			webSocketRef.current = null;
			stopInputCapture();
			void outputAudioContextRef.current?.close().catch(() => undefined);
			outputAudioContextRef.current = null;
			outputScheduleRef.current = 0;
			gracefulStopRequestedRef.current = false;
			assistantResponseInFlightRef.current = false;
			pendingStopStatusRef.current = null;
			googleResponseCompleteRef.current = false;
			googleUsageMetadataSeenRef.current = false;
			googleUserTranscriptIdRef.current = null;
			googleAssistantTranscriptIdRef.current = null;
			relaySessionRef.current = false;
			liveWebRTCRef.current = false;
			setLiveStandby(false);
			setIsFinishing(false);
			currentSessionIdRef.current = null;
			if (updateStatus) {
				setStartedAt(null);
				setStatus((current) => (current === "error" ? current : "ended"));
				setPersonaState("asleep");
			}
		},
		[
			clearGoogleResponseTimeout,
			clearStopTimers,
			finalizeCurrentSession,
			stopInputCapture,
			liveWebRTCRef,
			setIsFinishing,
			outputScheduleRef,
			setStartedAt,
			assistantResponseInFlightRef,
			googleResponseCompleteRef,
			setLiveStandby,
			setPersonaState,
			googleUserTranscriptIdRef,
			googleAssistantTranscriptIdRef,
			dataChannelRef,
			currentSessionIdRef,
			gracefulStopRequestedRef,
			outputAudioContextRef,
			webSocketRef,
			peerConnectionRef,
			relaySessionRef,
			pendingStopStatusRef,
			setStatus,
			googleUsageMetadataSeenRef,
		],
	);

	const completePendingStop = useCallback(() => {
		const terminalStatus = pendingStopStatusRef.current;
		if (!terminalStatus || assistantResponseInFlightRef.current) return;
		if (providerDrainTimerRef.current != null) {
			window.clearTimeout(providerDrainTimerRef.current);
			providerDrainTimerRef.current = null;
		}
		if (outputDrainTimerRef.current != null) return;

		const audioContext = outputAudioContextRef.current;
		const drainMs = audioContext
			? Math.max(
					0,
					Math.round(
						(outputScheduleRef.current - audioContext.currentTime) * 1000,
					),
				) + OUTPUT_DRAIN_PADDING_MS
			: 0;
		outputDrainTimerRef.current = window.setTimeout(() => {
			outputDrainTimerRef.current = null;
			stopSession(true, terminalStatus);
		}, Math.min(5_000, drainMs));
	}, [stopSession, outputDrainTimerRef, providerDrainTimerRef, outputAudioContextRef, outputScheduleRef, assistantResponseInFlightRef, pendingStopStatusRef]);

	const requestStopSession = useCallback(
		(terminalStatus: "cancelled" | "expired" = "cancelled") => {
			if (status !== "connected" && status !== "connecting") {
				stopSession(true, terminalStatus);
				return;
			}

			if (liveWebRTCRef.current && dataChannelRef.current?.readyState === "open") {
				// The data channel may end the call; session.closed then stops the room.
				pendingStopStatusRef.current = terminalStatus;
				setIsFinishing(true);
				dataChannelRef.current.send(JSON.stringify({ type: "session.close" }));
				if (providerDrainTimerRef.current == null) providerDrainTimerRef.current = window.setTimeout(() => stopSession(true, terminalStatus), 10_000);
				return;
			}
			stopInputCapture();
			if (liveSessionRef.current && webSocketRef.current?.readyState === WebSocket.OPEN) {
				pendingStopStatusRef.current = terminalStatus;
				setIsFinishing(true);
				webSocketRef.current.send(JSON.stringify({ type: "client.close" }));
				if (providerDrainTimerRef.current == null) providerDrainTimerRef.current = window.setTimeout(() => stopSession(true, terminalStatus), 25_000);
				return;
			}
			if (!assistantResponseInFlightRef.current) {
				stopSession(true, terminalStatus);
				return;
			}

			pendingStopStatusRef.current = terminalStatus;
			setIsFinishing(true);
			setLastEventType("finishing_response");
			addDiagnosticLog(
				"Stop requested while assistant response is active; waiting for final usage event.",
				{ terminalStatus, timeoutMs: PROVIDER_DRAIN_TIMEOUT_MS },
				"info",
			);
			setTranscript((lines) =>
				appendTextLine(lines, {
					id: "system-finishing-response",
					role: "system",
					text: t("realtimeFinishingResponse"),
					final: true,
				}),
			);

			if (providerDrainTimerRef.current != null) {
				window.clearTimeout(providerDrainTimerRef.current);
			}
			providerDrainTimerRef.current = window.setTimeout(() => {
				providerDrainTimerRef.current = null;
				addDiagnosticLog(
					"Provider did not emit final usage before the stop timeout.",
					{
						terminalStatus,
						lastEventType,
						assistantResponseInFlight: assistantResponseInFlightRef.current,
					},
					"warning",
				);
				stopSession(true, terminalStatus);
			}, PROVIDER_DRAIN_TIMEOUT_MS);
		},
		[addDiagnosticLog, lastEventType, status, stopInputCapture, stopSession, t, liveWebRTCRef, setIsFinishing, dataChannelRef, providerDrainTimerRef, assistantResponseInFlightRef, setTranscript, webSocketRef, setLastEventType, liveSessionRef, pendingStopStatusRef],
	);

	const requestGracefulBudgetStop = useCallback(() => {
		if (gracefulStopRequestedRef.current) return;
		gracefulStopRequestedRef.current = true;
		setBudgetState("graceful_stop");
		setTranscript((lines) =>
			appendTextLine(lines, {
				id: "system-budget-stop",
				role: "system",
				text: t("realtimeBudgetExhaustedWarning"),
				final: true,
			}),
		);
		toast.warning(t("realtimeBudgetExhaustedWarning"));

		const dataChannel = dataChannelRef.current;
		if (dataChannel?.readyState === "open") {
			dataChannel.send(
				JSON.stringify({
					type: "response.create",
					response: {
						modalities: ["audio", "text"],
						instructions: BUDGET_CLOSING_INSTRUCTIONS,
					},
				}),
			);
		}

		const webSocket = webSocketRef.current;
		if (webSocket?.readyState === WebSocket.OPEN) {
			if (selectedModel?.provider === "google") {
				webSocket.send(
					JSON.stringify({
						clientContent: {
							turns: [
								{
									role: "user",
									parts: [{ text: BUDGET_CLOSING_INSTRUCTIONS }],
								},
							],
							turnComplete: true,
						},
					}),
				);
			} else {
				webSocket.send(
					JSON.stringify({
						type: "response.create",
						response: {
							modalities: ["audio", "text"],
							instructions: BUDGET_CLOSING_INSTRUCTIONS,
						},
					}),
				);
			}
		}

		budgetStopTimerRef.current = window.setTimeout(() => {
			requestStopSession("expired");
		}, 8000);
	}, [requestStopSession, selectedModel?.provider, t, setBudgetState, dataChannelRef, gracefulStopRequestedRef, webSocketRef, setTranscript, budgetStopTimerRef]);

	useEffect(() => {
		if (!startedAt) return;
		const interval = window.setInterval(() => {
			setElapsedMs(Date.now() - startedAt);
		}, 250);
		return () => window.clearInterval(interval);
	}, [startedAt, setElapsedMs]);

	useEffect(() => () => stopSession(false), [stopSession]);

	useEffect(() => {
		if (status !== "connected" || !sessionBilling) return;
		if (relaySessionRef.current) return;
		if (budgetRatio >= sessionBilling.gracefulStopThreshold) {
			requestGracefulBudgetStop();
			return;
		}
		if (budgetRatio >= sessionBilling.extendThreshold) {
			setBudgetState("extension_needed");
			return;
		}
		setBudgetState("normal");
	}, [budgetRatio, requestGracefulBudgetStop, sessionBilling, status, setBudgetState, relaySessionRef]);

	useEffect(() => {
		if (status !== "connected" || !sessionBilling) return;
		if (relaySessionRef.current) return;
		const reservedNanos = sessionBilling.reservationNanos;
		if (budgetRatio < sessionBilling.extendThreshold) return;
		if (reservedNanos <= lastExtendedReservedNanosRef.current) return;
		lastExtendedReservedNanosRef.current = reservedNanos;
		const sessionId = currentSessionIdRef.current;
		if (!sessionId) return;
		void fetch(`/api/chat/realtime/session/${encodeURIComponent(sessionId)}/extend`, {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({
				target_reserved_nanos: reservedNanos + 5_000_000_000,
				estimated_cost_nanos: Math.round(displayedCostUsd * 1_000_000_000),
			}),
		})
			.then((response) => response.json().catch(() => null))
			.then((payload) => {
				if (payload?.billing) {
					setSessionBilling(payload.billing);
					setBudgetState("normal");
				}
			})
			.catch(() => undefined);
	}, [budgetRatio, displayedCostUsd, sessionBilling, status, setSessionBilling, currentSessionIdRef, setBudgetState, relaySessionRef, lastExtendedReservedNanosRef]);

	useEffect(() => {
		if (status !== "connected") return;
		if (relaySessionRef.current) return;
		const interval = window.setInterval(() => {
			void persistCurrentUsage();
		}, 5000);
		return () => window.clearInterval(interval);
	}, [persistCurrentUsage, status, relaySessionRef]);

	useEffect(() => {
		if (status !== "connected") return;
		if (relaySessionRef.current) return;
		const finalizeOnPageHide = () => {
			const sessionId = currentSessionIdRef.current;
			if (!sessionId || finalizedSessionIdRef.current === sessionId) return;
			finalizedSessionIdRef.current = sessionId;
			const body = JSON.stringify({
				status: "cancelled",
				usage: currentUsagePayload(),
				estimated_cost_nanos: Math.round(displayedCostUsd * 1_000_000_000),
				disconnect_reason: "page_hidden",
			});
			navigator.sendBeacon?.(
				`/api/chat/realtime/session/${encodeURIComponent(sessionId)}/finalize`,
				new Blob([body], { type: "application/json" }),
			);
		};
		window.addEventListener("pagehide", finalizeOnPageHide);
		return () => window.removeEventListener("pagehide", finalizeOnPageHide);
	}, [currentUsagePayload, displayedCostUsd, status, currentSessionIdRef, finalizedSessionIdRef, relaySessionRef]);

	return {
		currentUsagePayload,
		finalizeCurrentSession,
		markSessionConnected,
		ensureMicrophoneAccess,
		persistCurrentUsage,
		clearStopTimers,
		stopInputCapture,
		stopSession,
		completePendingStop,
		requestStopSession,
		requestGracefulBudgetStop,
	};
}

export type RealtimeSessionLifecycle = ReturnType<typeof useRealtimeSessionLifecycle>;
