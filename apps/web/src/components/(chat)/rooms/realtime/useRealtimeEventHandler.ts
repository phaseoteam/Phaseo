// Hook that plays provider audio and applies realtime provider events to the transcript, usage and persona.
import { useCallback } from "react";
import { useTranslations } from "@/i18n/react";
import type { LiveUsageView } from "../LiveSettings";
import { createAudioBufferFromPcm16, ensureAudioRunning } from "../realtimeAudio";
import type {
	RealtimeProvider,
	RealtimeModel,
	RealtimeUsage,
	GoogleUsageMetadata,
} from "./realtimeTypes";
import { providerLabel } from "./realtimeCatalog";
import {
	toNumber,
	calculateOpenAICost,
	addOpenAIUsageToAggregate,
	addDurationToAggregate,
	calculateGoogleCost,
	googleUsageMetadataToAggregate,
} from "./realtimeBilling";
import {
	formatDiagnosticDetail,
	summarizeGoogleLiveEvent,
	appendTextLine,
	replaceTextLine,
	getStringField,
	getRecordField,
	getArrayField,
} from "./realtimeSessionUtils";
import type { RealtimeSessionRefs } from "./useRealtimeSessionRefs";
import type { RealtimeDiagnostics } from "./useRealtimeDiagnostics";
import type { RealtimeSessionLifecycle } from "./useRealtimeSessionLifecycle";
import type { RealtimeRoomSetters } from "./realtimeRoomSetters";

type UseRealtimeEventHandlerOptions = Pick<RealtimeRoomSetters, "setLiveUsage" | "setStatus" | "setError" | "setActualCostUsd" | "setXaiOutputAudioMs" | "setGoogleOutputAudioMs" | "setTranscript" | "setLastEventType" | "setPersonaState" | "setLiveStandby"> & {
	refs: RealtimeSessionRefs;
	selectedModel: RealtimeModel | null;
	addDiagnosticLog: RealtimeDiagnostics["addDiagnosticLog"];
	clearGoogleResponseTimeout: RealtimeDiagnostics["clearGoogleResponseTimeout"];
	persistCurrentUsage: RealtimeSessionLifecycle["persistCurrentUsage"];
	stopSession: RealtimeSessionLifecycle["stopSession"];
	completePendingStop: RealtimeSessionLifecycle["completePendingStop"];
};

