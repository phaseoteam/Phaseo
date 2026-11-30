// Hook with the realtime Start action: resets the room, opens the microphone and connects the chosen transport.
import { useCallback } from "react";
import { useTranslations } from "@/i18n/react";
import { useDisplayFormatters } from "@/components/providers/DisplayPreferencesProvider";
import { toast } from "sonner";
import { fetchChatWebApi } from "@/lib/web-api/client";
import { ensureAudioRunning } from "../realtimeAudio";
import type { SessionStatus, RealtimeModel, RealtimeSessionResponse } from "./realtimeTypes";
import { isGptLiveModel } from "./realtimeCatalog";
import {
	LIVE_WEBRTC_CONNECT_TIMEOUT_MS,
	getRealtimeStartupErrorMessage,
} from "./realtimeSessionUtils";
import type { RealtimeSessionRefs } from "./useRealtimeSessionRefs";
import type { RealtimeDiagnostics } from "./useRealtimeDiagnostics";
import type { RealtimeSessionLifecycle } from "./useRealtimeSessionLifecycle";
import type { RealtimeTransports } from "./useRealtimeTransports";
import type { RealtimeRoomSetters } from "./realtimeRoomSetters";

type UseRealtimeStartSessionOptions = Pick<RealtimeRoomSetters, "setLiveUsage" | "setBillingApi" | "setStatus" | "setError" | "setStartedAt" | "setElapsedMs" | "setActualCostUsd" | "setXaiInputAudioMs" | "setXaiOutputAudioMs" | "setXaiTextMessages" | "setGoogleInputAudioMs" | "setGoogleOutputAudioMs" | "setSessionBilling" | "setBudgetState" | "setBillingSessionId" | "setBillingReadFailed" | "setLedger" | "setTranscript" | "setDiagnosticLogs" | "setPersonaState" | "setIsFinishing"> & {
	refs: RealtimeSessionRefs;
	status: SessionStatus;
	selectedModel: RealtimeModel | null;
	addDiagnosticLog: RealtimeDiagnostics["addDiagnosticLog"];
	ensureMicrophoneAccess: RealtimeSessionLifecycle["ensureMicrophoneAccess"];
	stopSession: RealtimeSessionLifecycle["stopSession"];
	createSession: RealtimeTransports["createSession"];
	startOpenAI: RealtimeTransports["startOpenAI"];
	startLiveWebRTC: RealtimeTransports["startLiveWebRTC"];
	startPcmInputStream: RealtimeTransports["startPcmInputStream"];
	startXAI: RealtimeTransports["startXAI"];
	startGoogle: RealtimeTransports["startGoogle"];
	startRelay: RealtimeTransports["startRelay"];
};

