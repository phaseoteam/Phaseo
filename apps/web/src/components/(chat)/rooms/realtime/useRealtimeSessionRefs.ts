// Hook that holds the realtime session's mutable state: connections, audio, timers and billing flags.
import { useRef } from "react";
import { createPcmCapture, type PcmChunk } from "../realtimeAudio";
import type { RealtimeUsageAggregate } from "./realtimeTypes";

export function useRealtimeSessionRefs() {
	// GPT Live over WebRTC: kept after the call ends, so the final bill from the ledger shows as the cost.
	const liveWebRTCSessionIdRef = useRef<string | null>(null);
	const peerConnectionRef = useRef<RTCPeerConnection | null>(null);
	const dataChannelRef = useRef<RTCDataChannel | null>(null);
	const localStreamRef = useRef<MediaStream | null>(null);
	const webSocketRef = useRef<WebSocket | null>(null);
	const inputAudioContextRef = useRef<AudioContext | null>(null);
	const outputAudioContextRef = useRef<AudioContext | null>(null);
	const pcmCaptureRef = useRef<ReturnType<typeof createPcmCapture> | null>(null);
	const liveAudioSenderRef = useRef<((chunk: PcmChunk) => void) | null>(null);
	const startupAttemptRef = useRef(0);
	const outputAudioSeenRef = useRef(false);
	const outputScheduleRef = useRef(0);
	const xaiInputSpeechStartedAtRef = useRef<number | null>(null);
	const googleLastUsageCostRef = useRef(0);
	const googleLastUsageTotalTokensRef = useRef(0);
	const remoteAudioRef = useRef<HTMLAudioElement | null>(null);
	const gracefulStopRequestedRef = useRef(false);
	const assistantResponseInFlightRef = useRef(false);
	const pendingStopStatusRef = useRef<"completed" | "cancelled" | "expired" | null>(
		null,
	);
	const budgetStopTimerRef = useRef<number | null>(null);
	const googleResponseTimeoutRef = useRef<number | null>(null);
	const providerDrainTimerRef = useRef<number | null>(null);
	const outputDrainTimerRef = useRef<number | null>(null);
	const googleResponseCompleteRef = useRef(false);
	const googleUsageMetadataSeenRef = useRef(false);
	const googleUserTranscriptIdRef = useRef<string | null>(null);
	const googleAssistantTranscriptIdRef = useRef<string | null>(null);
	const currentSessionIdRef = useRef<string | null>(null);
	const finalizedSessionIdRef = useRef<string | null>(null);
	const lastExtendedReservedNanosRef = useRef(0);
	const usageAggregateRef = useRef<RealtimeUsageAggregate>({});
	const relaySessionRef = useRef(false);
	const liveSessionRef = useRef(false);
	// GPT Live over WebRTC: media goes straight to OpenAI and the gateway bills from its sideband.
	const liveWebRTCRef = useRef(false);
	// Once WebRTC is unavailable (gate closed, or it didn't connect), this tab uses the relay.
	const liveWebRTCUnavailableRef = useRef(false);
	return {
		liveWebRTCSessionIdRef,
		peerConnectionRef,
		dataChannelRef,
		localStreamRef,
		webSocketRef,
		inputAudioContextRef,
		outputAudioContextRef,
		pcmCaptureRef,
		liveAudioSenderRef,
		startupAttemptRef,
		outputAudioSeenRef,
		outputScheduleRef,
		xaiInputSpeechStartedAtRef,
		googleLastUsageCostRef,
		googleLastUsageTotalTokensRef,
		remoteAudioRef,
		gracefulStopRequestedRef,
		assistantResponseInFlightRef,
		pendingStopStatusRef,
		budgetStopTimerRef,
		googleResponseTimeoutRef,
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
		liveWebRTCUnavailableRef,
	};
}

export type RealtimeSessionRefs = ReturnType<typeof useRealtimeSessionRefs>;