export function useRealtimeEventHandler({
	setLiveUsage,
	setStatus,
	setError,
	setActualCostUsd,
	setXaiOutputAudioMs,
	setGoogleOutputAudioMs,
	setTranscript,
	setLastEventType,
	setPersonaState,
	setLiveStandby,
	refs,
	selectedModel,
	addDiagnosticLog,
	clearGoogleResponseTimeout,
	persistCurrentUsage,
	stopSession,
	completePendingStop,
}: UseRealtimeEventHandlerOptions) {
	const t = useTranslations("Product.chatRooms");
	const {
		outputAudioContextRef,
		outputAudioSeenRef,
		outputScheduleRef,
		xaiInputSpeechStartedAtRef,
		googleLastUsageCostRef,
		googleLastUsageTotalTokensRef,
		assistantResponseInFlightRef,
		pendingStopStatusRef,
		googleResponseCompleteRef,
		googleUsageMetadataSeenRef,
		googleUserTranscriptIdRef,
		googleAssistantTranscriptIdRef,
		usageAggregateRef,
		relaySessionRef,
		liveSessionRef,
		liveWebRTCRef,
	} = refs;
	const playPcm16Audio = useCallback((base64: string): number => {
		if (!base64) return 0;
		const audioContext =
			outputAudioContextRef.current ?? new AudioContext({ sampleRate: 24_000 });
		outputAudioContextRef.current = audioContext;
		void ensureAudioRunning(audioContext).catch((error: Error) => {
			addDiagnosticLog("Audio playback failed", { message: error.message }, "error");
			setError(error.message);
			stopSession();
		});
		if (!outputAudioSeenRef.current) {
			outputAudioSeenRef.current = true;
			addDiagnosticLog("First provider audio received", { contextState: audioContext.state });
		}
		const buffer = createAudioBufferFromPcm16(audioContext, base64);
		const source = audioContext.createBufferSource();
		source.buffer = buffer;
		source.connect(audioContext.destination);
		const now = audioContext.currentTime;
		const startAt = Math.max(now, outputScheduleRef.current);
		source.start(startAt);
		outputScheduleRef.current = startAt + buffer.duration;
		source.onended = () => {
			source.disconnect();
			if (liveSessionRef.current && audioContext.currentTime >= outputScheduleRef.current - 0.01) setPersonaState("listening");
		};
		return Math.round(buffer.duration * 1000);
	}, [addDiagnosticLog, stopSession, setError, setPersonaState, outputScheduleRef, outputAudioSeenRef, liveSessionRef, outputAudioContextRef]);

	const updateGoogleCostFromUsage = useCallback(
		(usage: GoogleUsageMetadata) => {
			const nextAggregate = googleUsageMetadataToAggregate(usage);
			usageAggregateRef.current = {
				...usageAggregateRef.current,
				...nextAggregate,
			};
			const nextCost = calculateGoogleCost(usage);
			const nextTotalTokens =
				toNumber(usage.totalTokenCount) ||
				toNumber(nextAggregate.input_text_tokens) +
					toNumber(nextAggregate.input_audio_tokens) +
					toNumber(nextAggregate.output_text_tokens) +
					toNumber(nextAggregate.output_audio_tokens);
			const previousTotalTokens = googleLastUsageTotalTokensRef.current;
			const previousCost = googleLastUsageCostRef.current;

			if (nextTotalTokens > 0 && nextTotalTokens >= previousTotalTokens) {
				setActualCostUsd((value) => value + Math.max(0, nextCost - previousCost));
				googleLastUsageTotalTokensRef.current = nextTotalTokens;
				googleLastUsageCostRef.current = nextCost;
				void persistCurrentUsage(nextCost);
				return;
			}

			setActualCostUsd((value) => value + nextCost);
			void persistCurrentUsage();
		},
		[persistCurrentUsage, usageAggregateRef, googleLastUsageCostRef, setActualCostUsd, googleLastUsageTotalTokensRef],
	);

	const handleRealtimeEvent = useCallback(
		(event: Record<string, unknown>, provider: RealtimeProvider) => {
			const type = getStringField(event, "type");
			if (type) setLastEventType(type);
			if (type === "relay.live_usage") {
				setLiveUsage({ seconds: toNumber(event.seconds), voice_nanos: toNumber(event.voice_nanos),
					backend_nanos: toNumber(event.backend_nanos), tool_nanos: toNumber(event.tool_nanos),
					response_count: toNumber(event.response_count), pending_response_count: toNumber(event.pending_response_count),
					usage: event.usage as LiveUsageView | undefined });
				setActualCostUsd((toNumber(event.voice_nanos) + toNumber(event.backend_nanos) + toNumber(event.tool_nanos)) / 1e9);
				return;
			}
			if (liveSessionRef.current) {
				// Standby (WebRTC): paused until the user speaks again. OpenAI doesn't always send
				// session.resumed, so new speech or a reply also means the call is active again.
				if (type === "session.paused") { setLiveStandby(true); setPersonaState("listening"); return; }
				if (type === "session.resumed" || type === "session.input_transcript.delta" || type === "session.output_transcript.delta") setLiveStandby(false);
				// Over WebRTC the reply plays from the media track, so transcripts drive the persona.
				if (liveWebRTCRef.current && type === "session.output_transcript.delta") setPersonaState("speaking");
				if (liveWebRTCRef.current && type === "session.input_transcript.delta") setPersonaState("listening");
				if (type === "session.output_audio.delta") { playPcm16Audio(getStringField(event, "delta")); setPersonaState("speaking"); return; }
				if (type === "session.input_transcript.delta" || type === "session.output_transcript.delta") {
					const role = type === "session.input_transcript.delta" ? "user" : "assistant";
					const delta = getStringField(event, "delta");
					if (delta) setTranscript((lines) => {
						const last = lines.at(-1);
						return appendTextLine(lines, { id: last?.role === role ? last.id : `live-${crypto.randomUUID()}`, role, text: delta });
					});
					return;
				}
				if (type === "session.delegation.created") { setPersonaState("thinking"); addDiagnosticLog("Backend task started"); return; }
				if (type === "response.event") {
					const nested = event.event as Record<string, unknown> | undefined;
					if (nested && ["response.completed", "response.failed", "response.incomplete", "response.cancelled"].includes(String(nested.type))) {
						addDiagnosticLog(`Backend ${String(nested.type).replace("response.", "")}`);
					}
					return;
				}
				if (type === "session.closed") {
					assistantResponseInFlightRef.current = false;
					if (pendingStopStatusRef.current == null) pendingStopStatusRef.current = "completed";
					completePendingStop();
					return;
				}
			}

			if (type === "relay.connected") {
				addDiagnosticLog("Realtime relay ready", event);
				return;
			}

			if (type === "relay.upstream_error") {
				addDiagnosticLog("Provider socket error", event, "error");
				setError(t("realtimeSocketFailed"));
				setStatus("error");
				setPersonaState("asleep");
				return;
			}

			if (type === "relay.upstream_closed") {
				const phase = getStringField(event, "phase");
				const providerLabel = getStringField(event, "provider") || provider;
				const message =
					phase === "setup"
						? t("realtimeSocketFailed")
						: t("realtimeSocketFailed");
				addDiagnosticLog(
					phase === "setup"
						? "Provider socket closed before setup"
						: "Provider socket closed",
					event,
					phase === "setup" ? "error" : "warning",
				);
				if (phase === "setup") {
					setError(message);
					setStatus("error");
					setPersonaState("asleep");
				}
				return;
			}

			const nonGoogleProviderError =
				provider !== "google" ? getRecordField(event, "error") : null;
			if (nonGoogleProviderError) {
				addDiagnosticLog(
					`${providerLabel(provider)} provider error`,
					nonGoogleProviderError,
					"error",
				);
				setError(formatDiagnosticDetail(nonGoogleProviderError) ?? t("realtimeSessionFailed"));
				setStatus("error");
				setPersonaState("asleep");
			}

			if (
				type === "input_audio_buffer.speech_started" ||
				type === "conversation.item.input_audio_transcription.updated"
			) {
				setPersonaState("listening");
			}

			if (
				type === "response.created" ||
				type === "response.output_item.added" ||
				type === "response.content_part.added"
			) {
				assistantResponseInFlightRef.current = true;
				setPersonaState("thinking");
			}

			if (type === "response.output_audio_transcript.delta") {
				assistantResponseInFlightRef.current = true;
				setPersonaState("speaking");
				const delta = getStringField(event, "delta");
				if (delta) {
					setTranscript((lines) =>
						appendTextLine(lines, {
							id: getStringField(event, "response_id") || "assistant-live",
							role: "assistant",
							text: delta,
						}),
					);
				}
			}

			if (
				type === "response.output_audio_transcript.done" ||
				type === "response.audio_transcript.done"
			) {
				setPersonaState("listening");
				setTranscript((lines) =>
					replaceTextLine(lines, {
						id: getStringField(event, "response_id") || "assistant-live",
						role: "assistant",
						text: getStringField(event, "transcript"),
						final: true,
					}),
				);
			}

			if (type === "conversation.item.input_audio_transcription.updated") {
				const text =
					getStringField(event, "transcript") || getStringField(event, "delta");
				if (text) {
					setTranscript((lines) =>
						replaceTextLine(lines, {
							id: getStringField(event, "item_id") || "user-live",
							role: "user",
							text,
						}),
					);
				}
			}

			if (type === "input_audio_buffer.speech_started" && provider === "xai") {
				xaiInputSpeechStartedAtRef.current = Date.now();
			}

			if (type === "input_audio_buffer.speech_stopped" && provider === "xai") {
				xaiInputSpeechStartedAtRef.current = null;
			}

			if (
				type === "response.output_audio.delta" &&
				(provider === "xai" || (provider !== "google" && relaySessionRef.current))
			) {
				assistantResponseInFlightRef.current = true;
				setPersonaState("speaking");
				const delta = getStringField(event, "delta");
				if (!delta) return;
				const durationMs = playPcm16Audio(delta);
				if (provider === "xai") {
					usageAggregateRef.current = addDurationToAggregate(
						usageAggregateRef.current,
						"output_audio_ms",
						durationMs,
					);
					setXaiOutputAudioMs((value) => value + durationMs);
				}
			}

			if (
				type === "response.output_audio.done" &&
				(provider === "xai" || (provider !== "google" && relaySessionRef.current))
			) {
				outputScheduleRef.current = outputAudioContextRef.current?.currentTime ?? 0;
				if (provider === "xai") {
					assistantResponseInFlightRef.current = false;
					setPersonaState("listening");
					completePendingStop();
				}
			}

			if (type === "response.done") {
				assistantResponseInFlightRef.current = false;
				setPersonaState("listening");
				const response = getRecordField(event, "response");
				const usage = response ? getRecordField(response, "usage") : null;
				if (usage) {
					usageAggregateRef.current = addOpenAIUsageToAggregate(
						usageAggregateRef.current,
						usage as RealtimeUsage,
					);
					void persistCurrentUsage();
					setActualCostUsd(
						(value) =>
							value +
							calculateOpenAICost(usage as RealtimeUsage, selectedModel?.model),
					);
				}
				completePendingStop();
			}

			if (provider !== "google") return;

			const googleSummary = summarizeGoogleLiveEvent(event);
			console.info("[google-live:event]", googleSummary);
			addDiagnosticLog("Google event", googleSummary);
			const providerError = getRecordField(event, "error");
			if (providerError) {
				console.error("[google-live:error]", providerError);
				clearGoogleResponseTimeout();
				addDiagnosticLog("Google provider error", providerError, "error");
				setError(JSON.stringify(providerError));
				setStatus("error");
				setPersonaState("asleep");
			}
			if (
				googleSummary.audioParts > 0 ||
				googleSummary.textParts > 0 ||
				googleSummary.hasOutputTranscription ||
				googleSummary.turnComplete ||
				googleSummary.generationComplete
			) {
				clearGoogleResponseTimeout();
			}

			const usageMetadata = getRecordField(event, "usageMetadata");
			if (usageMetadata) {
				googleUsageMetadataSeenRef.current = true;
				updateGoogleCostFromUsage(usageMetadata as GoogleUsageMetadata);
				addDiagnosticLog("Google usage metadata", usageMetadata);
				if (googleResponseCompleteRef.current) {
					assistantResponseInFlightRef.current = false;
					setPersonaState("listening");
					completePendingStop();
				}
			}

			if (event.setupComplete) {
				setLastEventType("setupComplete");
				setPersonaState("listening");
			}

			const serverContent = getRecordField(event, "serverContent");
			if (!serverContent) return;
			const interactionStatus =
				getStringField(serverContent, "interactionStatus") ||
				getStringField(event, "interactionStatus");

			const modelTurn = getRecordField(serverContent, "modelTurn");
			const parts = modelTurn
				? getArrayField<Record<string, unknown>>(modelTurn, "parts")
				: [];
			for (const part of parts) {
				const inlineData = getRecordField(part, "inlineData");
				const audio = inlineData ? getStringField(inlineData, "data") : "";
				if (audio) {
					assistantResponseInFlightRef.current = true;
					googleResponseCompleteRef.current = false;
					if (!usageMetadata) googleUsageMetadataSeenRef.current = false;
					setPersonaState("speaking");
					const durationMs = playPcm16Audio(audio);
					usageAggregateRef.current = addDurationToAggregate(
						usageAggregateRef.current,
						"output_audio_ms",
						durationMs,
					);
					setGoogleOutputAudioMs((value) => value + durationMs);
				}

				const text = getStringField(part, "text");
				if (text) {
					assistantResponseInFlightRef.current = true;
					googleResponseCompleteRef.current = false;
					if (!usageMetadata) googleUsageMetadataSeenRef.current = false;
					setPersonaState("speaking");
					const assistantTranscriptId =
						googleAssistantTranscriptIdRef.current ??
						`google-assistant-${crypto.randomUUID()}`;
					googleAssistantTranscriptIdRef.current = assistantTranscriptId;
					setTranscript((lines) =>
						appendTextLine(lines, {
							id: assistantTranscriptId,
							role: "assistant",
							text,
						}),
					);
				}
			}

			const inputTranscription = getRecordField(
				serverContent,
				"inputTranscription",
			);
			const inputText = inputTranscription
				? getStringField(inputTranscription, "text")
				: "";
			if (inputText) {
				setPersonaState("listening");
				const userTranscriptId =
					googleUserTranscriptIdRef.current ??
					`google-user-${crypto.randomUUID()}`;
				googleUserTranscriptIdRef.current = userTranscriptId;
				setTranscript((lines) =>
					replaceTextLine(lines, {
						id: userTranscriptId,
						role: "user",
						text: inputText,
					}),
				);
			}

			const outputTranscription = getRecordField(
				serverContent,
				"outputTranscription",
			);
			const outputText = outputTranscription
				? getStringField(outputTranscription, "text")
				: "";
			if (outputText) {
				assistantResponseInFlightRef.current = true;
				googleResponseCompleteRef.current = false;
				if (!usageMetadata) googleUsageMetadataSeenRef.current = false;
				setPersonaState("speaking");
				const assistantTranscriptId =
					googleAssistantTranscriptIdRef.current ??
					`google-assistant-${crypto.randomUUID()}`;
				googleAssistantTranscriptIdRef.current = assistantTranscriptId;
				setTranscript((lines) =>
					appendTextLine(lines, {
						id: assistantTranscriptId,
						role: "assistant",
						text: outputText,
					}),
				);
			}

			if (serverContent.interrupted) {
				outputScheduleRef.current = outputAudioContextRef.current?.currentTime ?? 0;
				assistantResponseInFlightRef.current = false;
				googleResponseCompleteRef.current = true;
				googleUserTranscriptIdRef.current = null;
				googleAssistantTranscriptIdRef.current = null;
				setPersonaState("listening");
				completePendingStop();
			}

			if (serverContent.turnComplete) {
				setLastEventType("turnComplete");
				googleUserTranscriptIdRef.current = null;
				googleAssistantTranscriptIdRef.current = null;
				if (interactionStatus === "IN_PROGRESS") {
					googleResponseCompleteRef.current = false;
					assistantResponseInFlightRef.current = true;
					setPersonaState("thinking");
				} else {
					googleResponseCompleteRef.current = true;
				}
				if (interactionStatus !== "IN_PROGRESS" && googleUsageMetadataSeenRef.current) {
					assistantResponseInFlightRef.current = false;
					setPersonaState("listening");
					completePendingStop();
				}
			}
		},
		[
			addDiagnosticLog,
			clearGoogleResponseTimeout,
			completePendingStop,
			persistCurrentUsage,
			playPcm16Audio,
			selectedModel?.model,
			updateGoogleCostFromUsage,
			t,
			setPersonaState,
			setActualCostUsd,
			googleAssistantTranscriptIdRef,
			setError,
			xaiInputSpeechStartedAtRef,
			setXaiOutputAudioMs,
			setGoogleOutputAudioMs,
			googleUserTranscriptIdRef,
			outputAudioContextRef,
			liveSessionRef,
			relaySessionRef,
			googleUsageMetadataSeenRef,
			setLiveUsage,
			assistantResponseInFlightRef,
			usageAggregateRef,
			setLastEventType,
			setLiveStandby,
			liveWebRTCRef,
			setTranscript,
			googleResponseCompleteRef,
			pendingStopStatusRef,
			outputScheduleRef,
			setStatus,
		],
	);

	return {
		playPcm16Audio,
		handleRealtimeEvent,
	};
}

export type RealtimeEventHandler = ReturnType<typeof useRealtimeEventHandler>;
