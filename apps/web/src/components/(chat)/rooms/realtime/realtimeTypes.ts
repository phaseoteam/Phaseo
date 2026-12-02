// Types shared by the realtime voice room.
import type { LiveUsageView } from "../LiveSettings";
import type { Dispatch, SetStateAction } from "react";

// xAI and Google need their own event handling; every other provider speaks the
// OpenAI realtime events through the relay, so any catalogue provider id is valid.
export type RealtimeProvider = "openai" | "xai" | "google" | (string & {});

export type RealtimeTranslate = (key: string, values?: Record<string, string>) => string;

export type SessionStatus = "idle" | "connecting" | "connected" | "ended" | "error";

export type RealtimeVoiceOption = {
	id: string;
	label?: string;
	description?: string;
};

export type RealtimeModel = {
	id: string;
	label: string;
	provider: RealtimeProvider;
	providerLabel: string;
	logoId: string;
	model: string;
	releaseDate: string | null;
	defaultVoice: string;
	voices: RealtimeVoiceOption[];
	transport: "WebRTC" | "WebSocket";
	billing: string;
};

export type RealtimeSessionResponse = {
	id?: string;
	session_id?: string;
	provider: RealtimeProvider;
	/** Phaseo model id. */
	model: string;
	/** The provider's own model name, for connecting to the provider directly. */
	provider_model?: string;
	voice: string;
	clientSecret: string;
	expiresAt: string | null;
	billing?: {
		reservationNanos: number;
		reservationUsd: number;
		extendThreshold: number;
		gracefulStopThreshold: number;
		maxDurationSeconds: number;
		idleTimeoutSeconds: number;
		authoritative: boolean;
	};
	connect: {
		transport: "webrtc" | "websocket";
		url: string;
		protocols?: string[];
		/** GPT Live over WebRTC: OpenAI's SDP answer, created by the gateway with the playground's offer. */
		sdp?: string;
		standby?: boolean;
	};
	/** The live_webrtc gate is closed for this user, so the session uses the WebSocket relay. */
	webrtc_unavailable?: boolean;
};

export type RealtimeUsage = {
	input_token_details?: {
		text_tokens?: number;
		audio_tokens?: number;
		cached_tokens_details?: {
			text_tokens?: number;
			audio_tokens?: number;
		};
	};
	output_token_details?: {
		text_tokens?: number;
		audio_tokens?: number;
	};
};

export type GoogleModalityTokenCount = {
	modality?: string;
	tokenCount?: number;
};

export type GoogleUsageMetadata = {
	totalTokenCount?: number;
	promptTokensDetails?: GoogleModalityTokenCount[];
	responseTokensDetails?: GoogleModalityTokenCount[];
};

export type TranscriptLine = {
	id: string;
	role: "user" | "assistant" | "system";
	text: string;
	createdAt: string;
	final?: boolean;
};

export type RealtimeOrbMode = "simple" | "persona" | "off";

export type GoogleThinkingLevel = "minimal" | "low" | "medium" | "high";

export type RealtimeDisplaySettings = {
	orbMode: RealtimeOrbMode;
	systemPrompt?: string;
	/** Legacy single level (Gemini 3.8 Live Extended Thinking); read when a model has no own choice yet. */
	thinkingLevel?: GoogleThinkingLevel;
	/** The level chosen for each Google model, keyed by bare model id. */
	thinkingLevelByModel?: Record<string, GoogleThinkingLevel>;
	/** Live Translate: BCP-47 code of the language to speak. */
	targetLanguage?: string;
	/** Live Translate: also repeat speech that is already in the target language. */
	echoTargetLanguage?: boolean;
};

export type OpenAIRealtimePriceTable = {
	inputTextPerMillion: number;
	cachedTextPerMillion: number;
	outputTextPerMillion: number;
	inputAudioPerMillion: number;
	cachedAudioPerMillion: number;
	outputAudioPerMillion: number;
};

export type PcmInputChunk = {
	durationMs: number;
	rms: number;
};

export type RealtimeUsageAggregate = {
	input_text_tokens?: number;
	output_text_tokens?: number;
	input_audio_tokens?: number;
	output_audio_tokens?: number;
	cached_read_text_tokens?: number;
	cached_read_audio_tokens?: number;
	input_audio_ms?: number;
	output_audio_ms?: number;
	audio_ms?: number;
	input_text_messages?: number;
	assistant_response_in_flight?: boolean;
};

export type RealtimeDiagnosticLevel = "info" | "warning" | "error";

export type RealtimeDiagnosticLog = {
	id: string;
	at: string;
	level: RealtimeDiagnosticLevel;
	message: string;
	detail?: string;
};

export type SetState<T> = Dispatch<SetStateAction<T>>;

export type RealtimeBudgetState = "normal" | "extension_needed" | "graceful_stop";

export type RealtimeLiveUsage = { seconds: number; voice_nanos: number; backend_nanos: number; tool_nanos: number;
	response_count: number; pending_response_count: number; usage?: LiveUsageView };

export type RealtimeLedger = { status: string; reserved_nanos: number; captured_nanos: number; released_nanos: number; estimated_cost_nanos: number; final_cost_nanos: number | null; pricing_lines?: Array<{ component?: string; line_nanos?: number }>; usage?: LiveUsageView };