export function useRealtimeStartSession({
	setLiveUsage,
	setBillingApi,
	setStatus,
	setError,
	setStartedAt,
	setElapsedMs,
	setActualCostUsd,
	setXaiInputAudioMs,
	setXaiOutputAudioMs,
	setXaiTextMessages,
	setGoogleInputAudioMs,
	setGoogleOutputAudioMs,
	setSessionBilling,
	setBudgetState,
	setBillingSessionId,
	setBillingReadFailed,
	setLedger,
	setTranscript,
	setDiagnosticLogs,
	setPersonaState,
	setIsFinishing,
	refs,
	status,
	selectedModel,
	addDiagnosticLog,
	ensureMicrophoneAccess,
	stopSession,
	createSession,
	startOpenAI,
	startLiveWebRTC,
	startPcmInputStream,
	startXAI,
	startGoogle,
	startRelay,
}: UseRealtimeStartSessionOptions) {
	const t = useTranslations("Product.chatRooms");
	const format = useDisplayFormatters();
	const {
		liveWebRTCSessionIdRef,
		inputAudioContextRef,
		outputAudioContextRef,
		liveAudioSenderRef,
		startupAttemptRef,
		outputAudioSeenRef,
		googleLastUsageCostRef,
		googleLastUsageTotalTokensRef,
		gracefulStopRequestedRef,
		assistantResponseInFlightRef,
		pendingStopStatusRef,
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
		liveWebRTCUnavailableRef,
	} = refs;
	const startSession = useCallback(async () => {
		if (status === "connecting" || status === "connected") return;
		if (!selectedModel) {
			setError(t("chooseRealtimeModel"));
			return;
		}
		setStatus("connecting");
		setPersonaState("thinking");
		setError(null);
		setElapsedMs(0);
		setActualCostUsd(0);
		setXaiInputAudioMs(0);
		setXaiOutputAudioMs(0);
		setXaiTextMessages(0);
		setGoogleInputAudioMs(0);
		setGoogleOutputAudioMs(0);
		setIsFinishing(false);
		googleLastUsageCostRef.current = 0;
		googleLastUsageTotalTokensRef.current = 0;
		assistantResponseInFlightRef.current = false;
		pendingStopStatusRef.current = null;
		googleResponseCompleteRef.current = false;
		googleUsageMetadataSeenRef.current = false;
		googleUserTranscriptIdRef.current = null;
		googleAssistantTranscriptIdRef.current = null;
		relaySessionRef.current = false;
		setSessionBilling(null);
		setBillingSessionId(null);
		setBillingReadFailed(false);
		setLedger(null);
		setBudgetState("normal");
		gracefulStopRequestedRef.current = false;
		currentSessionIdRef.current = null;
		finalizedSessionIdRef.current = null;
		lastExtendedReservedNanosRef.current = 0;
		usageAggregateRef.current = {};
		setDiagnosticLogs([
			{
				id: crypto.randomUUID(),
				at: format.time(new Date(), { includeSeconds: true }),
				level: "info",
				message: "Starting realtime session",
			},
		]);
		setTranscript([]);
		const attempt = ++startupAttemptRef.current;
		liveSessionRef.current = isGptLiveModel(selectedModel);
		outputAudioSeenRef.current = false;

		try {
			addDiagnosticLog("Requesting microphone access");
			if (liveSessionRef.current) {
				// Create/resume both contexts inside the Start gesture, before network awaits.
				const input = new AudioContext({ sampleRate: 24_000 });
				const output = new AudioContext({ sampleRate: 24_000 });
				inputAudioContextRef.current = input;
				outputAudioContextRef.current = output;
				await Promise.all([ensureAudioRunning(input), ensureAudioRunning(output), ensureMicrophoneAccess()]);
				if (attempt !== startupAttemptRef.current) return;
				await startPcmInputStream(24_000, (audio, chunk) => {
					liveAudioSenderRef.current?.({ audio, ...chunk });
					return false; // Preflight frames are discarded; billing uses provider usage only.
				});
				addDiagnosticLog("Audio preflight passed", { inputState: input.state, outputState: output.state, sampleRate: input.sampleRate });
			} else await ensureMicrophoneAccess();
			if (attempt !== startupAttemptRef.current) return;
			addDiagnosticLog("Microphone access granted");
			// GPT Live tries WebRTC with standby first, and uses the relay when it isn't available.
			let session: RealtimeSessionResponse | null = null;
			let webrtcConnected = false;
			if (liveSessionRef.current && typeof RTCPeerConnection !== "undefined" && !liveWebRTCUnavailableRef.current) {
				const webrtc = await startLiveWebRTC();
				webrtcConnected = webrtc.connected;
				if (webrtc.connected || webrtc.session.connect.transport !== "webrtc") session = webrtc.session;
				else addDiagnosticLog("WebRTC did not connect; using the WebSocket relay", { timeoutMs: LIVE_WEBRTC_CONNECT_TIMEOUT_MS }, "warning");
				if (webrtc.session.webrtc_unavailable) addDiagnosticLog("WebRTC is not enabled for this account; using the WebSocket relay");
			}
			if (attempt === startupAttemptRef.current && !session) session = await createSession();
			if (!session) return;
			if (attempt !== startupAttemptRef.current) {
				// Never open a provider socket after cancellation. The gateway expires unused reservations.
				addDiagnosticLog("Session startup cancelled before provider connection", { sessionId: session.session_id ?? session.id });
				const sessionId = session.session_id ?? session.id;
				if (webrtcConnected && sessionId) {
					stopSession(false);
					void fetchChatWebApi(`/api/chat/live/session/${encodeURIComponent(sessionId)}/close`, { method: "POST" }).catch(() => undefined);
				}
				return;
			}
			if (webrtcConnected) {
				liveWebRTCRef.current = true;
				// The gateway owns billing from OpenAI's sideband, as it does for the relay.
				relaySessionRef.current = true;
				liveWebRTCSessionIdRef.current = session.session_id ?? session.id ?? null;
				setBillingApi("live");
				setLiveUsage(null);
				currentSessionIdRef.current = session.session_id ?? session.id ?? null;
				setSessionBilling(session.billing ?? null);
				setBillingSessionId(session.session_id ?? session.id ?? null);
				addDiagnosticLog("Session created", { sessionId: session.session_id ?? session.id, provider: session.provider,
					model: session.model, voice: session.voice, transport: "webrtc", standby: session.connect.standby === true,
					reservationUsd: session.billing?.reservationUsd });
				setStatus("connected");
				setPersonaState("listening");
				setStartedAt(Date.now());
				return;
			}
			liveSessionRef.current = isGptLiveModel(selectedModel);
			setBillingApi(liveSessionRef.current ? "live" : "realtime");
			setLiveUsage(null);
			currentSessionIdRef.current = session.session_id ?? session.id ?? null;
			relaySessionRef.current = session.connect.url.includes("/relay");
			setSessionBilling(session.billing ?? null);
			setBillingSessionId(session.session_id ?? session.id ?? null);
			addDiagnosticLog("Session created", {
				sessionId: session.session_id ?? session.id,
				provider: session.provider,
				model: session.model,
				voice: session.voice,
				transport: session.connect.transport,
				reservationUsd: session.billing?.reservationUsd,
			});
			if (relaySessionRef.current) {
				await startRelay(session);
			} else if (session.provider === "openai") {
				await startOpenAI(session);
			} else if (session.provider === "google") {
				await startGoogle(session);
			} else if (session.provider === "xai") {
				await startXAI(session);
			} else {
				throw new Error(t("realtimeSessionFailed"));
			}
		} catch (sessionError) {
			if (attempt !== startupAttemptRef.current) return;
			stopSession();
			const message = getRealtimeStartupErrorMessage(sessionError, (key) => t(key as never));
			setStatus("error");
			setPersonaState("asleep");
			setError(message);
			toast.error(message);
		}
	}, [
		createSession,
		addDiagnosticLog,
		startGoogle,
		startLiveWebRTC,
		startOpenAI,
		startRelay,
		startXAI,
		ensureMicrophoneAccess,
		format,
		selectedModel,
		status,
		stopSession,
		t,
		startPcmInputStream,
		setGoogleOutputAudioMs,
		setSessionBilling,
		setPersonaState,
		setLedger,
		setBillingSessionId,
		setBillingApi,
		lastExtendedReservedNanosRef,
		googleUserTranscriptIdRef,
		setBudgetState,
		outputAudioContextRef,
		setElapsedMs,
		liveWebRTCSessionIdRef,
		setStatus,
		setIsFinishing,
		googleUsageMetadataSeenRef,
		inputAudioContextRef,
		assistantResponseInFlightRef,
		setXaiTextMessages,
		setXaiInputAudioMs,
		setStartedAt,
		gracefulStopRequestedRef,
		currentSessionIdRef,
		liveSessionRef,
		relaySessionRef,
		setActualCostUsd,
		setError,
		finalizedSessionIdRef,
		googleLastUsageTotalTokensRef,
		setDiagnosticLogs,
		outputAudioSeenRef,
		liveWebRTCUnavailableRef,
		googleResponseCompleteRef,
		usageAggregateRef,
		setBillingReadFailed,
		googleLastUsageCostRef,
		pendingStopStatusRef,
		setLiveUsage,
		liveAudioSenderRef,
		setGoogleInputAudioMs,
		liveWebRTCRef,
		setXaiOutputAudioMs,
		setTranscript,
		startupAttemptRef,
		googleAssistantTranscriptIdRef,
	]);

	return startSession;
}
