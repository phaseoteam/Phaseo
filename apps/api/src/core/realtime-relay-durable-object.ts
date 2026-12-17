// Purpose: Server-owned realtime voice WebSocket relay.
// Why: Billing-sensitive realtime sessions must survive client disconnects long enough to drain final provider usage.
// How: A Durable Object owns one provider WebSocket per session and settles the wallet from provider usage.

import { canonicalVoiceEvent, usesRealtimeTokenEvents, voiceConnection, voiceSession } from "./realtime-voice-providers";
import { realtimeKeyId, realtimeProviderKey } from "./realtime-credentials";
import { GoogleRealtimeEvents, liveSocketStart, realtimeControl } from "./realtime-compat";
import { configureRuntime } from "@/runtime/env";
import type { GatewayBindings } from "@/runtime/env.types";
import { isGoogleLiveThinkingLevel, isGoogleLiveTranslateModel, normalizeGoogleLiveTranslation } from "./google-live-models";
import {
	REALTIME_DURATION_WARNING_SECONDS,
	REALTIME_GRACEFUL_STOP_THRESHOLD,
	REALTIME_IDLE_TIMEOUT_SECONDS,
	REALTIME_RELAY_MAX_DURATION_SECONDS,
	buildGoogleBidiGenerateContentSetup,
	claimRealtimeSessionForRelay,
	decideRealtimeRelayBudget,
	extendRealtimeSessionHold,
	getRealtimeFundingPosition,
	getRealtimeSessionForInternal,
	isPlaygroundRealtimeSession,
	isRealtimeRelaySecret,
	isRealtimePolicyGraceReason,
	isRealtimeSpendLimitReason,
	realtimeAccessEndReason,
	realtimeMaxDurationSeconds,
	markRealtimeSessionBillingUnresolved,
	markRealtimeSessionConnected,
	normalizeRealtimeUsage,
	pcm16Base64DurationMs,
	realtimeReconciliationToken,
	realtimeOtelContext,
	resolveGoogleKey,
	resolveOpenAIKey,
	resolveXAIKey,
	isDurationBilledRealtimeProvider,
	isRealtimeTranscriptionProvider,
	isRelayMeteredRealtimeProvider,
	ELEVENLABS_REALTIME_MAX_DURATION_SECONDS,
	settleRealtimeSession,
	sha256Hex,
	updateRealtimeSessionUsage,
	type RealtimeAuthContext,
	type RealtimeProvider,
	type RealtimeSessionRow,
} from "@core/realtime-sessions";
import { enqueueAsyncGenAiOtlpExport } from "@observability/otlp-export";
import {
	ELEVENLABS_DEFAULT_MAX_DURATION_SECONDS,
	ELEVENLABS_MAX_DURATION_MARGIN_SECONDS,
	ELEVENLABS_PROVIDER,
	applyElevenLabsConversationCost,
	buildElevenLabsSessionUpdate,
	elevenLabsProviderModel,
	elevenLabsRealtimeUrl,
	fetchElevenLabsConversationCost,
	resolveElevenLabsKey,
} from "./elevenlabs-realtime";
import {
	MISTRAL_REALTIME_INPUT_SAMPLE_RATE,
	MISTRAL_REALTIME_PROVIDER,
	MISTRAL_REALTIME_SETUP_TIMEOUT_MS,
	applyMistralTranscriptionUsage,
	mistralRealtimeUrl,
	resolveMistralRealtimeKey,
	sanitizeMistralSessionUpdate,
} from "./mistral-realtime";
import {
	ELEVENLABS_SCRIBE_CONNECT_AUDIO_BUFFER_MS,
	ELEVENLABS_SCRIBE_INPUT_SAMPLE_RATE,
	ELEVENLABS_SCRIBE_MIN_COMMIT_AUDIO_MS,
	ELEVENLABS_SCRIBE_REALTIME_PROVIDER,
	ELEVENLABS_SCRIBE_SETUP_TIMEOUT_MS,
	ElevenLabsScribeTranscript,
	elevenLabsScribeAudioChunk,
	elevenLabsScribeCommit,
	elevenLabsScribeProviderModel,
	elevenLabsScribeRealtimeUrl,
	isElevenLabsScribeRealtimeModel,
	mergeElevenLabsScribeSessionUpdate,
	type ElevenLabsScribeSettings,
} from "./elevenlabs-scribe-realtime";
import { isLiveModel, liveConfig, liveStartEvent, ingestLiveUsage, assertLiveFinalUsage, priceLiveUsage, liveUsageMeters, LIVE_MAX_FUNCTION_OUTPUT_BYTES, type LiveUsage } from "./live-sessions";
import {
	LIVE_SESSIONS_URL,
	isLiveSidebandAudioEvent,
	liveHangupUrl,
	liveSdpOfferError,
	liveSidebandUrl,
	liveWebRTCCloseReason,
	liveWebRTCCreateBody,
	parseLiveWebRTCCreateResponse,
	type LiveStandbyOptions,
} from "./live-webrtc";
import {
	buildSessionEndedEvent,
	buildSessionWarningEvent,
	classifyRealtimeEnd,
	sanitizeClientEndReason,
	type RealtimeBillingStatus,
	type RealtimeEnd,
	type RealtimeWarningCode,
} from "./realtime-session-events";

const GOOGLE_LIVE_URL =
	"wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContent";
const RELAY_DRAIN_TIMEOUT_MS = 20_000;
const RELAY_AUTHORITATIVE_USAGE_TIMEOUT_MS = 10_000;
const RELAY_USAGE_CHECKPOINT_INTERVAL_MS = 1_000;
const RELAY_USAGE_PERSIST_INTERVAL_MS = 5_000;
const RELAY_SETTLEMENT_RETRY_MS = 15_000;
const RELAY_MAX_MESSAGE_BYTES = 96 * 1024;
const RELAY_MAX_AUDIO_CHUNK_MS = 1_000;
const RELAY_MIN_AUDIO_CHUNK_MS = 10;
const RELAY_AUDIO_LEAD_ALLOWANCE_MS = 2_000;
const RELAY_MAX_BUFFERED_BYTES = 512 * 1024;
const XAI_OUTPUT_SAMPLE_RATE = 24_000;
const OPENAI_INPUT_SAMPLE_RATE = 24_000;
const XAI_INPUT_SAMPLE_RATE = 24_000;
const GOOGLE_INPUT_SAMPLE_RATE = 16_000;
const GOOGLE_OUTPUT_SAMPLE_RATE = 24_000;
const OPENAI_OUTPUT_SAMPLE_RATE = 24_000;
const GOOGLE_SPEECH_RMS_THRESHOLD = 0.012;
const GOOGLE_SILENCE_END_MS = 1_000;
// Google closes a Live connection that receives no input for about 150 s
// (recorded 2026-10-22: 1008 at 150.3 s, no goAway). Warn this long after the
// client's last audio so it can keep streaming (silence is enough).
export const GOOGLE_INPUT_IDLE_WARNING_MS = 120_000;
export const GOOGLE_INPUT_IDLE_CLOSE_MS = 150_000;
// A resumed connection that has not acknowledged setup by then has failed.
export const GOOGLE_RESUME_SETUP_TIMEOUT_MS = 10_000;
// Resumption attempts per goAway before the call ends with the connection.
const GOOGLE_RESUME_MAX_ATTEMPTS = 2;
// Client audio held while the relay switches connections (~0.3 s recorded).
// Anything beyond this is dropped, never billed.
const GOOGLE_RESUME_AUDIO_BUFFER_MS = 5_000;
// Server VAD keeps this much audio before detected speech in the committed buffer.
const OPENAI_VAD_PREFIX_PADDING_MS = 300;
// After this many failed settlement attempts the session moves to billing
// review instead of retrying forever.
const RELAY_SETTLEMENT_MAX_ATTEMPTS = 20;
// A quiet call still gets its key, workspace and funds rechecked this often
// (xAI also accrues connected-time cost while nobody speaks).
const RELAY_POLICY_RECHECK_INTERVAL_MS = 60_000;
// Notice given before a policy block or a removed provider ends the call.
export const RELAY_POLICY_GRACE_MS = 30_000;
// After a hold extension fails, retry it at most this often.
const RELAY_HOLD_RETRY_INTERVAL_MS = 15_000;
// While running on free balance or overdraft, recheck the wallet at most this often.
const RELAY_FUNDS_CHECK_INTERVAL_MS = 10_000;
// A second overdraft_in_use warning once this little of the cap is left.
const RELAY_OVERDRAFT_LAST_WARNING_NANOS = 250_000_000;
// Documented audio token rates, confirmed against recorded sessions on
// 2026-10-22 (OpenAI 10/s in and ~20/s out; Google 29-32/s out). Used only to
// estimate a turn whose provider usage never arrived because the connection
// ended mid-turn.
export const REALTIME_ESTIMATE_AUDIO_TOKENS_PER_SECOND: Record<"openai" | "google-ai-studio" | "alibaba-cloud", { input: number; output: number }> = {
	"alibaba-cloud": { input: 12.5, output: 12.5 },
	openai: { input: 10, output: 20 },
	"google-ai-studio": { input: 32, output: 32 },
};

type RelayUsageAggregate = LiveUsage & {
	input_text_tokens?: number;
	output_text_tokens?: number;
	input_audio_tokens?: number;
	output_audio_tokens?: number;
	cached_read_text_tokens?: number;
	cached_read_audio_tokens?: number;
	input_image_tokens?: number;
	input_video_tokens?: number;
	cached_read_image_tokens?: number;
	input_audio_ms?: number;
	received_audio_ms?: number;
	output_audio_ms?: number;
	audio_ms?: number;
	input_text_messages?: number;
	assistant_response_in_flight?: boolean;
	input_audio_pending?: boolean;
	input_audio_clear_pending?: boolean;
	provider_cost_usd_ticks?: number;
	provider_cost_nanos?: number;
	// Metered audio for the turn in progress; only used to estimate an interrupted turn.
	pending_input_audio_ms?: number;
	pending_vad_input_audio_ms?: number;
	pending_output_audio_ms?: number;
	billing_estimated?: boolean;
	estimate_basis?: string;
	estimated_input_audio_tokens?: number;
	estimated_output_audio_tokens?: number;
	// A provider response completed; restored after eviction for the final status.
	provider_response_completed?: boolean;
	// Metered input that belongs to the OpenAI response in flight (snapshot at response.created).
	response_input_audio_ms?: number;
	response_vad_input_audio_ms?: number;
	// Connected provider wall-clock time (xAI server VAD sessions bill duration).
	provider_connected_at_ms?: number;
	provider_last_seen_ms?: number;
	provider_closed_at_ms?: number;
	session_audio_ms?: number;
	// Google: connections resumed after goAway, failed attempts and audio dropped while switching.
	provider_reconnects?: number;
	provider_resume_failures?: number;
	resume_dropped_audio_ms?: number;
	// ElevenLabs: the conversation whose reported charge is read back at settlement.
	provider_conversation_id?: string;
	provider_cost_status?: string;
};

type RelayProviderState = {
	seenResponseIds: string[];
	googleTurnActive: boolean;
	googleTurnComplete: boolean;
	googleTurnUsage: RelayUsageAggregate;
};

type ClientAudioMessage = {
	type: "client.audio";
	audio?: string;
	rms?: number;
};

type ClientEndMessage = {
	type: "session.end" | "client.close";
	reason?: unknown;
	cancel_response?: unknown;
};

/** Google sends protobuf Duration JSON, for example "50s" or "49.5s". */
function durationSeconds(value: unknown): number | null {
	if (typeof value === "number" && Number.isFinite(value)) return value;
	const match = typeof value === "string" ? /^(\d+(?:\.\d+)?)s$/.exec(value.trim()) : null;
	return match ? Number(match[1]) : null;
}

type PendingSettlement = {
	status: "completed" | "failed" | "cancelled" | "expired";
	reason: string;
	phase?: "drain" | "authoritative" | "settle";
	// Client disconnects settle as completed once any response has completed.
	statusFromResponses?: boolean;
};

const STORAGE_SESSION_ID = "session_id";
const STORAGE_USAGE = "usage";
const STORAGE_PENDING_SETTLEMENT = "pending_settlement";
const STORAGE_PROVIDER_STATE = "provider_state";
const STORAGE_SETTLEMENT_ATTEMPTS = "settlement_attempts";
const STORAGE_CLAIMED_AT = "claimed_at_ms";
const STORAGE_DEADLINE = "deadline_ms";
const STORAGE_PROVIDER_COST_SINCE = "provider_cost_since_ms";
// GPT Live over WebRTC: the transport, OpenAI's session id (never sent to the client), sideband
// event ids already ingested, warnings for GET /v1/live/sessions/{id}, standby state and the
// deadline for final usage after a close.
const STORAGE_LIVE_TRANSPORT = "live_transport";
const STORAGE_LIVE_SESSION_ID = "live_session_id";
const STORAGE_LIVE_EVENT_IDS = "live_event_ids";
const STORAGE_LIVE_WARNINGS = "live_warnings";
const STORAGE_LIVE_STANDBY = "live_standby";
const STORAGE_LIVE_DRAIN_DEADLINE = "live_drain_deadline_ms";
// The last time the sideband was known attached (its replay covers only the 3 s before an attach),
// and a REST hangup that OpenAI has not confirmed yet, retried from the alarm.
const STORAGE_LIVE_SIDEBAND_SEEN = "live_sideband_seen_ms";
const STORAGE_LIVE_HANGUP = "live_hangup";
// WebRTC function tools: the calls already answered and the outputs waiting for a response.create.
// A WebRTC call outlives an evicted instance, so a call can't be answered twice across one.
const STORAGE_LIVE_TOOL_ANSWERS = "live_tool_answers";
// A function_call_output can reach Phaseo (from the app, which saw the call on the data channel)
// a moment before the sideband delivers the same call; wait this long for it before refusing.
export const LIVE_TOOL_CALL_WAIT_MS = 3_000;
const LIVE_TOOL_CALL_POLL_MS = 100;
// The browser's media goes straight to OpenAI, so a phaseo-realtime deploy only cuts the
// sideband. The heartbeat wakes a fresh instance soon enough to reattach inside the sideband's
// 3 s replay, and checks the duration cap, policy and holds on quiet calls.
export const LIVE_WEBRTC_HEARTBEAT_MS = 2_000;
export const LIVE_SIDEBAND_RETRY_MS = [0, 250, 500, 1_000, 2_000, 4_000, 4_000, 4_000] as const;
// Past this the call is hung up: nothing can bill it any more without its usage.
export const LIVE_SIDEBAND_REATTACH_BUDGET_MS = 15_000;
// session.close normally ends a call in under a second; then the REST hangup is sent too.
export const LIVE_WEBRTC_HANGUP_AFTER_MS = 5_000;
const LIVE_WEBRTC_CREATE_TIMEOUT_MS = 15_000;
// OpenAI replays the 3 s before an attach; a longer gap (less a margin for clocks and network)
// may have lost events.
export const LIVE_SIDEBAND_REPLAY_SAFE_MS = 2_500;
const LIVE_SIDEBAND_SEEN_PERSIST_MS = 500;
// An unconfirmed hangup is retried with backoff until OpenAI confirms it, or until the session is
// well past OpenAI's own duration cap (it has ended by then whatever happened here).
export const LIVE_HANGUP_RETRY_MS = [5_000, 15_000, 30_000, 60_000, 120_000, 300_000] as const;
const LIVE_HANGUP_GIVE_UP_AFTER_DEADLINE_MS = 10 * 60_000;
const LIVE_HANGUP_TIMEOUT_MS = 5_000;
type LiveHangupState = { attempts: number; next_at_ms: number; last_status: string; billing_done?: boolean };
const LIVE_MAX_SEEN_EVENT_IDS = 512;
const LIVE_MAX_WARNINGS = 20;
// ElevenLabs reports a conversation's charge after the call, usually within
// seconds. Settlement waits for it this long (holds stay in place), retrying
// every 30 s for the first 10 minutes and every 10 minutes after that. A
// charge that never arrives goes to billing review rather than being guessed.
export const ELEVENLABS_RELAY_COST_WAIT_MS = 24 * 60 * 60_000;
const ELEVENLABS_COST_FAST_RETRY_WINDOW_MS = 10 * 60_000;
const ELEVENLABS_COST_RETRY_MS = 30_000;
const ELEVENLABS_COST_SLOW_RETRY_MS = 10 * 60_000;
const OPENAI_BILLING_EVENT_TYPES = new Set([
	"input_audio_buffer.committed",
	"response.created",
	"response.output_item.added",
	"response.content_part.added",
	"response.output_audio.delta",
	"response.output_audio.done",
	"response.done",
]);
const LIVE_BILLING_EVENT_TYPES = new Set([
	"session.started",
	"session.usage.updated",
	"session.closed",
	"session.delegation.created",
	"response.event",
]);

export function validateRealtimeAudioIngress(args: {
	base64: string;
	sampleRate: number;
	g711?: boolean;
	currentInputMs: number;
	elapsedMs: number;
}): { ok: true; durationMs: number } | { ok: false; reason: string } {
	const value = args.base64.trim();
	if (!value || value.length > RELAY_MAX_MESSAGE_BYTES || !/^[A-Za-z0-9+/]+={0,2}$/.test(value)) {
		return { ok: false, reason: "realtime_audio_invalid_base64" };
	}
	try { atob(value); } catch { return { ok: false, reason: "realtime_audio_invalid_base64" }; }
	const padding = value.endsWith("==") ? 2 : value.endsWith("=") ? 1 : 0;
	const byteLength = Math.floor((value.length * 3) / 4) - padding;
	if (byteLength <= 0 || (!args.g711 && byteLength % 2 !== 0)) {
		return { ok: false, reason: "realtime_audio_invalid_pcm16" };
	}
	const durationMs = args.g711 ? byteLength / 8 : pcm16Base64DurationMs(value, args.sampleRate);
	if (durationMs < RELAY_MIN_AUDIO_CHUNK_MS || durationMs > RELAY_MAX_AUDIO_CHUNK_MS) {
		return { ok: false, reason: "realtime_audio_chunk_too_large" };
	}
	if (args.currentInputMs + durationMs > REALTIME_RELAY_MAX_DURATION_SECONDS * 1000) {
		return { ok: false, reason: "realtime_audio_duration_exceeded" };
	}
	if (args.currentInputMs + durationMs > Math.max(0, args.elapsedMs) + RELAY_AUDIO_LEAD_ALLOWANCE_MS) {
		return { ok: false, reason: "realtime_audio_rate_exceeded" };
	}
	return { ok: true, durationMs };
}

function toNumber(value: unknown): number {
	return typeof value === "number" && Number.isFinite(value) ? value : 0;
}

function metadataRecord(session: RealtimeSessionRow): Record<string, unknown> {
	return session.metadata && typeof session.metadata === "object"
		? session.metadata
		: {};
}

function providerFromSession(session: RealtimeSessionRow): RealtimeProvider {
	const provider = String(session.provider ?? "").trim().toLowerCase();
	if (provider === "xai" || provider === "x-ai") return "spacex-ai";
	if (provider === "google") return "google-ai-studio";
	// Scribe Live is provider "elevenlabs" on the session row but a different protocol.
	if ((provider === ELEVENLABS_PROVIDER || provider === ELEVENLABS_SCRIBE_REALTIME_PROVIDER)
		&& isElevenLabsScribeRealtimeModel(session.model_id)) return ELEVENLABS_SCRIBE_REALTIME_PROVIDER;
	return provider as RealtimeProvider;
}

function authForSession(session: RealtimeSessionRow, requestId: string): RealtimeAuthContext {
	return {
		requestId,
		workspaceId: session.workspace_id,
		apiKeyId: session.key_id ?? "00000000-0000-0000-0000-000000000000",
		userId: session.user_id ?? null,
		internal: true,
	};
}

function wsUrlToFetchUrl(url: string): string {
	return url.replace(/^wss:/, "https:").replace(/^ws:/, "http:");
}

async function parseMessageData(data: unknown): Promise<string | null> {
	if (typeof data === "string") return data;
	if (data instanceof ArrayBuffer) return new TextDecoder().decode(data);
	if (ArrayBuffer.isView(data)) {
		return new TextDecoder().decode(
			new Uint8Array(data.buffer, data.byteOffset, data.byteLength),
		);
	}
	if (typeof Blob !== "undefined" && data instanceof Blob) return data.text();
	return null;
}

function parseJson(value: string): Record<string, unknown> | null {
	try {
		const parsed = JSON.parse(value) as unknown;
		return parsed && typeof parsed === "object"
			? (parsed as Record<string, unknown>)
			: null;
	} catch {
		return null;
	}
}

function getRecordField(
	record: Record<string, unknown>,
	key: string,
): Record<string, unknown> | null {
	const value = record[key];
	return value && typeof value === "object"
		? (value as Record<string, unknown>)
		: null;
}

function getStringField(record: Record<string, unknown>, key: string): string {
	const value = record[key];
	return typeof value === "string" ? value : "";
}

function getArrayField<T = unknown>(
	record: Record<string, unknown>,
	key: string,
): T[] {
	const value = record[key];
	return Array.isArray(value) ? (value as T[]) : [];
}

function addDuration(
	current: RelayUsageAggregate,
	field: "input_audio_ms" | "output_audio_ms",
	durationMs: number,
): RelayUsageAggregate {
	const nextValue = Math.max(0, toNumber(current[field]) + Math.max(0, durationMs));
	const next: RelayUsageAggregate = { ...current, [field]: nextValue };
	next.audio_ms = toNumber(next.input_audio_ms) + toNumber(next.output_audio_ms);
	return next;
}

function getGoogleModalityTokens(details: unknown, modality: string): number {
	if (!Array.isArray(details)) return 0;
	return details.reduce((total, item) => {
		if (!item || typeof item !== "object") return total;
		const record = item as Record<string, unknown>;
		const itemModality = String(record.modality ?? record.type ?? "").toLowerCase();
		if (itemModality !== modality) return total;
		return total + toNumber(record.tokenCount ?? record.token_count);
	}, 0);
}

export function addOpenAIUsage(current: RelayUsageAggregate, usage: Record<string, unknown>, provider: string): RelayUsageAggregate {
	const normalized = normalizeRealtimeUsage(usage) as RelayUsageAggregate;
	// Qwen charges accompanying transcripts only as context on subsequent turns.
	if (provider === "alibaba-cloud" && toNumber(normalized.output_audio_tokens) > 0) normalized.output_text_tokens = 0;
	return {
		...current,
		input_text_tokens: toNumber(current.input_text_tokens) + toNumber(normalized.input_text_tokens),
		input_audio_tokens: toNumber(current.input_audio_tokens) + toNumber(normalized.input_audio_tokens),
		output_text_tokens: toNumber(current.output_text_tokens) + toNumber(normalized.output_text_tokens),
		output_audio_tokens: toNumber(current.output_audio_tokens) + toNumber(normalized.output_audio_tokens),
		cached_read_text_tokens:
			toNumber(current.cached_read_text_tokens) + toNumber(normalized.cached_read_text_tokens),
		cached_read_audio_tokens:
			toNumber(current.cached_read_audio_tokens) + toNumber(normalized.cached_read_audio_tokens),
		input_image_tokens: toNumber(current.input_image_tokens) + toNumber(normalized.input_image_tokens),
		cached_read_image_tokens:
			toNumber(current.cached_read_image_tokens) + toNumber(normalized.cached_read_image_tokens),
	};
}

export function googleUsageSnapshot(usage: Record<string, unknown>): RelayUsageAggregate {
	const promptDetails = usage.promptTokensDetails ?? usage.prompt_tokens_details;
	const responseDetails = usage.responseTokensDetails ?? usage.response_tokens_details;
	const thoughts = toNumber(usage.thoughtsTokenCount ?? usage.thoughts_token_count);
	const inputText = getGoogleModalityTokens(promptDetails, "text");
	const inputAudio = getGoogleModalityTokens(promptDetails, "audio");
	const inputImage = getGoogleModalityTokens(promptDetails, "image");
	const inputVideo = getGoogleModalityTokens(promptDetails, "video");
	const outputText = getGoogleModalityTokens(responseDetails, "text");
	const outputAudio = getGoogleModalityTokens(responseDetails, "audio");
	// Recorded Live turns report a promptTokenCount above the sum of its
	// modality details (413 vs 393 on 2026-10-22). Google bills the total, so
	// the remainder is billed as text instead of being dropped.
	const promptTotal = toNumber(usage.promptTokenCount ?? usage.prompt_token_count);
	const responseTotal = toNumber(usage.responseTokenCount ?? usage.response_token_count ?? usage.candidatesTokenCount);
	const unattributedInput = Math.max(0, promptTotal - inputText - inputAudio - inputImage - inputVideo);
	const unattributedOutput = Math.max(0, responseTotal - outputText - outputAudio);
	return {
		input_text_tokens: inputText + unattributedInput,
		input_audio_tokens: inputAudio,
		output_text_tokens: outputText + unattributedOutput + thoughts,
		output_audio_tokens: outputAudio,
		input_image_tokens: inputImage,
		input_video_tokens: inputVideo,
	};
}

function addTokenUsage(current: RelayUsageAggregate, addition: RelayUsageAggregate): RelayUsageAggregate {
	return {
		...current,
		input_text_tokens: toNumber(current.input_text_tokens) + toNumber(addition.input_text_tokens),
		input_audio_tokens: toNumber(current.input_audio_tokens) + toNumber(addition.input_audio_tokens),
		output_text_tokens: toNumber(current.output_text_tokens) + toNumber(addition.output_text_tokens),
		output_audio_tokens: toNumber(current.output_audio_tokens) + toNumber(addition.output_audio_tokens),
		cached_read_text_tokens:
			toNumber(current.cached_read_text_tokens) + toNumber(addition.cached_read_text_tokens),
		cached_read_audio_tokens:
			toNumber(current.cached_read_audio_tokens) + toNumber(addition.cached_read_audio_tokens),
		input_image_tokens: toNumber(current.input_image_tokens) + toNumber(addition.input_image_tokens),
		input_video_tokens: toNumber(current.input_video_tokens) + toNumber(addition.input_video_tokens),
		cached_read_image_tokens:
			toNumber(current.cached_read_image_tokens) + toNumber(addition.cached_read_image_tokens),
	};
}

export function mergeGoogleUsageSnapshot(
	current: RelayUsageAggregate,
	next: RelayUsageAggregate,
): RelayUsageAggregate {
	return {
		input_text_tokens: Math.max(toNumber(current.input_text_tokens), toNumber(next.input_text_tokens)),
		input_audio_tokens: Math.max(toNumber(current.input_audio_tokens), toNumber(next.input_audio_tokens)),
		output_text_tokens: Math.max(toNumber(current.output_text_tokens), toNumber(next.output_text_tokens)),
		output_audio_tokens: Math.max(toNumber(current.output_audio_tokens), toNumber(next.output_audio_tokens)),
		input_image_tokens: Math.max(toNumber(current.input_image_tokens), toNumber(next.input_image_tokens)),
		input_video_tokens: Math.max(toNumber(current.input_video_tokens), toNumber(next.input_video_tokens)),
	};
}

export function googleUsageToAggregate(current: RelayUsageAggregate, usage: Record<string, unknown>): RelayUsageAggregate {
	return addTokenUsage(current, googleUsageSnapshot(usage));
}

export async function connectWebSocket(url: string, init?: RequestInit, timeoutMs?: number): Promise<WebSocket> {
	// A bounded attempt aborts the upgrade and also stops waiting for it (a fetch that ignores
	// the signal still can't hold the caller past its budget).
	const controller = timeoutMs != null ? new AbortController() : null;
	let timer: ReturnType<typeof setTimeout> | null = null;
	const headers = new Headers(init?.headers);
	headers.set("Upgrade", "websocket");
	const request = fetch(wsUrlToFetchUrl(url), {
		...(init ?? {}),
		...(controller ? { signal: controller.signal } : {}),
		headers,
	});
	let response: Response;
	try {
		response = controller
			? await Promise.race([request, new Promise<never>((_, reject) => {
				timer = setTimeout(() => {
					controller.abort();
					reject(new Error(`realtime_relay_upstream_timeout_${timeoutMs}ms`));
				}, Math.max(1, timeoutMs ?? 0));
			})])
			: await request;
	} finally {
		if (timer != null) clearTimeout(timer);
	}
	if (controller) {
		// A late upgrade after the timeout is closed, not leaked.
		void request.then((late) => {
			if (!controller.signal.aborted) return;
			try { (late as Response & { webSocket?: WebSocket }).webSocket?.close(1000, "realtime_relay_attach_timeout"); } catch { /* not open */ }
		}, () => undefined);
	}
	const socket = (response as Response & { webSocket?: WebSocket }).webSocket;
	if (response.status !== 101 || !socket) {
		const body = await response.text().catch(() => "");
		const detail = body.trim().slice(0, 500);
		throw new Error(
			detail
				? `realtime_relay_upstream_http_${response.status}: ${detail}`
				: `realtime_relay_upstream_http_${response.status}`,
		);
	}
	socket.accept();
	return socket;
}

async function openAIRealtimeHeaders(key: string, session: RealtimeSessionRow): Promise<HeadersInit> {
	const headers: Record<string, string> = {
		Authorization: `Bearer ${key}`,
	};
	if (session.user_id) {
		headers["OpenAI-Safety-Identifier"] = await sha256Hex(`realtime:${session.user_id}`);
	}
	return headers;
}

function relayTokenFromRequest(request: Request): { token: string; responseProtocol?: string } {
	const protocols = (request.headers.get("Sec-WebSocket-Protocol") ?? "")
		.split(",")
		.map((protocol) => protocol.trim())
		.filter(Boolean);
	const tokenProtocol = protocols.find((protocol) => protocol.startsWith("rtsec."));
	return {
		token: tokenProtocol?.slice("rtsec.".length) ?? "",
		responseProtocol: protocols.includes("statsync-realtime") ? "statsync-realtime" : undefined,
	};
}

function inputSampleRate(provider: RealtimeProvider): number {
	if (provider === "google-ai-studio" || provider === "alibaba-cloud") return GOOGLE_INPUT_SAMPLE_RATE;
	if (provider === "spacex-ai") return XAI_INPUT_SAMPLE_RATE;
	if (provider === MISTRAL_REALTIME_PROVIDER) return MISTRAL_REALTIME_INPUT_SAMPLE_RATE;
	if (provider === ELEVENLABS_SCRIBE_REALTIME_PROVIDER) return ELEVENLABS_SCRIBE_INPUT_SAMPLE_RATE;
	return OPENAI_INPUT_SAMPLE_RATE;
}

export class RealtimeRelayDurableObject {
	private state: DurableObjectState;
	private env: GatewayBindings;
	private client: WebSocket | null = null;
	private upstream: WebSocket | null = null;
	private session: RealtimeSessionRow | null = null;
	private usage: RelayUsageAggregate = {};
	private providerState: RelayProviderState = {
		seenResponseIds: [],
		googleTurnActive: false,
		googleTurnComplete: false,
		googleTurnUsage: {},
	};
	private responseInFlight = false;
	private providerSetupComplete = false;
	private mistralSetupWaiter: ((ready: boolean) => void) | null = null;
	private upstreamEvents: Promise<void> = Promise.resolve();
	private providerEventSeen = false;
	private providerCompletedResponseSeen = false;
	private settled = false;
	private compatibility = false;
	private googleEvents = new GoogleRealtimeEvents();
	private pendingLiveStart?: ReturnType<typeof liveStartEvent>;
	private googleSetup?: Record<string, unknown>;
	private googleReady?: (ready: boolean) => void;
	private keepalive: ReturnType<typeof setInterval> | null = null;
	private lastSentAt = 0;
	private g711Input = false;
	private g711Output = false;
	private clientQueue = Promise.resolve();
	private queuedFrames = 0;
	private acceptingAudio = true;
	private budgetClosing = false;
	private drainTimer: number | null = null;
	private idleTimer: number | null = null;
	private clientGoneHandled = false;
	private lastUsageCheckpointAt = 0;
	private lastUsagePersistAt = 0;
	private audioStartedAt = 0;
	private receivedAudioMs = 0;
	private settling = false;
	private inputSinceLastResponse = false;
	private turnStartedAtMs = 0;
	private googleAudioActive = false;
	private googleSilenceMs = 0;
	private openAISpeechActive = false;
	private openAIInputCommitted = false;
	private waitingForOpenAIInputClear = false;
	private openAISpeechStartMs: number | null = null;
	private liveClosing = false;
	private pendingSettlement: PendingSettlement | null = null;
	// Responses created while ending for a disconnect or failure are cancelled,
	// not played to nobody and billed.
	private cancelResponsesOnDrain = false;
	private lastActivityAt = 0;
	// The provider cap runs from the claim, not from session creation.
	private claimedAtMs = 0;
	private deadlineMs = 0;
	// The first end path wins: it decides session.ended's reason and initiator.
	private end: RealtimeEnd | null = null;
	private clientEndReason: string | null = null;
	private providerCloseCode: number | null = null;
	private endedSent = false;
	private warningsSent = new Set<string>();
	private warningTimers: number[] = [];
	private policyTimer: number | null = null;
	// A policy block waiting out its grace period, and whether that period is over.
	private policyBlockReason: string | null = null;
	private policyGraceTimer: number | null = null;
	private policyGraceExpired = false;
	// API sessions keep running after a failed hold extension, up to the overdraft cap.
	private holdShortfall = false;
	private lastHoldAttemptAt = 0;
	private lastFundsCheckAt = 0;
	// Google session resumption: the latest handle, whether Google said the
	// session could be resumed from it, and the connection switch in progress.
	private googleResumeHandle: string | null = null;
	private googleHandleResumable = false;
	private googleGoAwayAt = 0;
	private googleGoAwayDeadlineMs = 0;
	private googleResuming = false;
	private googleResumeAttempts = 0;
	private resumeSocket: WebSocket | null = null;
	private resumeTimer: number | null = null;
	private resumeTask: Promise<void> | null = null;
	private resumeAudio: Array<{ audio: string; ms: number }> = [];
	private resumeAudioMs = 0;
	private googleIdleTimer: number | null = null;
	// GPT Live function calls already answered, and outputs awaiting response.create.
	private liveAnsweredCalls = new Set<string>();
	private liveToolOutputsPending = 0;
	private liveCloseReason = "";
	// ElevenLabs: refused session length (fell back to its default) and the
	// end-of-call retries for its reported charge before settlement waits on alarms.
	private elevenLabsDurationFallback = false;
	// The model asked for in session.update; ElevenLabs confirms it in session.updated.
	private elevenLabsModel: string | null = null;
	private elevenLabsQuickRetryMs = [0, 2_000, 5_000];
	private elevenLabsCostRetryMs = ELEVENLABS_COST_RETRY_MS;
	// ElevenLabs Scribe Live: settings from session.update, fixed when the socket
	// opens at the client's first audio chunk; audio held while it opens; where
	// the audio sent stands against the commits; and the end of the session.
	private scribeSettings: ElevenLabsScribeSettings = {};
	private scribeTranscript: ElevenLabsScribeTranscript | null = null;
	private scribeConnecting: Promise<boolean> | null = null;
	private scribeSetupWaiter: ((ready: boolean) => void) | null = null;
	private scribeReady = false;
	private scribeHeldAudio: Array<{ audio: string; ms: number }> = [];
	private scribeHeldAudioMs = 0;
	private scribeChunksSent = 0;
	// Audio sent to ElevenLabs, and the point up to which it is committed (by a
	// commit the relay sent, or by a VAD commit whose transcript has arrived).
	private scribeAudioSentMs = 0;
	private scribeCommittedThroughMs = 0;
	// Commits the relay sent (manual and final) whose transcript has not arrived.
	private scribeOutstandingCommits = 0;
	private scribeFinishing = false;
	private scribeDoneSent = false;
	// GPT Live over WebRTC: the browser holds the media; this object holds the sideband.
	private webrtc = false;
	private liveSessionId: string | null = null;
	private sidebandAttach: Promise<boolean> | null = null;
	private liveSeenEventIds: string[] = [];
	private liveWarnings: Record<string, unknown>[] = [];
	private liveStandby: boolean | null = null;
	private liveDrainDeadlineMs = 0;
	private liveHangupDone = false;
	// An unconfirmed REST hangup: retried from the alarm until OpenAI confirms it.
	private liveHangup: LiveHangupState | null = null;
	private liveFinalTimer: number | null = null;
	// When the sideband was last known attached, and when that was last persisted.
	private liveSidebandSeenMs = 0;
	private liveSidebandSeenPersistedMs = 0;

	private get isLive() { return isLiveModel(this.session?.model_id); }
	private isGoogleTranslateSession(): boolean {
		return isGoogleLiveTranslateModel(this.session?.provider_model_id ?? this.session?.model_id);
	}
	private get isScribe() { return !!this.session && providerFromSession(this.session) === ELEVENLABS_SCRIBE_REALTIME_PROVIDER; }
	// Playground rules (idle timeout, hold and spend-limit closes) apply only to source "chat".
	private get isPlayground() { return isPlaygroundRealtimeSession(this.session); }

	constructor(state: DurableObjectState, env: GatewayBindings) {
		this.state = state;
		this.env = env;
		configureRuntime(env);
	}

	async fetch(request: Request): Promise<Response> {
		const url = new URL(request.url);
		if (request.method === "POST" && /^\/internal\/reconcile\/[^/]+$/.test(url.pathname)) {
			const expectedToken = await realtimeReconciliationToken();
			if (request.headers.get("x-realtime-reconcile-token") !== expectedToken) {
				return new Response("forbidden", { status: 403 });
			}
			return this.reconcile(url.pathname.split("/").filter(Boolean).at(-1) ?? "");
		}
		const liveRoute = /^\/internal\/live-(webrtc|close|status|tool-output)(?:\/([^/]+))?$/.exec(url.pathname);
		if (liveRoute) {
			// Only the gateway Worker reaches these, with the same internal token as reconciliation.
			if (request.headers.get("x-realtime-reconcile-token") !== await realtimeReconciliationToken()) {
				return new Response("forbidden", { status: 403 });
			}
			const [, action, sessionId = ""] = liveRoute;
			if (action === "webrtc" && request.method === "POST") return this.startLiveWebRTC(request);
			if (action === "close" && request.method === "POST") return this.closeLiveWebRTC(sessionId);
			if (action === "status" && request.method === "GET") return this.liveWebRTCStatus(sessionId);
			if (action === "tool-output" && request.method === "POST") return this.liveWebRTCToolOutput(sessionId, request);
			return new Response("not found", { status: 404 });
		}
		if (request.headers.get("Upgrade")?.toLowerCase() !== "websocket") {
			return new Response("websocket required", { status: 426 });
		}
		if (this.client?.readyState === WebSocket.OPEN && !this.settled) {
			return new Response("realtime relay already connected", { status: 409 });
		}
		const sessionId = url.pathname.split("/").filter(Boolean).at(-2) ?? "";
		const { token, responseProtocol } = relayTokenFromRequest(request);
		if (!isRealtimeRelaySecret(token)) {
			return new Response("valid realtime relay token required", { status: 401 });
		}
		try {
			this.session = await claimRealtimeSessionForRelay({ sessionId, token });
		} catch (error) {
			// A wrong session or token is the caller's mistake, not a relay failure.
			const message = error instanceof Error ? error.message : String((error as { message?: unknown })?.message ?? error);
			const status = /realtime_session_not_found|realtime_relay_forbidden/.test(message) ? 401
				: /realtime_relay_already_connected|realtime_relay_claim_empty/.test(message) ? 409
				: /realtime_session_expired/.test(message) ? 410 : 0;
			if (!status) throw error;
			return new Response(status === 401 ? "realtime session not found or token invalid"
				: status === 409 ? "realtime relay already connected" : "realtime session expired", { status });
		}
		this.compatibility = url.pathname.startsWith("/internal/compat/");
		this.startClock();
		this.usage = (await this.state.storage.get<RelayUsageAggregate>(STORAGE_USAGE)) ?? {};
		this.providerState = (await this.state.storage.get<RelayProviderState>(STORAGE_PROVIDER_STATE)) ?? this.providerState;
		await this.state.storage.put({
			[STORAGE_SESSION_ID]: this.session.session_id,
			[STORAGE_PROVIDER_STATE]: this.providerState,
			[STORAGE_CLAIMED_AT]: this.claimedAtMs,
			[STORAGE_DEADLINE]: this.deadlineMs,
		});
		await this.scheduleExpiryAlarm();

		const pair = new WebSocketPair();
		const [client, server] = Object.values(pair);
		this.client = server;
		this.clientGoneHandled = false;
		server.accept();
		server.addEventListener("message", (event) => {
			this.state.waitUntil(this.compatibility ? this.queueClientFrame(event.data) : this.handleClientMessage(event.data));
		});
		server.addEventListener("close", (event) => {
			this.replyToClientClose(server, event);
			this.state.waitUntil(this.handleClientGoneOnce(server, "client_socket_closed"));
		});
		server.addEventListener("error", () => {
			try {
				server.close(1011, "realtime_client_socket_error");
			} catch {
				// The browser socket may already be closing.
			}
			this.state.waitUntil(this.handleClientGoneOnce(server, "client_socket_error"));
		});

		let connected = false;
		try {
			await this.connectProvider();
			connected = true;
			if (this.client !== server || this.clientGoneHandled) {
				// The client may have settled the session while the upstream handshake
				// was still in flight. Always close the socket that just connected;
				// settle() intentionally returns early for an already-settled session.
				this.closeUpstream("client_disconnected_during_provider_connection");
				await this.settle("cancelled", "client_disconnected_during_provider_connection");
			} else if (!this.isLive) {
				this.session = await markRealtimeSessionConnected({
					auth: authForSession(this.session, `realtime_relay:${this.session.session_id}`),
					sessionId: this.session.session_id,
					expiresAt: new Date(this.deadlineMs).toISOString(),
				});
			}
		} catch (error) {
			const released = await this.settle("failed", "realtime_provider_connection_failed");
			if (this.compatibility) {
				const retryable = !connected && released;
				return Response.json({ error: {
					code: retryable ? "provider_unavailable" : "relay_error", retryable, message: "Realtime connection failed",
				} }, { status: retryable ? 502 : 500 });
			}
			throw error;
		}
		if (!this.settled) {
			this.sendClient({
				type: "relay.connected",
				session_id: this.session.session_id,
				provider: this.session.provider,
				expires_at: new Date(this.deadlineMs).toISOString(),
				max_duration_seconds: Math.round((this.deadlineMs - this.claimedAtMs) / 1000),
				idle_timeout_seconds: this.isPlayground ? REALTIME_IDLE_TIMEOUT_SECONDS : this.compatibility ? 300 : null,
			});
			if (this.compatibility) {
				this.lastActivityAt = Date.now();
				this.keepalive = setInterval(() => {
					if (Date.now() - this.lastActivityAt >= 300_000) {
						this.acceptingAudio = false;
						this.state.waitUntil(this.forceAuthoritativeUsage("expired", "realtime_idle_timeout"));
					} else if (Date.now() - Math.max(this.lastSentAt, this.lastActivityAt) >= 30_000)
						this.sendClient({ type: "phaseo.keepalive" });
				}, 30_000);
			}
			this.resetIdleTimer();
			this.resetGoogleIdleWarning();
			this.scheduleDurationWarnings();
			this.schedulePolicyRecheck();
		}

		return new Response(null, {
			status: 101,
			webSocket: client,
			headers: responseProtocol ? { "Sec-WebSocket-Protocol": responseProtocol } : undefined,
		});
	}

	/**
	 * GPT Live over WebRTC: claims the session, creates it at OpenAI with our key and the
	 * caller's SDP offer, and returns OpenAI's SDP answer. The browser then sends media to
	 * OpenAI directly, and this object follows the call on the sideband instead of relaying it.
	 * A create that fails or never answers bills nothing and releases the hold.
	 */
	private async startLiveWebRTC(request: Request): Promise<Response> {
		const fail = (status: number, code: string, message?: string) => Response.json({ error: code, ...(message ? { message } : {}) }, { status });
		const body = await request.json().catch(() => null) as { session_id?: unknown; token?: unknown; sdp?: unknown; standby?: LiveStandbyOptions } | null;
		const sessionId = typeof body?.session_id === "string" ? body.session_id : "";
		const token = typeof body?.token === "string" ? body.token : "";
		const sdp = typeof body?.sdp === "string" ? body.sdp : "";
		if (!sessionId || !isRealtimeRelaySecret(token) || liveSdpOfferError(sdp)) return fail(400, "live_webrtc_request_invalid");
		if (this.session || await this.state.storage.get<string>(STORAGE_SESSION_ID)) return fail(409, "realtime_relay_already_connected");
		try {
			this.session = await claimRealtimeSessionForRelay({ sessionId, token });
		} catch (error) {
			const message = error instanceof Error ? error.message : String((error as { message?: unknown })?.message ?? error);
			const status = /realtime_session_not_found|realtime_relay_forbidden/.test(message) ? 401
				: /realtime_relay_already_connected|realtime_relay_claim_empty/.test(message) ? 409
				: /realtime_session_expired/.test(message) ? 410 : 502;
			return fail(status, status === 502 ? "realtime_session_claim_failed" : message.match(/realtime_[a-z_]+/)?.[0] ?? "realtime_session_claim_failed");
		}
		this.webrtc = true;
		this.startClock();
		await this.state.storage.put({
			[STORAGE_SESSION_ID]: this.session.session_id,
			[STORAGE_PROVIDER_STATE]: this.providerState,
			[STORAGE_CLAIMED_AT]: this.claimedAtMs,
			[STORAGE_DEADLINE]: this.deadlineMs,
			[STORAGE_LIVE_TRANSPORT]: "webrtc",
		});
		const key = resolveOpenAIKey();
		let createBody: ReturnType<typeof liveWebRTCCreateBody>;
		try {
			if (!this.isLive) throw new Error("live_model_not_supported");
			if (!key) throw new Error("openai_key_missing");
			const instructions = metadataRecord(this.session).instructions;
			createBody = liveWebRTCCreateBody({ config: liveConfig(this.session.metadata), voice: this.session.voice ?? "marin",
				instructions: typeof instructions === "string" ? instructions : undefined, model: this.session.model_id, standby: body?.standby, sdp });
		} catch (error) {
			console.error("live_webrtc_config_failed", { sessionId, error: error instanceof Error ? error.message : String(error) });
			await this.settle("cancelled", "live_webrtc_config_failed");
			return fail(502, "realtime_provider_not_configured");
		}
		// As on the WebSocket path, a start that may have reached OpenAI must keep the hold.
		this.usage.live_started = true;
		await this.checkpointUsage(true);
		let response: Response | null = null;
		let payload: unknown = null;
		try {
			response = await fetch(LIVE_SESSIONS_URL, {
				method: "POST",
				headers: { ...await openAIRealtimeHeaders(key, this.session) as Record<string, string>, "Content-Type": "application/json" },
				body: JSON.stringify(createBody),
				signal: AbortSignal.timeout(LIVE_WEBRTC_CREATE_TIMEOUT_MS),
			});
			payload = await response.json().catch(() => null);
		} catch (error) {
			console.error("live_webrtc_create_failed", { sessionId, error: error instanceof Error ? error.message : String(error) });
		}
		const created = response?.ok ? parseLiveWebRTCCreateResponse(payload) : null;
		if (!created) {
			const createdId = (payload as { session?: { id?: unknown } } | null)?.session?.id;
			if (response?.ok && typeof createdId === "string" && /^[\w-]{1,128}$/.test(createdId)) {
				// Created but unusable: end it at once; whatever it billed goes to review.
				this.liveSessionId = createdId;
				await this.hangupLive();
				await this.markBillingUnresolved("live_webrtc_create_response_invalid");
				return fail(502, "live_webrtc_create_failed");
			}
			// OpenAI created nothing (or never answered), so nothing is billed.
			this.usage.live_started = false;
			await this.checkpointUsage(true);
			await this.settle("cancelled", "live_webrtc_create_failed");
			const providerMessage = (payload as { error?: { message?: unknown } } | null)?.error?.message;
			if (response && response.status >= 400 && response.status < 500 && response.status !== 401 && response.status !== 403) {
				return fail(400, "live_webrtc_offer_rejected", typeof providerMessage === "string" ? providerMessage.slice(0, 300) : undefined);
			}
			return fail(502, "live_webrtc_create_failed");
		}
		this.liveSessionId = created.liveSessionId;
		this.providerSetupComplete = true;
		// The call starts now: the first attach must land inside the replay window too.
		this.liveSidebandSeenMs = this.liveSidebandSeenPersistedMs = Date.now();
		await this.state.storage.put({ [STORAGE_LIVE_SESSION_ID]: created.liveSessionId, [STORAGE_USAGE]: this.usage,
			[STORAGE_LIVE_SIDEBAND_SEEN]: this.liveSidebandSeenMs });
		try {
			this.session = await markRealtimeSessionConnected({
				auth: authForSession(this.session, `live_webrtc_started:${this.session.session_id}`), sessionId: this.session.session_id,
				providerSessionId: created.liveSessionId, expiresAt: new Date(this.deadlineMs).toISOString(),
			});
		} catch (error) {
			console.error("live_webrtc_persist_failed", { sessionId, error });
			await this.hangupLive();
			await this.markBillingUnresolved("live_webrtc_persist_failed");
			return fail(502, "live_webrtc_create_failed");
		}
		await this.scheduleWebRTCAlarm();
		// Attached in the background, inside the sideband's 3 s replay; the answer goes back now.
		this.state.waitUntil(this.ensureSideband());
		this.scheduleDurationWarnings();
		this.schedulePolicyRecheck();
		return Response.json({ sdp: created.sdp, session: this.session }, { status: 201 });
	}

	/** POST /v1/live/sessions/{id}/close for a WebRTC call: the same close as a client session.end. */
	private async closeLiveWebRTC(sessionId: string): Promise<Response> {
		const stored = await this.state.storage.get<string>(STORAGE_SESSION_ID);
		if (!stored || stored !== sessionId || await this.liveBillingDone()) return Response.json({ error: "realtime_session_not_active" }, { status: 409 });
		await this.restoreStateIfEvicted(sessionId);
		if (!this.webrtc) return Response.json({ error: "live_webrtc_session_required" }, { status: 409 });
		if (!this.settled && !this.settling && !this.end) {
			this.end = { reason: "client_requested", initiatedBy: "client" };
			this.queueUpstreamEvent(() => this.requestLiveClose("completed", "client_requested_end"));
			await this.upstreamEvents;
		}
		return Response.json({ status: this.settled ? "ended" : "ending" }, { status: 202 });
	}

	/** Phaseo's own events for a WebRTC call, which cannot travel on OpenAI's data channel. */
	private async liveWebRTCStatus(sessionId: string): Promise<Response> {
		const stored = await this.state.storage.get<string>(STORAGE_SESSION_ID);
		if (!stored || stored !== sessionId || await this.liveBillingDone()) return Response.json({ active: false });
		await this.restoreStateIfEvicted(sessionId);
		return Response.json({
			active: !this.settled,
			standby: this.liveStandby,
			sideband: this.upstream?.readyState === WebSocket.OPEN ? "attached" : "reattaching",
			warnings: this.liveWarnings,
		});
	}

	/** One sideband attach (or reattach) in flight at a time; resolves true once attached. */
	private ensureSideband(): Promise<boolean> {
		if (this.upstream?.readyState === WebSocket.OPEN) return Promise.resolve(true);
		this.sidebandAttach ??= this.reattachSideband().finally(() => { this.sidebandAttach = null; });
		return this.sidebandAttach;
	}

	private async reattachSideband(): Promise<boolean> {
		const startedAt = Date.now();
		for (const delay of LIVE_SIDEBAND_RETRY_MS) {
			if (this.settled || !this.liveSessionId) return false;
			if (delay) await new Promise((resolve) => setTimeout(resolve, Math.min(delay, Math.max(0, LIVE_SIDEBAND_REATTACH_BUDGET_MS - (Date.now() - startedAt)))));
			if (this.settled) return false;
			// Each attempt gets only what is left of the budget, so a stalled upgrade still ends in a hangup.
			const remaining = LIVE_SIDEBAND_REATTACH_BUDGET_MS - (Date.now() - startedAt);
			if (remaining <= 0) break;
			if (await this.attachSideband(remaining)) return true;
			if (Date.now() - startedAt >= LIVE_SIDEBAND_REATTACH_BUDGET_MS) break;
		}
		if (!this.settled) this.queueUpstreamEvent(() => this.endLiveWithoutSideband("live_sideband_lost"));
		return false;
	}

	private async attachSideband(timeoutMs = LIVE_SIDEBAND_REATTACH_BUDGET_MS): Promise<boolean> {
		if (!this.session || !this.liveSessionId) return false;
		const key = resolveOpenAIKey();
		if (!key) return false;
		let socket: WebSocket;
		try {
			socket = await connectWebSocket(liveSidebandUrl(this.liveSessionId), { headers: await openAIRealtimeHeaders(key, this.session) }, timeoutMs);
		} catch (error) {
			console.warn("live_sideband_attach_failed", { sessionId: this.session.session_id, error: error instanceof Error ? error.message : String(error) });
			return false;
		}
		if (this.settled) {
			try { socket.close(1000, "realtime_relay_settled"); } catch { /* already closed */ }
			return false;
		}
		await this.noteSidebandAttached();
		this.upstream = socket;
		socket.addEventListener("message", (event) => {
			this.queueUpstreamEvent(() => this.handleUpstreamMessage(event.data, socket));
		});
		const lost = () => this.queueUpstreamEvent(() => this.handleSidebandLost(socket));
		socket.addEventListener("close", lost);
		socket.addEventListener("error", lost);
		// A close requested while the sideband was down goes out now.
		if (this.liveClosing) this.sendUpstream({ type: "session.close" });
		return true;
	}

	/** The sideband dropped (network or a relay deploy); the call itself goes on in the browser. */
	private async handleSidebandLost(socket: WebSocket) {
		if (socket !== this.upstream || this.settled) return;
		this.upstream = null;
		console.warn("live_sideband_lost", { sessionId: this.session?.session_id });
		// The gap to the next attach counts from here.
		await this.noteSidebandSeen(true);
		this.state.waitUntil(this.ensureSideband());
	}

	/** Records that the sideband is (or just was) attached; persisted at most every 500 ms. */
	private async noteSidebandSeen(force = false) {
		if (!this.webrtc) return;
		const now = Date.now();
		this.liveSidebandSeenMs = now;
		if (!force && now - this.liveSidebandSeenPersistedMs < LIVE_SIDEBAND_SEEN_PERSIST_MS) return;
		this.liveSidebandSeenPersistedMs = now;
		await this.state.storage.put(STORAGE_LIVE_SIDEBAND_SEEN, now);
	}

	/**
	 * An attach replays only the 3 s before it. After a longer gap (a slow reattach or a relay
	 * restart) events may be missing, a whole delegated response among them, so the bill goes
	 * to review instead of settling from what was seen. Voice seconds come from session.closed
	 * and are complete either way.
	 */
	private async noteSidebandAttached() {
		const lastSeen = this.liveSidebandSeenMs || ((await this.state.storage.get<number>(STORAGE_LIVE_SIDEBAND_SEEN)) ?? 0);
		const gapMs = lastSeen > 0 ? Date.now() - lastSeen : 0;
		if (gapMs > LIVE_SIDEBAND_REPLAY_SAFE_MS && !this.usage.live_final) {
			this.usage.live_sideband_gap_ms = Math.max(toNumber(this.usage.live_sideband_gap_ms), gapMs);
			console.warn("live_sideband_continuity_gap", { sessionId: this.session?.session_id, gapMs });
			await this.checkpointUsage(true);
		}
		await this.noteSidebandSeen(true);
	}

	/** The sideband can't be reattached: hang up so nothing runs unbilled, then settle or review. */
	private async endLiveWithoutSideband(reason: string) {
		if (this.settled || this.settling || this.upstream?.readyState === WebSocket.OPEN) return;
		this.noteEnd(reason);
		await this.hangupLive();
		if (this.liveUsageComplete()) {
			const pending = await this.state.storage.get<PendingSettlement>(STORAGE_PENDING_SETTLEMENT);
			await this.settle(pending?.status ?? "completed", pending?.reason ?? reason);
			return;
		}
		await this.markBillingUnresolved(reason);
	}

	/**
	 * REST hangup: ends the OpenAI session without a socket. Safe to repeat. Only a 2xx, or a
	 * 404/409/410 for a session that is already gone, confirms it; anything else (429, 5xx, a
	 * timeout, a network error) leaves a retry in storage for the alarm, with backoff, so a
	 * still-running billable call is never abandoned.
	 */
	private async hangupLive(): Promise<boolean> {
		if (this.liveHangupDone) return true;
		if (!this.liveSessionId) return false;
		const key = resolveOpenAIKey();
		let status = "openai_key_missing";
		if (key) {
			try {
				const response = await fetch(liveHangupUrl(this.liveSessionId), {
					method: "POST",
					headers: this.session ? await openAIRealtimeHeaders(key, this.session) : { Authorization: `Bearer ${key}` },
					signal: AbortSignal.timeout(LIVE_HANGUP_TIMEOUT_MS),
				});
				status = String(response.status);
				this.liveHangupDone = response.ok || response.status === 404 || response.status === 409 || response.status === 410;
				if (!response.ok) console.warn("live_webrtc_hangup_status", { sessionId: this.session?.session_id, status: response.status });
			} catch (error) {
				status = error instanceof Error && (error.name === "TimeoutError" || error.name === "AbortError") ? "timeout" : "network_error";
				console.error("live_webrtc_hangup_failed", { sessionId: this.session?.session_id, error: error instanceof Error ? error.message : String(error) });
			}
		}
		if (this.liveHangupDone) {
			if (this.liveHangup) {
				this.liveHangup = null;
				await this.state.storage.delete(STORAGE_LIVE_HANGUP);
			}
			return true;
		}
		const attempts = (this.liveHangup?.attempts ?? 0) + 1;
		this.liveHangup = {
			attempts,
			next_at_ms: Date.now() + LIVE_HANGUP_RETRY_MS[Math.min(attempts - 1, LIVE_HANGUP_RETRY_MS.length - 1)],
			last_status: status,
			...(this.liveHangup?.billing_done ? { billing_done: true } : {}),
		};
		await this.state.storage.put(STORAGE_LIVE_HANGUP, this.liveHangup);
		return false;
	}

	/** Whether billing is recorded and only an unconfirmed hangup is left here. */
	private async liveBillingDone(): Promise<boolean> {
		const hangup = this.liveHangup ?? (await this.state.storage.get<LiveHangupState>(STORAGE_LIVE_HANGUP)) ?? null;
		return hangup?.billing_done === true;
	}

	/**
	 * Clears this object once the bill is recorded (settled or under review). A WebRTC call whose
	 * hangup OpenAI hasn't confirmed keeps just enough to retry it from the alarm.
	 */
	private async clearStorageAfterBilling() {
		const hangup = this.webrtc && !this.liveHangupDone && !this.usage.live_final && this.liveSessionId && this.session
			? this.liveHangup : null;
		await this.state.storage.deleteAll();
		if (!hangup) {
			await this.state.storage.deleteAlarm();
			return;
		}
		this.liveHangup = { ...hangup, billing_done: true };
		await this.state.storage.put({
			[STORAGE_SESSION_ID]: this.session!.session_id,
			[STORAGE_LIVE_TRANSPORT]: "webrtc",
			[STORAGE_LIVE_SESSION_ID]: this.liveSessionId!,
			[STORAGE_DEADLINE]: this.deadlineMs,
			[STORAGE_LIVE_HANGUP]: this.liveHangup,
		});
		await this.state.storage.setAlarm(Math.max(Date.now(), this.liveHangup.next_at_ms));
	}

	/** The alarm after billing: retry the hangup until OpenAI confirms it. */
	private async retryLiveHangup(state: LiveHangupState) {
		this.settled = true;
		this.webrtc = true;
		this.liveHangup = state;
		this.liveSessionId ??= (await this.state.storage.get<string>(STORAGE_LIVE_SESSION_ID)) ?? null;
		this.deadlineMs = (await this.state.storage.get<number>(STORAGE_DEADLINE)) ?? this.deadlineMs;
		if (Date.now() < state.next_at_ms) {
			await this.state.storage.setAlarm(state.next_at_ms);
			return;
		}
		const done = await this.hangupLive();
		const abandoned = !done && this.deadlineMs > 0 && Date.now() > this.deadlineMs + LIVE_HANGUP_GIVE_UP_AFTER_DEADLINE_MS;
		if (done || abandoned) {
			// Past OpenAI's own duration cap the session is over whatever the hangup says.
			if (abandoned) console.error("live_webrtc_hangup_abandoned", { liveSessionId: this.liveSessionId, attempts: this.liveHangup?.attempts });
			await this.state.storage.deleteAll();
			await this.state.storage.deleteAlarm();
			return;
		}
		await this.state.storage.setAlarm(this.liveHangup!.next_at_ms);
	}

	private liveUsageComplete(): boolean {
		return this.usage.live_final === true && !this.usage.live_pending_responses?.length
			&& !this.usage.live_tool_calls?.some((call) => !call.done);
	}

	/**
	 * Next heartbeat: the duration cap, a final-usage deadline or a hangup retry if sooner. Once
	 * the call is ending, the (passed) duration cap no longer counts, so alarms stay spaced.
	 */
	private async scheduleWebRTCAlarm() {
		const now = Date.now();
		const ending = this.liveClosing || this.settling || this.end != null;
		const deadlines = [ending ? 0 : this.deadlineMs, this.liveDrainDeadlineMs, this.liveHangup?.next_at_ms ?? 0].filter((value) => value > 0);
		await this.state.storage.setAlarm(Math.max(now, Math.min(now + LIVE_WEBRTC_HEARTBEAT_MS, ...deadlines)));
	}

	private async webrtcAlarm(sessionId: string) {
		const hangup = this.liveHangup ?? (await this.state.storage.get<LiveHangupState>(STORAGE_LIVE_HANGUP)) ?? null;
		if (hangup?.billing_done) {
			await this.retryLiveHangup(hangup);
			return;
		}
		await this.restoreStateIfEvicted(sessionId);
		if (this.settled) return;
		if (this.liveHangup && !this.liveHangupDone && Date.now() >= this.liveHangup.next_at_ms) await this.hangupLive();
		if (this.upstream?.readyState === WebSocket.OPEN) await this.noteSidebandSeen();
		const pending = this.pendingSettlement ?? (await this.state.storage.get<PendingSettlement>(STORAGE_PENDING_SETTLEMENT)) ?? null;
		const now = Date.now();
		if (pending?.phase === "settle") {
			// A settlement retry: the call is already over.
			await this.settle(pending.status, pending.reason);
			return;
		}
		if (pending && this.liveDrainDeadlineMs > 0 && now >= this.liveDrainDeadlineMs) {
			this.queueUpstreamEvent(async () => { await this.hangupLive(); await this.settle(pending.status, "live_final_usage_timeout"); });
			await this.upstreamEvents;
			return;
		}
		if (!pending && !this.liveClosing && !this.end) {
			if (this.deadlineMs > 0 && now >= this.deadlineMs) {
				await this.forceAuthoritativeUsage("expired", "realtime_max_duration");
			} else {
				this.warnDurationApproaching(now);
				// A quiet call still gets its key, workspace, funds and holds rechecked.
				if (now - this.lastUsagePersistAt >= RELAY_POLICY_RECHECK_INTERVAL_MS) {
					await this.persistUsage().catch((error) => console.error("realtime_relay_policy_recheck_failed", error));
				}
			}
		}
		if (this.settled) return;
		if (this.upstream?.readyState !== WebSocket.OPEN) this.state.waitUntil(this.ensureSideband());
		await this.scheduleWebRTCAlarm();
	}

	/** max_duration_approaching from the heartbeat, so it survives a relay restart. */
	private warnDurationApproaching(now: number) {
		if (this.deadlineMs <= 0) return;
		for (const seconds of REALTIME_DURATION_WARNING_SECONDS) {
			const remaining = this.deadlineMs - now;
			if (remaining > seconds * 1000 || remaining <= 0) continue;
			this.warnOnce("max_duration_approaching", String(seconds),
				"The call reaches the provider's maximum session length soon and will then end.",
				{ seconds_remaining: Math.max(0, Math.round(remaining / 1000)), expires_at: new Date(this.deadlineMs).toISOString() });
		}
	}

	/** session.warning goes to the client socket, and for WebRTC calls to the status endpoint. */
	private emitWarning(event: ReturnType<typeof buildSessionWarningEvent>) {
		this.sendClient(event);
		if (!this.webrtc) return;
		this.liveWarnings = [...this.liveWarnings, { ...event, at: new Date().toISOString() }].slice(-LIVE_MAX_WARNINGS);
		this.state.waitUntil(this.state.storage.put(STORAGE_LIVE_WARNINGS, { warnings: this.liveWarnings, sent: [...this.warningsSent] }));
	}

	/** The provider's session cap starts when the relay claims the session. */
	private startClock() {
		if (!this.session) return;
		this.claimedAtMs = Date.now();
		this.deadlineMs = this.claimedAtMs
			+ realtimeMaxDurationSeconds(providerFromSession(this.session), this.session.model_id) * 1000;
	}

	private async connectProvider() {
		if (!this.session) throw new Error("realtime_relay_session_missing");
		const provider = providerFromSession(this.session);
		const model = this.session.provider_model_id ?? this.session.model_id.split("/").pop() ?? this.session.model_id;
		const voice = this.session.voice ?? undefined;
		const instructions =
			typeof metadataRecord(this.session).instructions === "string"
				? String(metadataRecord(this.session).instructions)
				: undefined;

		if (provider === "openai") {
			const key = await realtimeProviderKey(this.session, resolveOpenAIKey);
			if (!key) throw new Error("openai_key_missing");
			if (this.isLive) {
				const start = liveStartEvent(liveConfig(this.session.metadata), voice ?? "marin", instructions, this.session.model_id);
				this.upstream = await connectWebSocket("wss://api.openai.com/v1/live/sessions",
					{ headers: await openAIRealtimeHeaders(key, this.session) });
				if (this.settled || this.clientGoneHandled) { this.closeUpstream("client_gone_before_live_start"); return; }
				this.attachUpstream();
				if (this.compatibility) {
					this.pendingLiveStart = start;
					return;
				}
				// Once start is sent, missing final usage must retain the hold, even if setup times out.
				this.usage.live_started = true;
				await this.checkpointUsage(true);
				if (this.clientGoneHandled || this.liveClosing || this.settled) {
					// The startup command has not been sent, so this connection cannot have billed Live usage.
					this.usage.live_started = false;
					await this.checkpointUsage(true);
					this.closeUpstream("client_gone_before_live_start");
					await this.settle("cancelled", "client_gone_before_live_start");
					return;
				}
				this.sendUpstream(start);
				return;
			}
			this.upstream = await connectWebSocket(
				`wss://api.openai.com/v1/realtime?model=${encodeURIComponent(model)}`,
				{ headers: await openAIRealtimeHeaders(key, this.session) },
			);
			this.attachUpstream();
			this.sendUpstream({
				type: "session.update",
				session: {
					type: "realtime",
					instructions,
					output_modalities: ["audio"],
					audio: {
						input: {
							format: { type: "audio/pcm", rate: OPENAI_INPUT_SAMPLE_RATE },
							turn_detection: { type: "server_vad" },
						},
						output: {
							format: { type: "audio/pcm", rate: OPENAI_INPUT_SAMPLE_RATE },
							voice,
						},
					},
				},
			});
			return;
		}

		if (provider === "google-ai-studio") {
			this.upstream = await this.openGoogleSocket(null);
			return;
		}

		if (provider === ELEVENLABS_PROVIDER) {
			// Header auth from the relay: the key never reaches the client, and
			// minting a client secret would only add a round trip here.
			const key = await realtimeProviderKey(this.session, resolveElevenLabsKey);
			if (!key) throw new Error("elevenlabs_key_missing");
			this.upstream = await connectWebSocket(elevenLabsRealtimeUrl(model), { headers: { "xi-api-key": key } });
			// ElevenLabs bills connected minutes pro rata from here.
			if (!this.usage.provider_connected_at_ms) this.usage.provider_connected_at_ms = Date.now();
			delete this.usage.provider_closed_at_ms;
			await this.checkpointUsage(true);
			this.attachUpstream();
			this.elevenLabsModel = model;
			this.sendUpstream(buildElevenLabsSessionUpdate({
				model,
				voice,
				instructions,
				maxDurationSeconds: ELEVENLABS_REALTIME_MAX_DURATION_SECONDS + ELEVENLABS_MAX_DURATION_MARGIN_SECONDS,
			}));
			return;
		}

		if (provider === ELEVENLABS_SCRIBE_REALTIME_PROVIDER) {
			// ElevenLabs fixes the settings in the socket URL and closes a socket that
			// gets no audio for 15 s, so the socket opens at the client's first audio
			// chunk, after any session.update. Until then the relay is ready on its own.
			if (this.compatibility) {
				this.scribeSettings = (metadataRecord(this.session).scribe_settings ?? {}) as ElevenLabsScribeSettings;
				if (!await this.openScribeSocket()) throw new Error("realtime_provider_connection_failed");
			} else if (!resolveElevenLabsKey()) throw new Error("elevenlabs_key_missing");
			this.providerSetupComplete = true;
			return;
		}

		if (provider === MISTRAL_REALTIME_PROVIDER) {
			// Header auth from the relay. Audio is only accepted after Mistral's
			// session.created, so wait for it before the client hears relay.connected.
			const key = resolveMistralRealtimeKey();
			if (!key) throw new Error("mistral_key_missing");
			this.upstream = await connectWebSocket(mistralRealtimeUrl(model), { headers: { Authorization: `Bearer ${key}` } });
			const ready = new Promise<boolean>((resolve) => {
				const timer = setTimeout(() => resolve(false), MISTRAL_REALTIME_SETUP_TIMEOUT_MS);
				this.mistralSetupWaiter = (ok) => { clearTimeout(timer); resolve(ok); };
			});
			this.attachUpstream();
			const setUp = await ready;
			this.mistralSetupWaiter = null;
			if (!setUp && !this.providerSetupComplete) throw new Error("mistral_setup_timeout");
			return;
		}

		if (provider === "azure" || provider === "alibaba-cloud") {
			const key = await realtimeProviderKey(this.session, () => provider === "azure"
				? this.env.AZURE_VOICE_API_KEY ?? ""
				: this.env.ALIBABA_CLOUD_API_KEY || this.env.DASHSCOPE_API_KEY || "");
			const connection = voiceConnection(provider, model, key, this.env);
			this.upstream = await connectWebSocket(connection.url, { headers: connection.headers }, 10_000);
			this.attachUpstream();
			this.sendUpstream(voiceSession(provider, voice, instructions, model));
			return;
		}
		if (provider !== "spacex-ai" && provider !== "x-ai") throw new Error("unsupported_realtime_provider");
		const key = await realtimeProviderKey(this.session, resolveXAIKey);
		if (!key) throw new Error("xai_key_missing");
		this.upstream = await connectWebSocket(
			`wss://api.x.ai/v1/realtime?model=${encodeURIComponent(model)}`,
			{ headers: { Authorization: `Bearer ${key}` } },
		);
		// Server VAD sessions are billed for connected duration from this point.
		if (!this.usage.provider_connected_at_ms) this.usage.provider_connected_at_ms = Date.now();
		delete this.usage.provider_closed_at_ms;
		await this.checkpointUsage(true);
		this.attachUpstream();
		this.sendUpstream({
			type: "session.update",
			session: {
				voice: voice ?? "eve",
				instructions,
				turn_detection: { type: "server_vad" },
				audio: {
					input: { format: { type: "audio/pcm", rate: XAI_INPUT_SAMPLE_RATE } },
					output: { format: { type: "audio/pcm", rate: XAI_OUTPUT_SAMPLE_RATE } },
				},
			},
		});
	}

	/**
	 * Opens a Google Live connection and sends setup, asking for resumption
	 * handles (handle null) or resuming from one.
	 */
	private async openGoogleSocket(handle: string | null): Promise<WebSocket> {
		if (!this.session) throw new Error("realtime_relay_session_missing");
		const key = await realtimeProviderKey(this.session, resolveGoogleKey);
		if (!key) throw new Error("google_ai_studio_key_missing");
		const metadata = metadataRecord(this.session);
		const thinkingLevel = metadata.thinking_level;
		const socket = await connectWebSocket(`${GOOGLE_LIVE_URL}?key=${encodeURIComponent(key)}`);
		// Owned before any event can arrive, so close and error handlers recognise it.
		if (handle === null) this.upstream = socket;
		else this.resumeSocket = socket;
		this.attachUpstream(socket);
		const setup = buildGoogleBidiGenerateContentSetup({
				model: this.session.provider_model_id ?? this.session.model_id.split("/").pop() ?? this.session.model_id,
				voice: this.session.voice ?? undefined,
				instructions: typeof metadata.instructions === "string" ? metadata.instructions : undefined,
				thinkingLevel: isGoogleLiveThinkingLevel(thinkingLevel) ? thinkingLevel : null,
				translation: normalizeGoogleLiveTranslation(metadata.translation),
				resumptionHandle: handle,
			});
		if (this.compatibility && handle === null) {
			this.googleSetup = setup;
			this.sendClient({ type: "session.created", event_id: crypto.randomUUID(),
				session: { id: this.session.session_id, type: "realtime", model: this.session.model_id } });
		} else {
			socket.send(JSON.stringify({ setup: this.compatibility ? this.googleEvents.setup(setup) : setup }));
		}
		return socket;
	}

	private attachUpstream(upstream: WebSocket | null = this.upstream) {
		if (!upstream) return;
		upstream.addEventListener("message", (event) => {
			this.queueUpstreamEvent(() => this.handleUpstreamMessage(event.data, upstream));
		});
		upstream.addEventListener("close", (event) => {
			// A Mistral or Scribe socket that closes during setup ends the wait at once.
			if (upstream === this.upstream) {
				this.mistralSetupWaiter?.(false);
				this.scribeSetupWaiter?.(false);
			}
			this.queueUpstreamEvent(() => this.handleUpstreamClose(event, upstream));
		});
		upstream.addEventListener("error", () => {
			if (upstream === this.resumeSocket) {
				this.queueUpstreamEvent(() => this.failGoogleResume("provider_socket_error"));
				return;
			}
			// A replaced connection no longer matters; during a switch the close
			// that follows decides what happens.
			if (upstream !== this.upstream || this.googleResuming) return;
			this.sendClient({
				type: "relay.upstream_error",
				provider: this.session?.provider,
			});
			this.closeUpstream("realtime_provider_socket_error");
			this.queueUpstreamEvent(async () => { await this.settle("failed", "provider_socket_error"); });
		});
	}

	private queueUpstreamEvent(handle: () => Promise<void>) {
		// A close must not settle while the preceding usage event is still being persisted.
		this.upstreamEvents = this.upstreamEvents.then(handle).catch(async (error) => {
			console.error("realtime_provider_event_failed", { sessionId: this.session?.session_id, error });
			if (this.isLive) {
				this.usage.live_billing_error = "provider_event_processing_failed";
				await this.checkpointUsage(true);
			}
			await this.settle("failed", "provider_event_processing_failed");
		});
		this.state.waitUntil(this.upstreamEvents);
	}

	private async handleUpstreamClose(event: CloseEvent, socket?: WebSocket) {
		if (this.settled) return;
		if (socket && socket === this.resumeSocket) {
			await this.failGoogleResume(`provider_socket_closed_${event.code ?? "unknown"}`);
			return;
		}
		// A connection the relay already replaced with a resumed one.
		if (socket && this.upstream !== socket) return;
		const provider = this.session ? providerFromSession(this.session) : null;
		const googleClosedBeforeSetup =
			provider === "google-ai-studio" && !this.providerSetupComplete;
		const closedBeforeReady = !this.providerEventSeen || googleClosedBeforeSetup;
		const reason = closedBeforeReady
			? "provider_socket_closed_before_setup"
			: "provider_socket_closed";
		// Google closes idle sessions with 1008 and sessions past their limit after goAway.
		if (!this.end && typeof event.code === "number") this.providerCloseCode = event.code;
		if (provider === "google-ai-studio" && !closedBeforeReady && this.googleGoAwayAt > 0
			&& !this.pendingSettlement && !this.end && !this.settling) {
			// Google closed the connection it announced with goAway before the relay
			// could switch (a turn was still running). Nothing more can arrive on it,
			// so its unfinished turn is billed from metered audio, then the call resumes.
			this.upstream = null;
			this.applyPendingEstimate("google_resumption_interrupted_turn");
			await this.checkpointUsage(true);
			if (this.googleResuming) return;
			if (this.googleResumeHandle && this.googleResumeAttempts < GOOGLE_RESUME_MAX_ATTEMPTS) {
				this.resumeTask = this.startGoogleResume();
				return;
			}
		}
		this.sendClient({
			type: "relay.upstream_closed",
			provider: this.session?.provider,
			code: event.code,
			reason: event.reason,
			wasClean: event.wasClean,
			phase: closedBeforeReady ? "setup" : "session",
		});
		this.upstream = null;
		this.markProviderClosed();
		this.sendScribeDone();
		if (this.pendingSettlement) {
			// Already ending: the provider closing first means no more usage will arrive.
			await this.settle(this.pendingSettlementStatus(this.pendingSettlement), this.pendingSettlement.reason);
			return;
		}
		// An interrupted turn is settled from confirmed usage plus a metered estimate.
		await this.settle(
			closedBeforeReady || !this.providerCompletedResponseSeen
				? "failed"
				: this.budgetClosing
					? "expired"
					: "completed",
			this.budgetClosing && !closedBeforeReady
				? "realtime_budget_closed_provider_socket"
				: reason,
		);
	}

	// A commit must not pass an append while the latter checkpoints usage.
	private queueClientFrame(raw: unknown): Promise<void> {
		if (typeof raw !== "string" || raw.length > RELAY_MAX_MESSAGE_BYTES || this.queuedFrames >= 32) {
			return this.rejectAudio("realtime_client_backpressure");
		}
		this.queuedFrames++;
		this.clientQueue = this.clientQueue.then(async () => {
			try {
				if (!this.settled && !this.clientGoneHandled) await this.handleClientMessage(raw);
			} catch {
				await this.settle("failed", "realtime_client_event_failed");
			} finally {
				this.queuedFrames--;
			}
		});
		return this.clientQueue;
	}

	private async handleClientMessage(raw: unknown) {
		const text = await parseMessageData(raw);
		if (!text || new TextEncoder().encode(text).byteLength > RELAY_MAX_MESSAGE_BYTES) {
			await this.rejectAudio("realtime_audio_message_too_large");
			return;
		}
		let message = parseJson(text) as ClientAudioMessage | null;
		this.lastActivityAt = Date.now();
		const type = message?.type as string | undefined;
		// client.close is the playground's older name for ending a GPT Live call.
		if (type === "session.end" || (this.isLive && (type === "client.close" || (this.compatibility && type === "session.close")))) {
			await this.handleClientEnd(message as unknown as ClientEndMessage);
			return;
		}
		if (this.compatibility && this.isLive && (this.pendingLiveStart || type === "session.start")) {
			const start = this.pendingLiveStart;
			const parsed = liveSocketStart.safeParse(message);
			const settings = parsed.success ? parsed.data.session : null;
			const backend = settings?.delegation?.responses;
			if (!start || !settings || (settings.model && settings.model !== start.session.model)
				|| (backend?.model && backend.model !== start.session.delegation.responses.model)) {
				this.sendClient({ type: "error", error: { code: "invalid_session", message: "Expected session.start matching the authorized models" } });
				return;
			}
			this.pendingLiveStart = undefined;
			this.usage.live_started = true;
			await this.checkpointUsage(true);
			if (this.clientGoneHandled || this.liveClosing || this.settled) return;
			this.sendUpstream({ type: "session.start", session: { ...start.session,
				instructions: settings.instructions ?? start.session.instructions,
				audio: { ...start.session.audio, output: settings.audio?.output ?? start.session.audio.output },
				delegation: { type: "responses", responses: { ...start.session.delegation.responses, ...backend } },
			} });
			return;
		}
		if (this.isLive && (type === "response.item.create" || type === "response.create")) {
			this.forwardLiveToolEvent(message as unknown as Record<string, unknown>);
			return;
		}
		const provider = this.session ? providerFromSession(this.session) : null;
		if (this.compatibility && provider === "google-ai-studio") {
			const reject = (code: string) => this.sendClient({ type: "error", event_id: crypto.randomUUID(),
				error: { type: "invalid_request_error", code, message: code, retryable: false } });
			if (this.googleSetup) {
				const failure = this.googleEvents.configure(type === "session.update" ? message : undefined);
				if (failure) return reject(failure);
				const setup = this.googleEvents.setup(this.googleSetup);
				this.googleSetup = undefined;
				// Hold subsequent frames in the bounded client queue until setupComplete.
				const ready = await new Promise<boolean>(resolve => {
					const timeout = setTimeout(() => resolve(false), 10_000);
					this.googleReady = ok => { clearTimeout(timeout); resolve(ok); };
					this.sendUpstream({ setup });
				});
				this.googleReady = undefined;
				if (!ready) {
					if (!this.settled) await this.settle("failed", "provider_session_setup_failed");
					return;
				}
				if (type === "session.update") return;
			}
			if (type === "session.update") return reject("session_already_configured");
			if (type !== "input_audio_buffer.append") {
				if (!this.acceptingAudio || this.googleResuming || this.upstream?.readyState !== WebSocket.OPEN
					|| this.upstream.bufferedAmount > RELAY_MAX_BUFFERED_BYTES) return reject("relay_unavailable");
				const commands = this.googleEvents.control(message);
				if (!commands) return reject("unsupported_event");
				for (const command of commands) this.sendUpstream(command);
				return;
			}
		}
		let commitScribe = false;
		if (this.compatibility && this.isScribe) {
			const chunk = message as unknown as Record<string, unknown> | null;
			if (chunk?.message_type !== "input_audio_chunk" || typeof chunk.audio_base_64 !== "string"
				|| (chunk.sample_rate != null && chunk.sample_rate !== 16000)) {
				this.sendClient({ message_type: "input_error", error: "Expected 16 kHz input_audio_chunk" });
				return;
			}
			commitScribe = chunk.commit === true;
			if (!chunk.audio_base_64 && commitScribe) return this.handleScribeClientEvent({}, "input_audio.commit");
			message = { type: "client.audio", audio: chunk.audio_base_64 };
		} else if (this.compatibility && this.isLive && type === "session.input_audio.append" && typeof message?.audio === "string") {
			message = { type: "client.audio", audio: message.audio };
		} else if (this.compatibility && provider) {
			if (type === "input_audio_buffer.append" && typeof message?.audio === "string" && message.audio) {
				if (!this.providerSetupComplete) {
					this.sendClient({ type: "error", event_id: crypto.randomUUID(), error: {
						type: "invalid_request_error", code: "session_not_ready", retryable: true,
						message: "Wait for session setup before streaming audio",
					} });
					return;
				}
				message = { type: "client.audio", audio: message.audio };
			} else {
				const control = text.length <= 65536 && realtimeControl(message, provider, this.session?.model_id);
				if (!control || !this.acceptingAudio || this.upstream?.readyState !== WebSocket.OPEN
					|| this.upstream.bufferedAmount > RELAY_MAX_BUFFERED_BYTES) {
					this.sendClient({ type: "error", event_id: crypto.randomUUID(), error: {
						type: "invalid_request_error", code: control ? "relay_unavailable" : "unsupported_event",
						retryable: !!control, message: control ? "Relay unavailable" : "Unsupported event or settings",
					} });
					return;
				}
				this.sendUpstream(control);
				return;
			}
		}
		if (provider === MISTRAL_REALTIME_PROVIDER && type === "session.update") {
			// Transcription settings only; the audio format stays what the relay meters.
			// Mistral fixes the settings at the first audio chunk and errors on later updates.
			const update = sanitizeMistralSessionUpdate(message as unknown as Record<string, unknown>, this.session?.provider_model_id);
			if (update && this.acceptingAudio && this.providerSetupComplete && this.receivedAudioMs === 0) this.sendUpstream(update);
			else this.sendClient({ type: "relay.client_event_rejected", event_type: type, reason: "realtime_session_update_not_accepted" });
			return;
		}
		if (provider === ELEVENLABS_SCRIBE_REALTIME_PROVIDER && (type === "session.update" || type === "input_audio.commit")) {
			this.handleScribeClientEvent(message as unknown as Record<string, unknown>, type);
			return;
		}
		if (!message || message.type !== "client.audio" || !message.audio) return;
		if (!provider || !this.acceptingAudio || !this.providerSetupComplete) return;
		if (!this.audioStartedAt) this.audioStartedAt = Date.now();
		const validated = validateRealtimeAudioIngress({
			base64: message.audio,
			sampleRate: inputSampleRate(provider),
			g711: this.g711Input,
			currentInputMs: this.receivedAudioMs,
			elapsedMs: Date.now() - this.audioStartedAt,
		});
		if ("reason" in validated) {
			await this.rejectAudio(validated.reason);
			return;
		}
		// While Google's connection is being switched, or Scribe's is opening, audio is held, not rejected.
		const scribeOpening = provider === ELEVENLABS_SCRIBE_REALTIME_PROVIDER && !this.scribeReady;
		if (!this.googleResuming && !scribeOpening
			&& (this.upstream?.readyState !== WebSocket.OPEN || this.upstream.bufferedAmount > RELAY_MAX_BUFFERED_BYTES)) {
			await this.rejectAudio("realtime_upstream_backpressure");
			return;
		}
		if (scribeOpening && this.scribeHeldAudioMs + validated.durationMs > ELEVENLABS_SCRIBE_CONNECT_AUDIO_BUFFER_MS) {
			await this.rejectAudio("realtime_upstream_backpressure");
			return;
		}
		// Ingress limits include dropped silence; billable usage must not.
		this.receivedAudioMs += validated.durationMs;
		if (provider === ELEVENLABS_SCRIBE_REALTIME_PROVIDER) {
			await this.forwardScribeAudio(message.audio, validated.durationMs);
			if (commitScribe) this.handleScribeClientEvent({}, "input_audio.commit");
			return;
		}
		if (this.isLive) {
			this.resetIdleTimer();
			this.sendUpstream({ type: "session.input_audio.append", audio: message.audio });
			return;
		}
		if (provider === "google-ai-studio") {
			this.resetGoogleIdleWarning();
			// Compute activity from validated PCM, never the client-supplied rms.
			// Idle microphone silence does not create a provider VAD turn and
			// must not reopen pending billing after the last response. It is
			// still forwarded: it keeps Google's connection open (no input for
			// ~150 s closes it), and with TURN_INCLUDES_ONLY_ACTIVITY Google
			// leaves it out of every turn, so it is never tokenized or billed.
			const pcm = atob(message.audio);
			let squares = 0;
			for (let i = 0; i < pcm.length; i += 2) {
				const value = pcm.charCodeAt(i) | (pcm.charCodeAt(i + 1) << 8);
				const sample = (value >= 32768 ? value - 65536 : value) / 32768;
				squares += sample * sample;
			}
			const speech = Math.sqrt(squares / (pcm.length / 2)) >= GOOGLE_SPEECH_RMS_THRESHOLD;
			if (speech || (this.compatibility && this.googleEvents.manual)) {
				this.googleAudioActive = true;
				this.googleSilenceMs = 0;
			} else {
				this.googleSilenceMs += validated.durationMs;
				if (!this.googleAudioActive || this.googleSilenceMs >= GOOGLE_SILENCE_END_MS) {
					// Google's own VAD ends the turn from the forwarded silence.
					this.googleAudioActive = false;
					this.sendGoogleAudio(message.audio, validated.durationMs);
					this.maybeStartGoogleResume();
					return;
				}
			}
		}
		if (provider === "google-ai-studio" && this.googleResumeBufferFull(validated.durationMs)) {
			// Speech past the switch buffer never reaches Google, so it isn't metered as billable.
			this.usage.resume_dropped_audio_ms = toNumber(this.usage.resume_dropped_audio_ms) + validated.durationMs;
			return;
		}
		if (usesRealtimeTokenEvents(provider)) {
			// Raw microphone duration is diagnostic; OpenAI bills committed tokens.
			this.usage.received_audio_ms = this.receivedAudioMs;
		} else {
			this.usage = addDuration(this.usage, "input_audio_ms", validated.durationMs);
		}
		const pendingBefore = this.inputSinceLastResponse;
		if (!isRelayMeteredRealtimeProvider(provider)) {
			this.usage.pending_input_audio_ms = toNumber(this.usage.pending_input_audio_ms) + validated.durationMs;
		}
		// OpenAI only bills audio once the provider commits it and creates a
		// response, so pending input is marked from provider events instead.
		// Google speech (RMS gated above) can start a provider VAD turn.
		if (provider === "google-ai-studio") {
			this.inputSinceLastResponse = true;
			this.usage.input_audio_pending = true;
		}
		// Duration-billed providers charge while connected, and a quiet provider
		// sends nothing: forwarding audio is the evidence the connection was up.
		if (isDurationBilledRealtimeProvider(provider) && this.upstream?.readyState === WebSocket.OPEN
			&& this.usage.provider_connected_at_ms) {
			this.usage.provider_last_seen_ms = Date.now();
		}
		this.resetIdleTimer();
		await this.checkpointUsage(!pendingBefore && this.inputSinceLastResponse);
		void this.maybePersistUsage();
		if (provider === "google-ai-studio") {
			if (this.compatibility && this.googleEvents.startAudio()) this.sendUpstream({ realtimeInput: { activityStart: {} } });
			this.sendGoogleAudio(message.audio, validated.durationMs);
			return;
		}
		this.sendUpstream({
			type: provider === MISTRAL_REALTIME_PROVIDER ? "input_audio.append" : "input_audio_buffer.append",
			audio: message.audio,
		});
	}

	/**
	 * GPT Live function tools run on the client: it returns each result as a
	 * function_call_output for a call the backend made, then asks for the
	 * follow-up reply with response.create. Nothing else is accepted, so a
	 * client can only continue a tool turn; the reply's tokens are billed from
	 * the backend's usage like any other response.
	 */
	private forwardLiveToolEvent(message: Record<string, unknown>) {
		const reason = this.applyLiveToolEvent(message);
		if (reason) this.sendClient({ type: "relay.client_event_rejected", event_type: message.type, reason });
	}

	/**
	 * Checks one tool event (a function_call_output or the response.create after it) and sends it
	 * upstream: the relay's provider socket, or the sideband on a WebRTC call. Returns why it was
	 * refused, or null once sent.
	 */
	private applyLiveToolEvent(message: Record<string, unknown>): string | null {
		if (!this.acceptingAudio || !this.providerSetupComplete || this.liveClosing || this.end) {
			return "realtime_session_not_accepting_input";
		}
		const eventId = typeof message.event_id === "string" && /^[\w.:-]{1,64}$/.test(message.event_id) ? message.event_id : undefined;
		if (message.type === "response.item.create") {
			const item = message.item && typeof message.item === "object" ? message.item as Record<string, unknown> : {};
			const callId = getStringField(item, "call_id");
			if (item.type !== "function_call_output" || !callId || !this.usage.live_function_call_ids?.includes(callId)) {
				return "live_function_call_unknown";
			}
			if (this.liveAnsweredCalls.has(callId)) return "live_function_call_already_answered";
			const output = item.output;
			if (typeof output !== "string" || new TextEncoder().encode(output).byteLength > LIVE_MAX_FUNCTION_OUTPUT_BYTES) {
				return "live_function_output_invalid";
			}
			this.liveAnsweredCalls.add(callId);
			this.liveToolOutputsPending += 1;
			this.sendUpstream({ type: "response.item.create", ...(eventId ? { event_id: eventId } : {}),
				item: { type: "function_call_output", call_id: callId, output } });
			return null;
		}
		if (this.liveToolOutputsPending <= 0) return "live_response_create_requires_tool_output";
		this.liveToolOutputsPending = 0;
		this.sendUpstream({ type: "response.create", ...(eventId ? { event_id: eventId } : {}) });
		return null;
	}

	/**
	 * POST /v1/live/sessions/{id}/function_call_output for a WebRTC call. The browser's data channel
	 * can't send tool events (only close and mute), so the app's server posts each output here and
	 * this object sends it on the sideband, with the same checks as the WebSocket relay.
	 */
	private async liveWebRTCToolOutput(sessionId: string, request: Request): Promise<Response> {
		const refuse = (status: number, error: string) => Response.json({ error }, { status });
		const stored = await this.state.storage.get<string>(STORAGE_SESSION_ID);
		if (!stored || stored !== sessionId || await this.liveBillingDone()) return refuse(409, "realtime_session_not_active");
		await this.restoreStateIfEvicted(sessionId);
		if (!this.webrtc) return refuse(409, "live_webrtc_session_required");
		const body = await request.json().catch(() => null) as { call_id?: unknown; output?: unknown; create_response?: unknown } | null;
		const callId = typeof body?.call_id === "string" ? body.call_id : "";
		if (!callId || typeof body?.output !== "string" || (body.create_response !== undefined && typeof body.create_response !== "boolean")) {
			return refuse(400, "live_function_output_invalid");
		}
		await this.restoreLiveToolAnswers();
		// The app may have seen the call on the data channel before the sideband delivered it here.
		// Sideband events update this.usage as they arrive, so the wait is bounded by time alone.
		for (const waitUntil = Date.now() + LIVE_TOOL_CALL_WAIT_MS;
			!this.usage.live_function_call_ids?.includes(callId) && Date.now() < waitUntil && !this.settled;) {
			await new Promise((resolve) => setTimeout(resolve, LIVE_TOOL_CALL_POLL_MS));
		}
		// Checked right before sending: a send on a closed sideband is dropped, and the call must stay answerable.
		if (this.upstream?.readyState !== WebSocket.OPEN) return refuse(503, "live_sideband_reattaching");
		const reason = this.applyLiveToolEvent({ type: "response.item.create", item: { type: "function_call_output", call_id: callId, output: body.output } })
			?? (body.create_response === false ? null : this.applyLiveToolEvent({ type: "response.create" }));
		await this.state.storage.put(STORAGE_LIVE_TOOL_ANSWERS, { answered: [...this.liveAnsweredCalls], pending: this.liveToolOutputsPending });
		if (!reason) return Response.json({ status: "accepted", response_requested: body.create_response !== false }, { status: 202 });
		const status = reason === "live_function_call_unknown" ? 404
			: reason === "live_function_output_invalid" ? 400 : 409;
		return refuse(status, reason);
	}

	/** The answered calls survive an eviction on a WebRTC call; a fresh instance reloads them once. */
	private liveToolAnswersLoad: Promise<void> | null = null;
	private restoreLiveToolAnswers(): Promise<void> {
		this.liveToolAnswersLoad ??= this.state.storage.get<{ answered: string[]; pending: number }>(STORAGE_LIVE_TOOL_ANSWERS).then((saved) => {
			for (const callId of saved?.answered ?? []) this.liveAnsweredCalls.add(callId);
			if (saved && this.liveToolOutputsPending === 0) this.liveToolOutputsPending = saved.pending;
		});
		return this.liveToolAnswersLoad;
	}

	/**
	 * ElevenLabs setup: remember the conversation id (its bill is read back by
	 * it) and, if ElevenLabs refuses the requested session length, fall back to
	 * its 600 s default and end the call before ElevenLabs does. Returns true
	 * when the event was handled here.
	 */
	private async handleElevenLabsSetupEvent(event: Record<string, unknown>, type: string): Promise<boolean> {
		if (type === "session.updated") {
			// session.created always reports Mini; session.updated is the first event that
			// shows the model in use. Priced as one model, served as another: end before any reply.
			const served = getStringField(getRecordField(event, "session") ?? {}, "model");
			if (this.elevenLabsModel && served && served !== this.elevenLabsModel) {
				console.error("realtime_relay_elevenlabs_model_mismatch", { sessionId: this.session?.session_id, requested: this.elevenLabsModel, served });
				this.providerSetupComplete = false;
				this.acceptingAudio = false;
				await this.forceAuthoritativeUsage("failed", "provider_model_mismatch");
				return true;
			}
			return false;
		}
		if (type === "session.created") {
			const conversationId = getStringField(getRecordField(event, "session") ?? {}, "id");
			if (conversationId && !this.usage.provider_conversation_id) {
				this.usage.provider_conversation_id = conversationId;
				await this.checkpointUsage(true);
			}
			return false;
		}
		const error = getRecordField(event, "error");
		if (type !== "error" || !error || this.providerSetupComplete || this.elevenLabsDurationFallback
			|| getStringField(error, "param") !== "session.max_duration_seconds") return false;
		this.elevenLabsDurationFallback = true;
		if (this.session) {
			this.sendUpstream(buildElevenLabsSessionUpdate({
				model: this.elevenLabsModel ?? this.session.provider_model_id ?? elevenLabsProviderModel(this.session.model_id),
				voice: this.session.voice,
				instructions: typeof metadataRecord(this.session).instructions === "string" ? String(metadataRecord(this.session).instructions) : null,
			}));
		}
		const providerDeadline = this.claimedAtMs + (ELEVENLABS_DEFAULT_MAX_DURATION_SECONDS - 5) * 1000;
		if (this.claimedAtMs > 0 && (this.deadlineMs <= 0 || providerDeadline < this.deadlineMs)) {
			this.deadlineMs = providerDeadline;
			await this.state.storage.put(STORAGE_DEADLINE, this.deadlineMs);
			await this.scheduleExpiryAlarm();
			for (const timer of this.warningTimers) clearTimeout(timer);
			this.warningTimers = [];
			this.scheduleDurationWarnings();
		}
		console.warn("realtime_relay_elevenlabs_duration_fallback", { sessionId: this.session?.session_id, message: getStringField(error, "message") });
		return true;
	}

	/**
	 * What ElevenLabs charged for the conversation, read back once it has
	 * finished. Waits a few seconds at the end of the call, then retries from
	 * the alarm for up to ELEVENLABS_RELAY_COST_WAIT_MS. Without that charge the
	 * language-model tokens are unknown, so the session goes to billing review
	 * ("unavailable") instead of settling for connected time alone.
	 */
	private async reconcileElevenLabsCost(): Promise<number | "pending" | "unavailable"> {
		const conversationId = typeof this.usage.provider_conversation_id === "string" ? this.usage.provider_conversation_id : "";
		if (!conversationId) return 0;
		let since = await this.state.storage.get<number>(STORAGE_PROVIDER_COST_SINCE);
		if (!since) {
			since = Date.now();
			await this.state.storage.put(STORAGE_PROVIDER_COST_SINCE, since);
		}
		for (const delay of this.endedSent ? [0] : this.elevenLabsQuickRetryMs) {
			if (delay > 0) await new Promise((resolve) => setTimeout(resolve, delay));
			const cost = await (this.session && realtimeKeyId(this.session)
				? realtimeProviderKey(this.session, resolveElevenLabsKey).then(key => fetchElevenLabsConversationCost(conversationId, fetch, key))
				: fetchElevenLabsConversationCost(conversationId)).catch((error) => {
				console.warn("realtime_relay_elevenlabs_cost_fetch_failed", {
					sessionId: this.session?.session_id,
					error: error instanceof Error ? error.message : String(error),
				});
				return null;
			});
			if (cost?.ready) {
				this.usage = applyElevenLabsConversationCost(this.usage, cost);
				return cost.costNanos;
			}
		}
		const waited = Date.now() - since;
		if (waited < ELEVENLABS_RELAY_COST_WAIT_MS) {
			this.elevenLabsCostRetryMs = waited < ELEVENLABS_COST_FAST_RETRY_WINDOW_MS ? ELEVENLABS_COST_RETRY_MS : ELEVENLABS_COST_SLOW_RETRY_MS;
			return "pending";
		}
		console.error("realtime_relay_elevenlabs_cost_unavailable", { sessionId: this.session?.session_id, conversationId });
		this.usage.provider_cost_status = "unavailable";
		return "unavailable";
	}

	/**
	 * Scribe session.update (before the first audio chunk, while the socket is
	 * not open) and input_audio.commit (manual commits). Settings ElevenLabs
	 * bills extra for, or rejects, are refused with relay.client_event_rejected.
	 */
	private handleScribeClientEvent(message: Record<string, unknown>, type: string) {
		const reject = (reason: string, param?: string) => this.sendClient({
			type: "relay.client_event_rejected", event_type: type, reason, ...(param ? { param } : {}),
		});
		if (type === "input_audio.commit") {
			// ElevenLabs closes the session on a commit of less than 0.3 s of new audio.
			if (!this.acceptingAudio || !this.scribeReady || this.scribeUncommittedMs < ELEVENLABS_SCRIBE_MIN_COMMIT_AUDIO_MS) {
				reject("realtime_commit_not_accepted");
				return;
			}
			this.sendScribeCommit();
			return;
		}
		const result = mergeElevenLabsScribeSessionUpdate(this.scribeSettings, message);
		if ("reason" in result) {
			reject(result.reason, result.param);
			return;
		}
		if (!this.acceptingAudio || this.receivedAudioMs > 0 || this.scribeConnecting) {
			reject("realtime_session_update_not_accepted");
			return;
		}
		this.scribeSettings = result.settings;
		this.sendClient({ type: "session.updated", session: { ...result.settings, commit_strategy: result.settings.commit_strategy ?? "vad" } });
	}

	/** Forwards (and meters) Scribe audio, or holds it while the socket opens at the first chunk. */
	private async forwardScribeAudio(audio: string, durationMs: number) {
		this.resetIdleTimer();
		if (!this.scribeReady) {
			this.scribeHeldAudio.push({ audio, ms: durationMs });
			this.scribeHeldAudioMs += durationMs;
			if (!this.scribeConnecting) {
				this.scribeConnecting = this.openScribeSocket().catch((error) => {
					console.error("realtime_relay_scribe_open_failed", { sessionId: this.session?.session_id, error });
					return false;
				});
				this.state.waitUntil(this.scribeConnecting);
			}
			return;
		}
		this.sendScribeAudio(audio, durationMs);
		await this.checkpointUsage();
		void this.maybePersistUsage();
	}

	/** Audio is metered when it is sent: audio that never reached ElevenLabs is not billed. */
	private sendScribeAudio(audio: string, durationMs: number) {
		this.usage = addDuration(this.usage, "input_audio_ms", durationMs);
		this.scribeAudioSentMs += durationMs;
		const previousText = this.scribeChunksSent === 0 ? this.scribeSettings.previous_text : undefined;
		this.scribeChunksSent += 1;
		this.sendUpstream(elevenLabsScribeAudioChunk(audio, previousText));
	}

	/** Audio sent after the latest commit (sent by the relay, or a VAD commit already transcribed). */
	private get scribeUncommittedMs() {
		return this.scribeAudioSentMs - this.scribeCommittedThroughMs;
	}

	/** Commits everything sent so far; its transcript is awaited before the session settles. */
	private sendScribeCommit() {
		this.scribeCommittedThroughMs = this.scribeAudioSentMs;
		this.scribeOutstandingCommits += 1;
		this.sendUpstream(elevenLabsScribeCommit());
	}

	/**
	 * Opens the Scribe socket with the client's settings, waits for
	 * session_started, then sends the audio held meanwhile. A failure ends the
	 * session unbilled: none of the held audio reached ElevenLabs.
	 */
	private async openScribeSocket(): Promise<boolean> {
		if (!this.session) return false;
		const fail = async (reason: string, error?: unknown) => {
			console.error("realtime_relay_scribe_connect_failed", {
				sessionId: this.session?.session_id,
				reason,
				error: error instanceof Error ? error.message : error === undefined ? undefined : String(error),
			});
			this.scribeHeldAudio = [];
			this.scribeHeldAudioMs = 0;
			if (this.settled || this.settling) return false;
			this.sendClient({ type: "relay.upstream_error", provider: this.session?.provider, reason });
			this.closeUpstream(reason);
			await this.settle("failed", reason);
			return false;
		};
		const key = await realtimeProviderKey(this.session, resolveElevenLabsKey);
		if (!key) return fail("realtime_provider_connection_failed", "elevenlabs_key_missing");
		const model = this.session.provider_model_id ?? elevenLabsScribeProviderModel(this.session.model_id);
		this.scribeTranscript = new ElevenLabsScribeTranscript(this.scribeSettings);
		let socket: WebSocket;
		try {
			socket = await connectWebSocket(elevenLabsScribeRealtimeUrl(model, this.scribeSettings), { headers: { "xi-api-key": key } });
		} catch (error) {
			return fail("realtime_provider_connection_failed", error);
		}
		// A session ending meanwhile still sends the held audio, so it is transcribed.
		if (this.settled || this.settling) {
			try { socket.close(1000, "realtime_relay_settling"); } catch { /* already closed */ }
			this.scribeHeldAudio = [];
			this.scribeHeldAudioMs = 0;
			return false;
		}
		this.upstream = socket;
		const ready = new Promise<boolean>((resolve) => {
			const timer = setTimeout(() => resolve(false), ELEVENLABS_SCRIBE_SETUP_TIMEOUT_MS);
			this.scribeSetupWaiter = (ok) => { clearTimeout(timer); resolve(ok); };
		});
		this.attachUpstream();
		const setUp = await ready;
		this.scribeSetupWaiter = null;
		if (!setUp) return fail("provider_session_setup_failed");
		if (this.settled || this.settling) return false;
		// Synchronous: audio arriving from here on is sent directly, after the held audio.
		for (const held of this.scribeHeldAudio) this.sendScribeAudio(held.audio, held.ms);
		this.scribeHeldAudio = [];
		this.scribeHeldAudioMs = 0;
		this.scribeReady = true;
		await this.checkpointUsage(true);
		return true;
	}

	/**
	 * Scribe events are translated to transcription.* events, never forwarded
	 * raw. ElevenLabs sends no usage: the bill is the audio the relay sent. Once
	 * the session is ending, the transcript of every commit the relay sent
	 * (manual or final) and every follow-up event (timestamps, speaker labels)
	 * lets it settle.
	 */
	private async handleScribeEvent(event: Record<string, unknown>) {
		const transcript = this.scribeTranscript ?? (this.scribeTranscript = new ElevenLabsScribeTranscript(this.scribeSettings));
		const { kind, events } = transcript.translate(event);
		if (kind === "session_started") this.scribeSetupWaiter?.(true);
		if (kind === "committed") {
			// Transcripts arrive in commit order. One answering a relay commit covers
			// only the audio up to that commit: audio sent since stays uncommitted.
			// With none outstanding it is a VAD commit, whose end the relay is not
			// told, so everything sent so far counts as committed.
			if (this.scribeOutstandingCommits > 0) this.scribeOutstandingCommits -= 1;
			else this.scribeCommittedThroughMs = this.scribeAudioSentMs;
		}
		// The relay's own final commit can be refused when VAD already committed
		// the audio; ElevenLabs then closes the socket, which ends the session.
		const ownCommitRefused = kind === "error" && this.scribeFinishing && event.message_type === "commit_throttled";
		if (!ownCommitRefused) {
			if (this.compatibility) this.sendClient(event);
			else for (const translated of events) this.sendClient(translated);
		}
		if (!this.providerCompletedResponseSeen && (kind === "committed" || (kind === "partial" && transcript.pendingText))) {
			this.markProviderResponseCompleted();
			await this.checkpointUsage(true);
		}
		if (this.scribeFinishing && this.pendingSettlement && this.scribeEndComplete()) {
			const pending = this.pendingSettlement;
			this.sendScribeDone();
			await this.persistUsage();
			await this.settle(this.pendingSettlementStatus(pending), pending.reason);
		}
	}

	/** Every commit the relay sent has its transcript, and every transcript its follow-ups. */
	private scribeEndComplete(): boolean {
		const transcript = this.scribeTranscript;
		if (!transcript) return true;
		return this.scribeOutstandingCommits === 0 && transcript.complete;
	}

	/** Once, and only for a session ElevenLabs started. */
	private sendScribeDone() {
		if (!this.isScribe || this.scribeDoneSent || !this.scribeTranscript || !this.scribeReady) return;
		this.scribeDoneSent = true;
		this.sendClient(this.scribeTranscript.done());
	}

	/**
	 * Ends a Scribe session: commits the audio not yet committed (unless there is
	 * too little, which ElevenLabs refuses by closing), waits boundedly for the
	 * transcripts of that and any manual commit still outstanding, sends
	 * transcription.done and settles.
	 */
	private async endScribe(
		status: PendingSettlement["status"],
		reason: string,
		options?: { statusFromResponses?: boolean },
	) {
		if (this.scribeConnecting && !this.scribeReady) await this.scribeConnecting.catch(() => false);
		if (this.settled || this.settling || this.pendingSettlement?.phase === "authoritative") return;
		// With nobody to read the transcript and no usage to wait for, settle at once.
		if (!this.scribeTranscript || this.upstream?.readyState !== WebSocket.OPEN || this.client?.readyState !== WebSocket.OPEN) {
			this.sendScribeDone();
			await this.settle(status, reason);
			return;
		}
		this.scribeFinishing = true;
		if (this.scribeUncommittedMs >= ELEVENLABS_SCRIBE_MIN_COMMIT_AUDIO_MS) this.sendScribeCommit();
		if (this.scribeEndComplete()) {
			this.sendScribeDone();
			await this.settle(status, reason);
			return;
		}
		await this.checkpointUsage(true);
		await this.setPendingSettlement({
			status,
			reason,
			phase: "authoritative",
			...(options?.statusFromResponses ? { statusFromResponses: true } : {}),
		}, RELAY_AUTHORITATIVE_USAGE_TIMEOUT_MS);
		if (this.drainTimer != null) clearTimeout(this.drainTimer);
		this.drainTimer = setTimeout(() => {
			this.drainTimer = null;
			const pending = this.pendingSettlement;
			this.sendScribeDone();
			void this.settle(pending ? this.pendingSettlementStatus(pending) : status, `${reason}_authoritative_usage_timeout`);
		}, RELAY_AUTHORITATIVE_USAGE_TIMEOUT_MS) as unknown as number;
	}

	/**
	 * Mistral streaming transcription: session.created ends setup, the first
	 * transcript text marks the session as having produced output, and
	 * transcription.done (after session.end flushes the stream) carries the
	 * final text and Mistral's audio count, then lets an ending session settle.
	 * Returns true when the event was handled (and forwarded) here.
	 */
	private async handleMistralEvent(event: Record<string, unknown>, type: string, forward: () => void): Promise<boolean> {
		if (type === "session.created") {
			this.providerSetupComplete = true;
			this.mistralSetupWaiter?.(true);
			return false;
		}
		if (type === "transcription.text.delta" || type === "transcription.segment") {
			if (!this.providerCompletedResponseSeen) {
				this.markProviderResponseCompleted();
				await this.checkpointUsage(true);
			}
			return false;
		}
		if (type !== "transcription.done") return false;
		this.markProviderResponseCompleted();
		this.usage = applyMistralTranscriptionUsage(this.usage, event);
		await this.checkpointUsage(true);
		forward();
		await this.persistUsage();
		const pending = this.pendingSettlement;
		if (pending) await this.settle(this.pendingSettlementStatus(pending), pending.reason);
		return true;
	}

	private async rejectAudio(reason: string) {
		this.acceptingAudio = false;
		this.sendClient({ type: "relay.input_rejected", reason });
		// Use the same drain as other endings so in-flight usage is not lost.
		await this.forceAuthoritativeUsage("failed", reason);
	}

	private isBillingEvent(event: Record<string, unknown>): boolean {
		if (!this.session) return false;
		const type = getStringField(event, "type");
		if (this.isLive) return LIVE_BILLING_EVENT_TYPES.has(type);
		const provider = providerFromSession(this.session);
		if (provider === "google-ai-studio") {
			return Boolean(event.usageMetadata || event.serverContent);
		}
		if (provider === MISTRAL_REALTIME_PROVIDER) return type === "transcription.done";
		return OPENAI_BILLING_EVENT_TYPES.has(type);
	}

	private async handleUpstreamMessage(raw: unknown, socket?: WebSocket) {
		const text = await parseMessageData(raw);
		if (!text) return;
		this.lastActivityAt = Date.now();
		// Any sideband frame (reflected audio included) shows it is still attached.
		if (this.webrtc && socket && socket === this.upstream) await this.noteSidebandSeen();
		// Bounds the billed duration of an xAI session if this object is evicted.
		if (this.upstream && this.usage.provider_connected_at_ms) this.usage.provider_last_seen_ms = this.lastActivityAt;
		const native = parseJson(text);
		const event = native && (this.compatibility || this.session?.provider === "azure" || this.session?.provider === "alibaba-cloud")
			? canonicalVoiceEvent(native) : native;
		if (this.webrtc && event) {
			// The sideband reflects the call's audio (never needed here) and replays its last 3 s
			// on every attach; replayed events keep their event_id and are ingested once.
			if (isLiveSidebandAudioEvent(getStringField(event, "type"))) return;
			const eventId = getStringField(event, "event_id");
			if (eventId) {
				if (this.liveSeenEventIds.includes(eventId)) return;
				this.liveSeenEventIds = [...this.liveSeenEventIds, eventId].slice(-LIVE_MAX_SEEN_EVENT_IDS);
			}
		}
		// A replaced or abandoned connection has nothing left to say: resumption only
		// starts between turns, so its late frames are stale duplicates.
		if (socket && socket !== this.upstream && socket !== this.resumeSocket) return;
		if (socket && socket === this.resumeSocket) {
			// A resumed Google connection: its setupComplete completes the switch
			// and is not shown to the client, which saw the first one.
			if (event?.setupComplete) { await this.finishGoogleResume(); return; }
			if (event?.error) { await this.failGoogleResume("provider_resume_setup_error"); return; }
		}
		let forwarded = false;
		const forward = () => {
			if (forwarded) return;
			forwarded = true;
			if (this.compatibility && this.session && providerFromSession(this.session) === "google-ai-studio") {
				if (event) for (const output of this.googleEvents.translate(event, this.session.session_id)) this.sendClient(output);
				return;
			}
			this.sendClientRaw(this.compatibility && event !== native ? JSON.stringify(event) : text);
		};
		// Connection management is handled by the relay: goAway and resumption
		// handles are never forwarded (a handle resumes our provider session).
		if (event && (event.goAway || event.sessionResumptionUpdate)) forwarded = true;
		// Scribe events are translated (handleScribeEvent), not forwarded as they are.
		if (event && this.isScribe) forwarded = true;
		// The relay retries a refused ElevenLabs session length itself.
		if (event?.type === "error" && !this.providerSetupComplete && !this.elevenLabsDurationFallback
			&& getStringField(getRecordField(event, "error") ?? {}, "param") === "session.max_duration_seconds") forwarded = true;
		// Usage-bearing and in-flight events are journaled to Durable Object
		// storage before the client sees them; everything else is forwarded first.
		if (!event || !this.session || !this.isBillingEvent(event)) forward();
		if (!event || !this.session) return;
		// A billing event whose journal write failed is never forwarded: the
		// queue's error handler settles from the in-memory usage instead.
		await this.processUpstreamEvent(event, forward);
		forward();
	}

	private async processUpstreamEvent(event: Record<string, unknown>, forward: () => void) {
		if (!this.session) return;
		this.providerEventSeen = true;
		const provider = providerFromSession(this.session);
		const type = getStringField(event, "type");
		if (this.isLive) {
			// ingestLiveUsage copies the current usage and deletes a split the latest event doesn't
			// carry; merging it back over this.usage would resurrect the stale split.
			this.usage = ingestLiveUsage(this.usage, event);
			if (type === "session.closed") this.liveCloseReason = getStringField(event, "reason");
			if (LIVE_BILLING_EVENT_TYPES.has(type)) await this.checkpointUsage(true);
			forward();
			if (this.webrtc && (type === "session.paused" || type === "session.resumed")) {
				this.liveStandby = type === "session.paused";
				await this.state.storage.put(STORAGE_LIVE_STANDBY, this.liveStandby);
			}
			// A WebRTC session is marked connected when OpenAI creates it.
			if (type === "session.started" && this.webrtc) this.providerSetupComplete = true;
			else if (type === "session.started") {
				this.providerSetupComplete = true;
				this.session = await markRealtimeSessionConnected({
					auth: authForSession(this.session, `live_started:${this.session.session_id}`), sessionId: this.session.session_id,
					providerSessionId: getStringField(getRecordField(event, "session") ?? {}, "id"),
					...(this.deadlineMs ? { expiresAt: new Date(this.deadlineMs).toISOString() } : {}),
				});
				if (this.liveClosing) this.sendUpstream({ type: "session.close" });
			}
			if (type === "error") {
				// On WebRTC the sideband also mirrors errors for events the browser sent on its data
				// channel (recorded 2026-11-20: a bad session.update gave invalid_request_error). The
				// browser's mistake must not end the call; OpenAI sends session.closed if it ends it.
				if (this.webrtc) {
					const error = getRecordField(event, "error") ?? {};
					console.warn("live_webrtc_error_event", { sessionId: this.session.session_id, type: getStringField(error, "type"), code: getStringField(error, "code") });
					return;
				}
				await this.requestLiveClose("failed", "live_provider_error"); return;
			}
			if (LIVE_BILLING_EVENT_TYPES.has(type)) {
				if (type !== "response.event" || getRecordField(event, "event")?.response
					|| getRecordField(event, "event")?.type === "response.output_item.done") {
					await this.persistUsage();
					const priced = priceLiveUsage(this.usage, liveConfig(this.session.metadata));
					this.sendClient({ type: "relay.live_usage", seconds: this.usage.live_seconds ?? 0,
						voice_nanos: priced.live_voice_nanos, backend_nanos: priced.live_backend_nanos,
						tool_nanos: priced.live_tool_nanos, usage: liveUsageMeters(this.usage, liveConfig(this.session.metadata).voiceCard),
						response_count: this.usage.live_responses?.length ?? 0,
						pending_response_count: this.usage.live_pending_responses?.length ?? 0 });
				}
			}
			if (this.liveUsageComplete()) {
				const pending = await this.state.storage.get<PendingSettlement>(STORAGE_PENDING_SETTLEMENT);
				// GPT Live expires a session that gets no audio for about 30 s
				// (recorded 2026-10-22: session.closed reason "expired" at 30.5 s).
				// On WebRTC the browser ends the call itself (data channel close or hangup).
				await this.settle(pending?.status ?? "completed", pending?.reason
					?? (this.webrtc ? liveWebRTCCloseReason(this.liveCloseReason)
						: this.liveCloseReason === "expired" ? "live_session_expired" : "live_session_closed"));
			}
			return;
		}
		if (provider === ELEVENLABS_SCRIBE_REALTIME_PROVIDER) {
			await this.handleScribeEvent(event);
			return;
		}
		if (type === "session.updated" || event.setupComplete) this.providerSetupComplete = true;
		// Trust the format the upstream applied, even if it refused a client update.
		if (this.compatibility && type === "session.updated" && (provider === "openai" || provider === "azure")) {
			const settings = getRecordField(event, "session") ?? {};
			const audio = getRecordField(settings, "audio") ?? {};
			const format = (side: "input" | "output") => getRecordField(getRecordField(audio, side) ?? {}, "format")?.type
				?? settings[side + "_audio_format"];
			const compressed = (value: unknown) => ["g711_ulaw", "g711_alaw", "audio/pcmu", "audio/pcma"].includes(String(value));
			if (format("input")) this.g711Input = compressed(format("input"));
			if (format("output")) this.g711Output = compressed(format("output"));
		}
		if (event.setupComplete || event.error) this.googleReady?.(!!event.setupComplete);
		if (provider === ELEVENLABS_PROVIDER && await this.handleElevenLabsSetupEvent(event, type)) return;
		if (provider === MISTRAL_REALTIME_PROVIDER && await this.handleMistralEvent(event, type, forward)) return;
		if (event.error && !this.providerSetupComplete) {
			forward();
			await this.settle("failed", "provider_session_setup_failed");
			return;
		}
		const flagsBefore = this.billingFlagsKey();
		const providerStateBefore = provider === "google-ai-studio" ? JSON.stringify(this.providerState) : "";
		let completedTurn: { usage: Record<string, unknown>; responseId: string | null } | null = null;
		let translateUsageAdded = false;
		let inputCleared = false;

		if (usesRealtimeTokenEvents(provider)) {
			if (type === "input_audio_buffer.speech_started") {
				this.openAISpeechActive = true;
				const start = event.audio_start_ms;
				this.openAISpeechStartMs = typeof start === "number" && Number.isFinite(start) ? start : null;
			}
			if (type === "input_audio_buffer.speech_stopped") {
				this.openAISpeechActive = false;
				const end = event.audio_end_ms;
				if (this.openAISpeechStartMs != null && typeof end === "number" && Number.isFinite(end)) {
					this.usage.pending_vad_input_audio_ms = toNumber(this.usage.pending_vad_input_audio_ms)
						+ Math.max(0, end - this.openAISpeechStartMs) + OPENAI_VAD_PREFIX_PADDING_MS;
				}
				this.openAISpeechStartMs = null;
			}
			// OpenAI bills input once it is committed and a response is created;
			// uncommitted microphone audio is never pending billing.
			if (type === "input_audio_buffer.committed") {
				this.openAIInputCommitted = true;
				this.inputSinceLastResponse = true;
				this.usage.input_audio_pending = true;
			}
			if (type === "response.created") {
				this.openAIInputCommitted = false;
				this.usage.response_input_audio_ms = toNumber(this.usage.pending_input_audio_ms);
				this.usage.response_vad_input_audio_ms = toNumber(this.usage.pending_vad_input_audio_ms);
				this.inputSinceLastResponse = true;
				this.usage.input_audio_pending = true;
				if (this.cancelResponsesOnDrain) this.sendUpstream({ type: "response.cancel" });
			}
			if (type === "input_audio_buffer.cleared" && this.waitingForOpenAIInputClear) {
				this.waitingForOpenAIInputClear = false;
				delete this.usage.input_audio_clear_pending;
				this.openAISpeechActive = false;
				inputCleared = true;
			}
			if (type === "response.output_audio.delta") {
				this.usage.pending_output_audio_ms = toNumber(this.usage.pending_output_audio_ms)
					+ (this.g711Output ? atob(getStringField(event, "delta")).length / 8
							: pcm16Base64DurationMs(getStringField(event, "delta"), OPENAI_OUTPUT_SAMPLE_RATE));
			}
		}

		if (
			type === "response.created" ||
			type === "response.output_item.added" ||
			type === "response.content_part.added" ||
			type === "response.output_audio.delta"
		) {
			this.markResponseInFlight();
		}

		if (type === "response.output_audio.delta" && isDurationBilledRealtimeProvider(provider)) {
			this.usage = addDuration(
				this.usage,
				"output_audio_ms",
				pcm16Base64DurationMs(getStringField(event, "delta"), XAI_OUTPUT_SAMPLE_RATE),
			);
		}

		if (type === "response.done") {
			const response = getRecordField(event, "response");
			const responseId = response ? getStringField(response, "id") : "";
			const usage = response ? getRecordField(response, "usage") : null;
			const hasUsage = Boolean(usage && Object.keys(usage).length > 0);
			const duplicate = Boolean(responseId && this.providerState.seenResponseIds.includes(responseId));
			if (!duplicate) {
				if (hasUsage && usage) {
					this.usage = addOpenAIUsage(this.usage, usage, provider);
					if (provider === "spacex-ai") {
						const costTicks = toNumber(usage.cost_in_usd_ticks ?? usage.costInUsdTicks);
						if (costTicks > 0) {
							this.usage.provider_cost_usd_ticks =
								toNumber(this.usage.provider_cost_usd_ticks) + costTicks;
							this.usage.provider_cost_nanos = Math.round(
								toNumber(this.usage.provider_cost_usd_ticks) / 10,
							);
						}
					}
				} else if (usesRealtimeTokenEvents(provider)) {
					// A terminal event without usage still ends the turn: settle it
					// from metered audio instead of leaving it in flight forever.
					this.applyPendingEstimate("openai_response_usage_missing", { keepLaterTurn: true });
				}
				if (responseId) {
					this.providerState.seenResponseIds = [
						...this.providerState.seenResponseIds.slice(-255),
						responseId,
					];
				}
			}
			this.markProviderResponseCompleted();
			this.clearResponseState();
			completedTurn = { usage: usage ?? {}, responseId: responseId || null };
			if (responseId && !duplicate) await this.persistProviderState();
		}

		if (type === "response.output_audio.done" && provider === "spacex-ai") {
			const first = !this.providerCompletedResponseSeen;
			this.markProviderResponseCompleted();
			this.clearResponseState();
			completedTurn = first ? { usage: {}, responseId: null } : { usage: {}, responseId: "" };
		}

		if (provider === "google-ai-studio") {
			if (event.setupComplete) this.providerSetupComplete = true;
			const resumption = getRecordField(event, "sessionResumptionUpdate");
			if (resumption) {
				const handle = getStringField(resumption, "newHandle");
				this.googleHandleResumable = resumption.resumable === true;
				if (handle && this.googleHandleResumable) this.googleResumeHandle = handle;
			}
			const goAway = getRecordField(event, "goAway");
			if (goAway && !this.googleGoAwayAt) {
				const secondsRemaining = durationSeconds(goAway.timeLeft);
				this.googleGoAwayAt = Date.now();
				this.googleGoAwayDeadlineMs = this.googleGoAwayAt + (secondsRemaining ?? 50) * 1000;
				this.googleResumeAttempts = 0;
				// The relay moves the call to a new connection; warn only when it cannot.
				if (!this.googleResumeHandle || this.pendingSettlement || this.end) {
					this.warnGoogleClosing(secondsRemaining);
				}
			}
			// Live Translate streams without turns: there is no turnComplete, and each
			// usageMetadata is the usage of that stretch of audio (about one second),
			// not a running total for a turn. It is billed as it arrives.
			const translate = this.isGoogleTranslateSession();
			const serverContent = getRecordField(event, "serverContent");
			if (serverContent) {
				const interactionStatus =
					getStringField(serverContent, "interactionStatus") ||
					getStringField(event, "interactionStatus");
				const modelTurn = getRecordField(serverContent, "modelTurn");
				const parts = modelTurn ? getArrayField<Record<string, unknown>>(modelTurn, "parts") : [];
				for (const part of parts) {
					const inlineData = getRecordField(part, "inlineData");
					if ((inlineData || getStringField(part, "text")) && !translate) {
						this.beginGoogleTurn();
						this.markResponseInFlight();
					}
					if (inlineData && getStringField(inlineData, "mimeType").startsWith("audio/")) {
						this.usage.pending_output_audio_ms = toNumber(this.usage.pending_output_audio_ms)
							+ pcm16Base64DurationMs(getStringField(inlineData, "data"), GOOGLE_OUTPUT_SAMPLE_RATE);
					}
				}
				// generationComplete precedes turnComplete (and interrupted also has a
				// following turnComplete). Only the latter closes the usage accumulator.
				if (serverContent.turnComplete && interactionStatus !== "IN_PROGRESS") {
					this.beginGoogleTurn();
					this.providerState.googleTurnComplete = true;
				}
			}
			const usageMetadata = getRecordField(event, "usageMetadata");
			if (usageMetadata && translate) {
				const delta = googleUsageSnapshot(usageMetadata);
				this.usage = addTokenUsage(this.usage, delta);
				// Translated speech was delivered and billed: the call has a successful response.
				if (toNumber(delta.output_audio_tokens) + toNumber(delta.output_text_tokens) > 0) {
					this.markProviderResponseCompleted();
				}
				// The audio this usage covers is now billed exactly, so nothing is left to estimate.
				this.clearResponseState(true);
				translateUsageAdded = true;
			} else if (usageMetadata) {
				this.beginGoogleTurn();
				this.providerState.googleTurnUsage = mergeGoogleUsageSnapshot(
					this.providerState.googleTurnUsage,
					googleUsageSnapshot(usageMetadata),
				);
			}
			const turnUsage = this.takeCompletedGoogleTurn();
			if (turnUsage) completedTurn = { usage: turnUsage, responseId: null };
		}

		// Journal before forwarding: a crash after the client saw this event
		// must not lose the usage or in-flight state it implies.
		const flagsChanged = flagsBefore !== this.billingFlagsKey();
		await this.checkpointUsage(flagsChanged || completedTurn != null || translateUsageAdded);
		if (provider === "google-ai-studio" && providerStateBefore !== JSON.stringify(this.providerState)) {
			await this.persistProviderState();
		}
		forward();

		if (type === "response.output_audio.delta" && isDurationBilledRealtimeProvider(provider)) void this.maybePersistUsage();
		if (translateUsageAdded) {
			void this.maybePersistUsage();
			// Translate sends no turnComplete, so a pending session.end or disconnect finishes
			// here, once the usage for the audio sent so far has arrived.
			await this.afterResponseComplete();
		}
		if (completedTurn) {
			await this.persistUsage();
			if (completedTurn.responseId !== "") {
				await this.emitTurnTelemetry(completedTurn.usage, completedTurn.responseId);
			}
			await this.afterResponseComplete();
		}
		if (inputCleared) await this.finishDrainIfIdle();
		if (provider === "google-ai-studio") this.maybeStartGoogleResume();
	}

	private warnGoogleClosing(secondsRemaining: number | null) {
		this.warnOnce("provider_closing", "goaway",
			"The provider will close this connection soon; the call ends when it does.",
			secondsRemaining != null ? { seconds_remaining: secondsRemaining } : undefined);
	}

	/**
	 * After goAway, moves the call to a new Google connection once no turn is
	 * running and Google has marked the latest handle resumable. A turn still
	 * running when Google closes is handled in handleUpstreamClose.
	 */
	private maybeStartGoogleResume() {
		if (!this.googleGoAwayAt || this.googleResuming || !this.googleResumeHandle) return;
		if (this.settled || this.settling || this.pendingSettlement || this.end) return;
		if (this.googleResumeAttempts >= GOOGLE_RESUME_MAX_ATTEMPTS) return;
		if (!this.googleHandleResumable || this.providerState.googleTurnActive || this.responseInFlight || this.googleAudioActive) return;
		this.resumeTask = this.startGoogleResume();
	}

	private isEnding(): boolean {
		return this.settled || this.settling || this.pendingSettlement != null || this.end != null;
	}

	private async startGoogleResume() {
		if (this.googleResuming || !this.googleResumeHandle) return;
		this.googleResuming = true;
		this.googleResumeAttempts += 1;
		let socket: WebSocket;
		try {
			socket = await this.openGoogleSocket(this.googleResumeHandle);
		} catch (error) {
			console.warn("realtime_relay_google_resume_connect_failed", {
				sessionId: this.session?.session_id,
				error: error instanceof Error ? error.message : String(error),
			});
			this.resumeSocket = null;
			await this.failGoogleResume("provider_resume_connect_failed");
			return;
		}
		if (this.isEnding() || !this.googleResuming) {
			// The call ended while the new connection was opening.
			try { socket.close(1000, "realtime_relay_settling"); } catch { /* already closed */ }
			if (this.resumeSocket === socket) this.resumeSocket = null;
			return;
		}
		this.resumeSocket = socket;
		this.resumeTimer = setTimeout(() => {
			this.resumeTimer = null;
			this.queueUpstreamEvent(() => this.failGoogleResume("provider_resume_setup_timeout"));
		}, GOOGLE_RESUME_SETUP_TIMEOUT_MS) as unknown as number;
	}

	/** The resumed connection is set up: it becomes the provider socket. */
	private async finishGoogleResume() {
		const socket = this.resumeSocket;
		if (!socket) return;
		if (this.resumeTimer != null) clearTimeout(this.resumeTimer);
		this.resumeTimer = null;
		this.resumeSocket = null;
		if (this.isEnding()) {
			try { socket.close(1000, "realtime_relay_settling"); } catch { /* already closed */ }
			this.googleResuming = false;
			return;
		}
		const previous = this.upstream;
		this.upstream = socket;
		this.googleResuming = false;
		this.googleGoAwayAt = 0;
		this.googleGoAwayDeadlineMs = 0;
		this.googleResumeAttempts = 0;
		this.googleHandleResumable = false;
		this.usage.provider_reconnects = toNumber(this.usage.provider_reconnects) + 1;
		try { previous?.close(1000, "realtime_relay_resumed"); } catch { /* already closed */ }
		const buffered = this.resumeAudio;
		this.resumeAudio = [];
		this.resumeAudioMs = 0;
		for (const chunk of buffered) this.sendGoogleAudio(chunk.audio, chunk.ms);
		await this.checkpointUsage(true);
		this.sendClient({ type: "relay.provider_reconnected", provider: this.session?.provider, reconnects: this.usage.provider_reconnects });
	}

	/**
	 * A resumption attempt failed: retry while the old connection is still
	 * open, otherwise warn that the call ends with it, or end now if it is gone.
	 */
	private async failGoogleResume(reason: string) {
		if (!this.googleResuming && !this.resumeSocket) return;
		if (this.resumeTimer != null) clearTimeout(this.resumeTimer);
		this.resumeTimer = null;
		const socket = this.resumeSocket;
		this.resumeSocket = null;
		try { socket?.close(1000, "realtime_relay_resume_failed"); } catch { /* already closed */ }
		this.googleResuming = false;
		this.usage.provider_resume_failures = toNumber(this.usage.provider_resume_failures) + 1;
		console.warn("realtime_relay_google_resume_failed", { sessionId: this.session?.session_id, reason, attempt: this.googleResumeAttempts });
		if (this.isEnding()) return;
		const oldOpen = this.upstream?.readyState === WebSocket.OPEN;
		if (this.googleResumeAttempts < GOOGLE_RESUME_MAX_ATTEMPTS && (!oldOpen || Date.now() < this.googleGoAwayDeadlineMs)) {
			this.resumeTask = this.startGoogleResume();
			return;
		}
		// Audio held for the switch goes to the connection that is still open.
		const buffered = this.resumeAudio;
		this.resumeAudio = [];
		this.resumeAudioMs = 0;
		if (oldOpen) {
			for (const chunk of buffered) this.sendGoogleAudio(chunk.audio, chunk.ms);
			this.warnGoogleClosing(Math.max(0, Math.round((this.googleGoAwayDeadlineMs - Date.now()) / 1000)));
			return;
		}
		this.sendClient({ type: "relay.upstream_closed", provider: this.session?.provider, code: this.providerCloseCode, phase: "session" });
		this.markProviderClosed();
		await this.settle(this.providerCompletedResponseSeen ? "completed" : "failed", "provider_socket_closed_resume_failed");
	}

	/** Sends Google microphone audio, holding it briefly while the connection is switched. */
	private googleResumeBufferFull(ms: number): boolean {
		return this.googleResuming && this.resumeAudioMs + ms > GOOGLE_RESUME_AUDIO_BUFFER_MS;
	}

	private sendGoogleAudio(audio: string, ms: number) {
		if (this.googleResuming) {
			if (this.googleResumeBufferFull(ms)) {
				this.usage.resume_dropped_audio_ms = toNumber(this.usage.resume_dropped_audio_ms) + ms;
				return;
			}
			this.resumeAudio.push({ audio, ms });
			this.resumeAudioMs += ms;
			return;
		}
		this.sendUpstream({ realtimeInput: { audio: { mimeType: "audio/pcm;rate=16000", data: audio } } });
	}

	/**
	 * Google ends a connection that receives no input for about 150 s. API
	 * calls are never ended by the gateway for that, so the client is told
	 * to keep streaming its microphone (silence counts and is not billed).
	 */
	private resetGoogleIdleWarning() {
		if (this.googleIdleTimer != null) clearTimeout(this.googleIdleTimer);
		this.googleIdleTimer = null;
		if (!this.session || providerFromSession(this.session) !== "google-ai-studio" || this.isEnding()) return;
		this.googleIdleTimer = setTimeout(() => {
			this.googleIdleTimer = null;
			if (this.isEnding()) return;
			this.sendClient(buildSessionWarningEvent("provider_closing",
				"No audio has been sent for 2 minutes. The provider closes the call after about 150 seconds without input; keep streaming microphone audio (silence is fine and is not billed).",
				{ threshold: "input_idle", seconds_remaining: Math.round((GOOGLE_INPUT_IDLE_CLOSE_MS - GOOGLE_INPUT_IDLE_WARNING_MS) / 1000) }));
		}, GOOGLE_INPUT_IDLE_WARNING_MS) as unknown as number;
	}

	private billingFlagsKey(): string {
		return `${this.responseInFlight}|${this.inputSinceLastResponse}|${this.providerState.googleTurnActive}|${this.waitingForOpenAIInputClear}`;
	}

	private beginGoogleTurn() {
		if (this.providerState.googleTurnActive) return;
		this.providerState.googleTurnActive = true;
		this.providerState.googleTurnComplete = false;
		this.providerState.googleTurnUsage = {};
	}

	private takeCompletedGoogleTurn(): RelayUsageAggregate | null {
		if (!this.providerState.googleTurnActive || !this.providerState.googleTurnComplete) return null;
		const turnUsage = this.providerState.googleTurnUsage;
		const hasUsage =
			toNumber(turnUsage.input_text_tokens) +
			toNumber(turnUsage.input_audio_tokens) +
			toNumber(turnUsage.input_image_tokens) +
			toNumber(turnUsage.input_video_tokens) +
			toNumber(turnUsage.output_text_tokens) +
			toNumber(turnUsage.output_audio_tokens) > 0;
		if (!hasUsage) return null;
		this.usage = addTokenUsage(this.usage, turnUsage);
		this.providerState.googleTurnActive = false;
		this.providerState.googleTurnComplete = false;
		this.providerState.googleTurnUsage = {};
		this.markProviderResponseCompleted();
		this.clearResponseState();
		return turnUsage;
	}

	private markResponseInFlight() {
		if (!this.responseInFlight) this.turnStartedAtMs = Date.now();
		this.responseInFlight = true;
		this.usage.assistant_response_in_flight = true;
	}

	/**
	 * Streaming transcription finishes audio it already has after the stream
	 * ends (Mistral) or is committed (Scribe), so every end path waits for the
	 * final transcript.
	 */
	private transcriptionFinishPending(): boolean {
		return !!this.session && isRealtimeTranscriptionProvider(providerFromSession(this.session)) && this.receivedAudioMs > 0;
	}

	private hasPendingBilling(): boolean {
		if (!this.session || isDurationBilledRealtimeProvider(providerFromSession(this.session))) return false;
		return this.responseInFlight || this.inputSinceLastResponse || this.providerState.googleTurnActive;
	}

	/**
	 * Converts a turn whose provider usage never arrived into estimated token
	 * meters from metered audio, so the session settles instead of waiting for
	 * manual review. Returns false when nothing was pending.
	 */
	private applyPendingEstimate(basis: string, options: { keepLaterTurn?: boolean } = {}): boolean {
		if (!this.session || !this.hasPendingBilling()) return false;
		const provider = providerFromSession(this.session) as keyof typeof REALTIME_ESTIMATE_AUDIO_TOKENS_PER_SECOND;
		const rates = REALTIME_ESTIMATE_AUDIO_TOKENS_PER_SECOND[provider] ?? REALTIME_ESTIMATE_AUDIO_TOKENS_PER_SECOND.openai;
		const googleTurn = provider === "google-ai-studio" && this.providerState.googleTurnActive
			? this.providerState.googleTurnUsage
			: {};
		let inputMs = 0;
		// A turn committed after this response was created gets its own response
		// and usage: estimate only the input this response was created from.
		const keepLaterTurn = usesRealtimeTokenEvents(provider) && options.keepLaterTurn === true && this.openAIInputCommitted;
		if (keepLaterTurn) {
			const vadMs = toNumber(this.usage.response_vad_input_audio_ms);
			inputMs = vadMs > 0 ? vadMs : toNumber(this.usage.response_input_audio_ms);
		} else if (usesRealtimeTokenEvents(provider)) {
			const vadMs = toNumber(this.usage.pending_vad_input_audio_ms);
			if (this.inputSinceLastResponse || this.responseInFlight) {
				inputMs = vadMs > 0 ? vadMs : toNumber(this.usage.pending_input_audio_ms);
			}
		} else if (this.providerState.googleTurnActive || this.responseInFlight) {
			// Speech that no model turn followed is not billed by Google.
			inputMs = toNumber(this.usage.pending_input_audio_ms);
		}
		const outputMs = toNumber(this.usage.pending_output_audio_ms);
		const seconds = (ms: number) => provider === "alibaba-cloud" && ms > 0 ? Math.max(1, ms / 1000) : ms / 1000;
		const estimate: RelayUsageAggregate = {
			input_text_tokens: toNumber(googleTurn.input_text_tokens),
			output_text_tokens: toNumber(googleTurn.output_text_tokens),
			input_audio_tokens: Math.max(toNumber(googleTurn.input_audio_tokens), Math.ceil(seconds(inputMs) * rates.input)),
			output_audio_tokens: Math.max(toNumber(googleTurn.output_audio_tokens), Math.ceil(seconds(outputMs) * rates.output)),
		};
		this.usage = addTokenUsage(this.usage, estimate);
		this.usage.estimated_input_audio_tokens =
			toNumber(this.usage.estimated_input_audio_tokens) + toNumber(estimate.input_audio_tokens);
		this.usage.estimated_output_audio_tokens =
			toNumber(this.usage.estimated_output_audio_tokens) + toNumber(estimate.output_audio_tokens);
		this.usage.billing_estimated = true;
		this.usage.estimate_basis = this.usage.estimate_basis && this.usage.estimate_basis !== basis
			? "mixed"
			: basis;
		this.providerState.googleTurnActive = false;
		this.providerState.googleTurnComplete = false;
		this.providerState.googleTurnUsage = {};
		if (keepLaterTurn) {
			this.usage.pending_input_audio_ms = Math.max(0, toNumber(this.usage.pending_input_audio_ms) - toNumber(this.usage.response_input_audio_ms));
			this.usage.pending_vad_input_audio_ms = Math.max(0, toNumber(this.usage.pending_vad_input_audio_ms) - toNumber(this.usage.response_vad_input_audio_ms));
		}
		this.clearResponseState(!keepLaterTurn);
		return true;
	}

	private markProviderResponseCompleted() {
		this.providerCompletedResponseSeen = true;
		this.usage.provider_response_completed = true;
	}

	private clearResponseState(force = false) {
		this.responseInFlight = false;
		// A commit after this response was created is still awaiting its own response.
		const committedAfter = !force && this.openAIInputCommitted;
		this.openAIInputCommitted = committedAfter;
		this.inputSinceLastResponse = committedAfter;
		delete this.usage.assistant_response_in_flight;
		if (!committedAfter) {
			delete this.usage.input_audio_pending;
			delete this.usage.pending_input_audio_ms;
			delete this.usage.pending_vad_input_audio_ms;
		}
		delete this.usage.pending_output_audio_ms;
		delete this.usage.response_input_audio_ms;
		delete this.usage.response_vad_input_audio_ms;
	}

	private async emitTurnTelemetry(usage: Record<string, unknown>, responseId: string | null) {
		if (!this.session) return;
		const turnId = responseId ?? `${this.session.session_id}:${crypto.randomUUID()}`;
		await enqueueAsyncGenAiOtlpExport({
			requestId: `realtime-turn:${turnId}`,
			workspaceId: this.session.workspace_id,
			keyId: this.session.key_id,
			userId: this.session.user_id,
			operation: "realtime",
			phase: "turn",
			endpoint: "audio.realtime",
			model: this.session.model_id,
			provider: this.session.provider,
			providerModel: this.session.provider_model_id,
			sessionId: this.session.session_id,
			startedAtMs: this.turnStartedAtMs || Date.now(),
			completedAtMs: Date.now(),
			success: true,
			usage,
			traceContext: realtimeOtelContext(this.session),
		}).catch((error) => console.error("realtime_otel_turn_failed", {
			sessionId: this.session?.session_id,
			error: error instanceof Error ? error.message : String(error),
		}));
	}

	private async afterResponseComplete() {
		if (this.pendingSettlement) {
			await this.finishDrainIfIdle();
			return;
		}
		if (!this.client && !this.waitingForOpenAIInputClear && !this.hasPendingBilling()) {
			await this.settle("completed", "client_disconnected_after_response");
		}
	}

	private pendingSettlementStatus(pending: PendingSettlement): PendingSettlement["status"] {
		if (!pending.statusFromResponses) return pending.status;
		return this.providerCompletedResponseSeen ? "completed" : "cancelled";
	}

	private async finishDrainIfIdle() {
		const pending = this.pendingSettlement;
		if (!pending || this.settled || this.settling) return;
		if (this.hasPendingBilling() || this.waitingForOpenAIInputClear) return;
		await this.settle(this.pendingSettlementStatus(pending), pending.reason);
	}

	private async setPendingSettlement(pending: PendingSettlement, timeoutMs: number) {
		this.pendingSettlement = pending;
		await this.state.storage.put(STORAGE_PENDING_SETTLEMENT, pending);
		await this.state.storage.setAlarm(Date.now() + timeoutMs);
	}

	private async handleClientGone() {
		this.acceptingAudio = false;
		if (this.isLive) { await this.requestLiveClose("cancelled", "client_disconnected"); return; }
		this.clearUncommittedInput();
		await this.forceAuthoritativeUsage(
			this.providerCompletedResponseSeen ? "completed" : "cancelled",
			"client_disconnected",
			{ statusFromResponses: true },
		);
	}

	/**
	 * Discards microphone audio the provider has not committed to a turn, so
	 * ending never commits it into a reply nobody will hear.
	 */
	private clearUncommittedInput() {
		const provider = this.session ? providerFromSession(this.session) : null;
		if (this.upstream?.readyState !== WebSocket.OPEN) return;
		if (usesRealtimeTokenEvents(provider) && this.receivedAudioMs > 0) {
			// The acknowledgement orders any commit the provider already made
			// ahead of the settlement.
			this.waitingForOpenAIInputClear = true;
			this.usage.input_audio_clear_pending = true;
			this.sendUpstream({ type: "input_audio_buffer.clear" });
		} else if (isDurationBilledRealtimeProvider(provider) && this.receivedAudioMs > 0) {
			this.sendUpstream({ type: "input_audio_buffer.clear" });
		} else if (provider === "google-ai-studio" && this.googleAudioActive) {
			this.googleAudioActive = false;
			this.sendUpstream({ realtimeInput: { audioStreamEnd: true } });
		}
	}

	/**
	 * Client session.end: stop audio, drop uncommitted input, cancel (default)
	 * or finish the in-flight response, wait boundedly for its usage, settle,
	 * send session.ended and close with 1000.
	 */
	private async handleClientEnd(message: ClientEndMessage) {
		if (!this.session || this.settled || this.settling || this.end) return;
		this.end = { reason: "client_requested", initiatedBy: "client" };
		this.clientEndReason = sanitizeClientEndReason(message.reason);
		this.acceptingAudio = false;
		if (this.idleTimer != null) {
			clearTimeout(this.idleTimer);
			this.idleTimer = null;
		}
		if (this.isLive) {
			// GPT Live: session.close, then settle from session.closed.
			await this.requestLiveClose("completed", "client_requested_end");
			return;
		}
		this.clearUncommittedInput();
		const options = { statusFromResponses: true };
		if (message.cancel_response === false) {
			await this.beginDrainClose("completed", "client_requested_end", options);
		} else {
			await this.forceAuthoritativeUsage("completed", "client_requested_end", options);
		}
	}

	/**
	 * Ends the session: cancels an in-flight response (OpenAI) or ends the
	 * microphone stream (Google), waits briefly for the provider's final usage
	 * event, then settles. Never creates a new billed response.
	 */
	private async forceAuthoritativeUsage(
		status: "completed" | "failed" | "cancelled" | "expired",
		reason: string,
		options?: { statusFromResponses?: boolean },
	) {
		if (!this.session || this.settled || this.settling) return;
		this.noteEnd(reason);
		this.acceptingAudio = false;
		if (this.isLive) { await this.requestLiveClose(status, reason); return; }
		if (this.pendingSettlement?.phase === "authoritative") return;
		const provider = providerFromSession(this.session);
		this.cancelResponsesOnDrain = true;
		if (provider === ELEVENLABS_SCRIBE_REALTIME_PROVIDER) {
			await this.endScribe(status, reason, options);
			return;
		}
		const mistralFinishing = this.transcriptionFinishPending();
		if (
			isDurationBilledRealtimeProvider(provider) ||
			(!this.hasPendingBilling() && !this.waitingForOpenAIInputClear && !mistralFinishing) ||
			this.upstream?.readyState !== WebSocket.OPEN
		) {
			await this.settle(status, reason);
			return;
		}

		if (usesRealtimeTokenEvents(provider)) {
			if (this.responseInFlight) this.sendUpstream({ type: "response.cancel" });
		} else if (provider === "google-ai-studio") {
			this.sendUpstream({ realtimeInput: { audioStreamEnd: true } });
		} else if (provider === MISTRAL_REALTIME_PROVIDER) {
			this.sendUpstream({ type: "input_audio.flush" });
			this.sendUpstream({ type: "input_audio.end" });
		}
		await this.checkpointUsage(true);
		await this.setPendingSettlement({
			status,
			reason,
			phase: "authoritative",
			...(options?.statusFromResponses ? { statusFromResponses: true } : {}),
		}, RELAY_AUTHORITATIVE_USAGE_TIMEOUT_MS);
		if (this.drainTimer != null) clearTimeout(this.drainTimer);
		this.drainTimer = setTimeout(() => {
			this.drainTimer = null;
			const pending = this.pendingSettlement;
			void this.settle(pending ? this.pendingSettlementStatus(pending) : status, `${reason}_authoritative_usage_timeout`);
		}, RELAY_AUTHORITATIVE_USAGE_TIMEOUT_MS) as unknown as number;
	}

	private async maybePersistUsage() {
		const now = Date.now();
		if (now - this.lastUsagePersistAt < RELAY_USAGE_PERSIST_INTERVAL_MS) return;
		this.lastUsagePersistAt = now;
		await this.persistUsage();
	}

	private async checkpointUsage(force = false) {
		if (this.settled) return;
		const now = Date.now();
		if (!force && now - this.lastUsageCheckpointAt < RELAY_USAGE_CHECKPOINT_INTERVAL_MS) return;
		this.lastUsageCheckpointAt = now;
		// Sideband event ids go with the usage they produced, so a replay after a restart is skipped.
		if (this.webrtc) await this.state.storage.put({ [STORAGE_USAGE]: this.usage, [STORAGE_LIVE_EVENT_IDS]: this.liveSeenEventIds });
		else await this.state.storage.put(STORAGE_USAGE, this.usage);
	}

	private async persistProviderState() {
		await this.state.storage.put(STORAGE_PROVIDER_STATE, this.providerState);
	}

	private markProviderClosed() {
		if (this.usage.provider_connected_at_ms && !this.usage.provider_closed_at_ms) {
			this.usage.provider_closed_at_ms = Date.now();
		}
	}

	/**
	 * xAI bills server VAD sessions for connected duration, not for the audio
	 * sent and received, so the billed audio meter is the provider wall clock.
	 */
	private refreshProviderSessionDuration() {
		if (!this.session || !isDurationBilledRealtimeProvider(providerFromSession(this.session))) return;
		const startedAt = toNumber(this.usage.provider_connected_at_ms);
		if (startedAt <= 0) return;
		const endedAt = toNumber(this.usage.provider_closed_at_ms)
			|| (this.upstream?.readyState === WebSocket.OPEN
				? Date.now()
				: toNumber(this.usage.provider_last_seen_ms) || Date.now());
		this.usage.session_audio_ms = Math.max(0, endedAt - startedAt);
		this.usage.audio_ms = this.usage.session_audio_ms;
	}

	private async persistUsage() {
		if (!this.session || this.settled) return;
		this.lastUsagePersistAt = Date.now();
		this.refreshProviderSessionDuration();
		await this.checkpointUsage(true);
		const updated = await updateRealtimeSessionUsage({
			auth: authForSession(this.session, `realtime_relay_usage:${this.session.session_id}`),
			sessionId: this.session.session_id,
			usage: this.usage,
		}).catch((error) => {
			console.error("realtime_relay_usage_failed", error);
			return null;
		});
		if (!updated) {
			if (this.isLive) await this.requestLiveClose("failed", "live_billing_checkpoint_failed");
			return;
		}
		this.session = updated;
		if (["completed", "failed", "cancelled", "expired"].includes(updated.status)) {
			this.acceptingAudio = false;
			// A WebRTC call doesn't end with our sockets: hang it up at OpenAI too.
			if (this.webrtc) await this.hangupLive();
			this.closeSockets("realtime_session_terminal");
			return;
		}
		if (updated.status === "ending") {
			const reason = updated.disconnect_reason ?? "realtime_policy_limit_reached";
			const lostAccess = realtimeAccessEndReason(reason);
			if (lostAccess) await this.endForLostAccess(lostAccess);
			else await this.beginBudgetClose(reason);
			return;
		}
		const warnings = updated.policy_warnings ?? [];
		const policyBlock = warnings.find(isRealtimePolicyGraceReason);
		if (policyBlock) {
			await this.handlePolicyBlock(policyBlock);
			if (this.end) return;
		} else {
			this.clearPolicyBlock();
		}
		// API sessions only: a spend limit warns and the call continues.
		for (const reason of warnings) {
			if (!isRealtimePolicyGraceReason(reason)) this.warnSpendLimit(reason);
		}
		await this.enforceBudget(updated);
	}

	private async enforceBudget(session: RealtimeSessionRow) {
		if (this.budgetClosing || this.settled || this.end) return;
		const decision = decideRealtimeRelayBudget({
			reservedNanos: Number(session.reserved_nanos ?? 0) || 0,
			estimatedCostNanos: Number(session.estimated_cost_nanos ?? 0) || 0,
		});
		if (decision.action !== "extend" || decision.targetReservedNanos == null) {
			this.holdShortfall = false;
			return;
		}
		if (this.holdShortfall && Date.now() - this.lastHoldAttemptAt < RELAY_HOLD_RETRY_INTERVAL_MS) {
			await this.checkFunding(session);
			return;
		}
		this.lastHoldAttemptAt = Date.now();
		try {
			this.session = await extendRealtimeSessionHold({
				auth: authForSession(session, `realtime_relay_extend:${session.session_id}`),
				sessionId: session.session_id,
				targetReservedNanos: decision.targetReservedNanos,
				estimatedCostNanos: session.estimated_cost_nanos,
			});
			this.holdShortfall = false;
			this.sendClient({
				type: "relay.hold_extended",
				reserved_nanos: this.session.reserved_nanos,
				estimated_cost_nanos: this.session.estimated_cost_nanos,
			});
		} catch (error) {
			const message = error instanceof Error ? error.message : String((error as { message?: unknown })?.message ?? error);
			const lostAccess = realtimeAccessEndReason(message);
			if (lostAccess && isRealtimePolicyGraceReason(lostAccess)) {
				// The hold stays as it is during the grace period; the retry rechecks the policy.
				await this.handlePolicyBlock(lostAccess);
				this.holdShortfall = true;
				return;
			}
			if (lostAccess) {
				await this.endForLostAccess(lostAccess);
				return;
			}
			if (this.isPlayground) {
				console.error("realtime_relay_hold_extend_failed", error);
				await this.beginBudgetClose(
					decision.ratio >= REALTIME_GRACEFUL_STOP_THRESHOLD
						? "realtime_budget_threshold"
						: "realtime_credit_hold_extension_failed",
				);
				return;
			}
			// API calls keep running on free balance, then up to the overdraft cap.
			console.warn("realtime_relay_hold_extend_failed_continuing", { sessionId: session.session_id, message });
			this.holdShortfall = true;
			if (isRealtimeSpendLimitReason(message)) this.warnSpendLimit(message);
			await this.checkFunding(this.session ?? session, true);
		}
	}

	/**
	 * Where an API call stands once its hold can no longer grow: warns as the
	 * free balance and then the overdraft are used, and ends the call only
	 * when the overdraft cap is reached.
	 */
	private async checkFunding(session: RealtimeSessionRow, force = false) {
		if (this.end || this.settled) return;
		if (!force && Date.now() - this.lastFundsCheckAt < RELAY_FUNDS_CHECK_INTERVAL_MS) return;
		this.lastFundsCheckAt = Date.now();
		let position: Awaited<ReturnType<typeof getRealtimeFundingPosition>>;
		try {
			position = await getRealtimeFundingPosition(session);
		} catch (error) {
			// Not knowing the balance is not a reason to hang up; settlement still caps the debt.
			console.error("realtime_relay_funding_check_failed", error);
			return;
		}
		const remainingUsd = Math.max(0, position.remainingNanos) / 1_000_000_000;
		if (position.capReached) {
			await this.endForInsufficientFunds();
			return;
		}
		if (position.overdraftUsedNanos > 0) {
			this.warnOnce("overdraft_in_use", "started",
				"Your balance is used up. The call continues on overdraft and ends when the overdraft cap is reached.",
				{ remaining_usd: remainingUsd, overdraft_used_usd: position.overdraftUsedNanos / 1_000_000_000 });
			if (position.remainingNanos <= RELAY_OVERDRAFT_LAST_WARNING_NANOS) {
				this.warnOnce("overdraft_in_use", "nearly_exhausted",
					"The overdraft cap is nearly reached; add credit to keep the call going.",
					{ remaining_usd: remainingUsd, overdraft_used_usd: position.overdraftUsedNanos / 1_000_000_000 });
			}
			return;
		}
		this.warnOnce("funds_low", "hold_not_extended",
			"Funds are running low. The call continues on your remaining balance and then a limited overdraft.",
			{ remaining_usd: remainingUsd });
	}

	private warnSpendLimit(reason: string) {
		const workspace = /budget/.test(reason);
		this.warnOnce("spend_limit_exceeded", workspace ? "workspace_budget" : "key_limit",
			workspace
				? "The workspace budget has been reached. This call continues; new sessions and requests will be refused."
				: "This key's spend limit has been reached. This call continues; new sessions and requests will be refused.",
			{ limit: workspace ? "workspace_budget" : "key" });
	}

	private warnOnce(code: RealtimeWarningCode, threshold: string, message: string, extra?: Record<string, unknown>) {
		const key = `${code}:${threshold}`;
		if (this.warningsSent.has(key)) return;
		this.warningsSent.add(key);
		this.emitWarning(buildSessionWarningEvent(code, message, extra));
	}

	/**
	 * A workspace policy block or a provider removed from the allowed list:
	 * warn, recheck once the grace period is over and end only if the block
	 * still applies.
	 */
	private async handlePolicyBlock(reason: string) {
		if (this.end || this.settled) return;
		if (this.policyGraceExpired) {
			await this.endForLostAccess(reason);
			return;
		}
		this.policyBlockReason = reason;
		if (this.policyGraceTimer != null) return;
		const endsAt = Date.now() + RELAY_POLICY_GRACE_MS;
		this.emitWarning(buildSessionWarningEvent("policy_blocked",
			reason.includes("provider_not_available")
				? "This provider is no longer allowed for the workspace. The call ends soon unless the change is undone."
				: "A workspace policy now blocks this call. The call ends soon unless the change is undone.",
			{ status: "ending", seconds_remaining: RELAY_POLICY_GRACE_MS / 1000, ends_at: new Date(endsAt).toISOString() }));
		this.policyGraceTimer = setTimeout(() => {
			this.policyGraceTimer = null;
			this.policyGraceExpired = true;
			this.state.waitUntil(this.recheckPolicyAfterGrace());
		}, RELAY_POLICY_GRACE_MS) as unknown as number;
	}

	private async recheckPolicyAfterGrace() {
		if (this.end || this.settled) return;
		// A block that still applies ends the call inside persistUsage; a cleared one resets.
		await this.persistUsage().catch((error) => {
			console.error("realtime_relay_policy_grace_recheck_failed", error);
		});
		// The recheck failed: the last known state was blocked, so end.
		if (this.policyGraceExpired && this.policyBlockReason && !this.end && !this.settled) {
			await this.endForLostAccess(this.policyBlockReason);
		}
	}

	private clearPolicyBlock() {
		if (!this.policyBlockReason) return;
		if (this.policyGraceTimer != null) clearTimeout(this.policyGraceTimer);
		this.policyGraceTimer = null;
		this.policyGraceExpired = false;
		this.policyBlockReason = null;
		this.emitWarning(buildSessionWarningEvent("policy_blocked",
			"The policy change was undone. The call continues.", { status: "cleared" }));
	}

	/** A revoked key, a removed workspace or a policy block after its grace period ends the call now. */
	private async endForLostAccess(reason: string) {
		this.noteEnd(reason);
		this.acceptingAudio = false;
		await this.forceAuthoritativeUsage("cancelled", reason);
	}

	/** The overdraft cap is reached: cancel any reply instead of letting it run past the cap. */
	private async endForInsufficientFunds() {
		if (this.budgetClosing || this.settled) return;
		this.budgetClosing = true;
		this.noteEnd("realtime_overdraft_cap_reached");
		this.sendClient({ type: "relay.budget_closing", reason: "realtime_overdraft_cap_reached" });
		await this.forceAuthoritativeUsage("expired", "realtime_overdraft_cap_reached");
	}

	private async beginBudgetClose(reason: string) {
		if (this.budgetClosing || this.settled) return;
		this.budgetClosing = true;
		this.sendClient({ type: "relay.budget_closing", reason });
		await this.beginDrainClose("expired", reason);
	}

	/**
	 * Ends after an in-flight response finishes (bounded by the drain window),
	 * then falls back to cancelling it. Never starts an extra billed response.
	 */
	private async beginDrainClose(
		status: PendingSettlement["status"],
		reason: string,
		options?: { statusFromResponses?: boolean },
	) {
		if (this.settled || this.settling) return;
		this.noteEnd(reason);
		this.acceptingAudio = false;
		if (this.isLive) { await this.requestLiveClose(status, reason); return; }
		// Transcription has no reply to finish: end the stream and wait for the final transcript.
		if (this.session && isRealtimeTranscriptionProvider(providerFromSession(this.session))) {
			await this.forceAuthoritativeUsage(status, reason, options);
			return;
		}
		if (!this.hasPendingBilling() && !this.waitingForOpenAIInputClear) {
			await this.settle(options?.statusFromResponses ? (this.providerCompletedResponseSeen ? "completed" : "cancelled") : status, reason);
			return;
		}
		if (this.drainTimer != null) clearTimeout(this.drainTimer);
		await this.setPendingSettlement({
			status,
			reason,
			phase: "drain",
			...(options?.statusFromResponses ? { statusFromResponses: true } : {}),
		}, RELAY_DRAIN_TIMEOUT_MS);
		this.drainTimer = setTimeout(() => {
			this.drainTimer = null;
			void this.forceAuthoritativeUsage(status, reason, options);
		}, RELAY_DRAIN_TIMEOUT_MS) as unknown as number;
	}

	private noteEnd(reason: string) {
		if (!this.end) this.end = classifyRealtimeEnd(reason);
	}

	private async scheduleExpiryAlarm() {
		if (!this.session) return;
		// The provider cap counted from the claim; expires_at is only a fallback.
		const parsedExpiry = this.session.expires_at ? Date.parse(this.session.expires_at) : 0;
		const deadline = this.deadlineMs > 0 ? this.deadlineMs : parsedExpiry;
		const fallbackAt = Date.now() + REALTIME_RELAY_MAX_DURATION_SECONDS * 1000;
		await this.state.storage.setAlarm(
			Number.isFinite(deadline) && deadline > 0 ? Math.min(Math.max(Date.now(), deadline), fallbackAt) : fallbackAt,
		);
	}

	/** session.warning max_duration_approaching, 2 minutes and 30 seconds before the cap. */
	private scheduleDurationWarnings() {
		if (this.deadlineMs <= 0) return;
		for (const seconds of REALTIME_DURATION_WARNING_SECONDS) {
			const delay = this.deadlineMs - seconds * 1000 - Date.now();
			if (delay < 0) continue;
			const timer = setTimeout(() => {
				if (this.end || this.settled) return;
				this.warnOnce("max_duration_approaching", String(seconds),
					"The call reaches the provider's maximum session length soon and will then end.",
					{
						seconds_remaining: Math.max(0, Math.round((this.deadlineMs - Date.now()) / 1000)),
						expires_at: new Date(this.deadlineMs).toISOString(),
					});
			}, delay) as unknown as number;
			this.warningTimers.push(timer);
		}
	}

	/**
	 * Rechecks key, workspace and funds on calls with no billing events, since
	 * those checks otherwise run only when usage is persisted.
	 */
	private schedulePolicyRecheck() {
		if (this.policyTimer != null) clearTimeout(this.policyTimer);
		this.policyTimer = setTimeout(() => {
			this.policyTimer = null;
			if (this.settled || this.settling || this.pendingSettlement || this.end) return;
			if (Date.now() - this.lastUsagePersistAt >= RELAY_POLICY_RECHECK_INTERVAL_MS) {
				this.state.waitUntil(this.persistUsage().catch((error) => {
					console.error("realtime_relay_policy_recheck_failed", error);
				}));
			}
			this.schedulePolicyRecheck();
		}, RELAY_POLICY_RECHECK_INTERVAL_MS) as unknown as number;
	}

	private clearTimers() {
		this.googleReady?.(false);
		if (this.keepalive != null) clearInterval(this.keepalive);
		this.keepalive = null;
		if (this.drainTimer != null) {
			clearTimeout(this.drainTimer);
			this.drainTimer = null;
		}
		if (this.liveFinalTimer != null) {
			clearTimeout(this.liveFinalTimer);
			this.liveFinalTimer = null;
		}
		if (this.idleTimer != null) {
			clearTimeout(this.idleTimer);
			this.idleTimer = null;
		}
		if (this.policyTimer != null) {
			clearTimeout(this.policyTimer);
			this.policyTimer = null;
		}
		if (this.policyGraceTimer != null) {
			clearTimeout(this.policyGraceTimer);
			this.policyGraceTimer = null;
		}
		if (this.resumeTimer != null) {
			clearTimeout(this.resumeTimer);
			this.resumeTimer = null;
		}
		if (this.googleIdleTimer != null) {
			clearTimeout(this.googleIdleTimer);
			this.googleIdleTimer = null;
		}
		for (const timer of this.warningTimers) clearTimeout(timer);
		this.warningTimers = [];
	}

	private resetIdleTimer() {
		if (this.idleTimer != null) clearTimeout(this.idleTimer);
		this.idleTimer = null;
		// The API layer never ends a call for being idle; only the playground does.
		if (!this.isPlayground) return;
		this.idleTimer = setTimeout(() => {
			this.idleTimer = null;
			this.acceptingAudio = false;
			void this.forceAuthoritativeUsage("expired", "realtime_idle_timeout");
		}, REALTIME_IDLE_TIMEOUT_SECONDS * 1_000) as unknown as number;
	}

	private replyToClientClose(socket: WebSocket, event: CloseEvent) {
		try {
			socket.close(event.code || 1000, event.reason);
		} catch {
			// The compatibility flag may already have completed the close handshake.
		}
	}

	private async handleClientGoneOnce(socket: WebSocket, reason: string) {
		if (this.client !== socket || this.clientGoneHandled) return;
		this.clientGoneHandled = true;
		this.client = null;
		if (this.idleTimer != null) {
			clearTimeout(this.idleTimer);
			this.idleTimer = null;
		}
		console.info("realtime_relay_client_gone", {
			sessionId: this.session?.session_id,
			reason,
		});
		await this.handleClientGone();
	}

	private async settle(status: "completed" | "failed" | "cancelled" | "expired", reason: string): Promise<boolean> {
		if (!this.session || this.settled) return this.settled;
		if (this.settling) return false;
		this.noteEnd(reason);
		if (this.isLive) {
			try { assertLiveFinalUsage(this.usage); }
			catch (error) {
				// A sideband gap past OpenAI's replay may hide a delegated response: the usage is only
				// a lower bound, which the review captures while an admin decides the rest.
				const gap = error instanceof Error && error.message === "live_sideband_continuity_gap";
				const needsDrain = this.usage.live_started && (!this.usage.live_final
					|| this.usage.live_pending_responses?.length
					|| this.usage.live_tool_calls?.some((call) => !call.done));
				// A complete but invalid snapshot cannot be repaired by closing again.
				// Avoid recursing through requestLiveClose() back into settlement. A WebRTC call
				// can still be closed without its sideband (hangup, then reattach for the usage).
				if (needsDrain && (this.upstream?.readyState === WebSocket.OPEN || this.webrtc) && !this.liveClosing) {
					await this.requestLiveClose(status, reason); return false;
				}
				return this.markBillingUnresolved(gap ? "live_sideband_continuity_gap" : "live_authoritative_usage_pending");
			}
		}
		const provider = providerFromSession(this.session);
		this.settling = true;
		this.acceptingAudio = false;
		this.clearTimers();
		// Settle confirmed usage plus a metered estimate for any turn whose
		// provider usage never arrived, instead of opening a billing review.
		this.applyPendingEstimate("interrupted_turn_metered_audio");
		this.waitingForOpenAIInputClear = false;
		delete this.usage.input_audio_clear_pending;
		this.markProviderClosed();
		this.refreshProviderSessionDuration();
		const pending: PendingSettlement = { status, reason, phase: "settle" };
		this.pendingSettlement = pending;
		await this.state.storage.put({
			[STORAGE_SESSION_ID]: this.session.session_id,
			[STORAGE_USAGE]: this.usage,
			[STORAGE_PENDING_SETTLEMENT]: pending,
			[STORAGE_PROVIDER_STATE]: this.providerState,
		});
		this.closeUpstream("realtime_relay_settling");
		// xAI's reported cost can raise the bill above connected-time pricing but
		// never lower it: server-VAD sessions are billed for their full duration.
		let providerCostNanos = provider === "spacex-ai" ? toNumber(this.usage.provider_cost_nanos) : 0;
		if (provider === ELEVENLABS_PROVIDER) {
			// ElevenLabs reports no usage in-band. Its charge for the conversation
			// (minutes plus LLM tokens) is read back and used as a floor, while the
			// holds are still in place; until then the bill is pending.
			const cost = await this.reconcileElevenLabsCost();
			if (cost === "pending") {
				this.settling = false;
				await this.state.storage.put(STORAGE_USAGE, this.usage);
				await this.state.storage.setAlarm(Date.now() + this.elevenLabsCostRetryMs);
				if (!this.endedSent) {
					this.sendSessionEnded("pending");
					this.closeClient("realtime_billing_pending");
				}
				return false;
			}
			if (cost === "unavailable") {
				this.settling = false;
				return this.markBillingUnresolved("realtime_provider_cost_unavailable");
			}
			providerCostNanos = cost;
		}
		try {
			const result = await settleRealtimeSession({
				auth: authForSession(this.session, `realtime_relay_settle:${this.session.session_id}`),
				sessionId: this.session.session_id,
				status,
				usage: this.usage,
				...(providerCostNanos > 0 ? { providerCostNanos } : {}),
				disconnectReason: reason,
				estimated: this.usage.billing_estimated === true,
				estimateBasis: this.usage.estimate_basis ?? null,
			});
			this.settled = true;
			// Successful sessions have no Durable Object state worth retaining.
			// Clearing all storage also lets Cloudflare clean up the stored object.
			await this.clearStorageAfterBilling();
			console.info("realtime_relay_settled", {
				sessionId: this.session.session_id,
				status,
				reason,
				estimated: this.usage.billing_estimated === true,
			});
			const settledSession = result?.session;
			this.sendSessionEnded("settled", {
				costNanos: Number(settledSession?.final_cost_nanos ?? result?.settlement?.final_cost_nanos ?? 0) || 0,
				debtNanos: Number(result?.settlement?.debt_nanos ?? 0) || 0,
				uncollectedNanos: Number(result?.settlement?.uncollected_nanos ?? 0) || 0,
			});
		} catch (error) {
			const message = error instanceof Error ? error.message : String(error);
			if (message.includes("authoritative_usage") || message.includes("usage_missing_token_meters")) {
				this.settling = false;
				return this.markBillingUnresolved(reason);
			}
			console.error("realtime_relay_settle_failed", error);
			const attempts = ((await this.state.storage.get<number>(STORAGE_SETTLEMENT_ATTEMPTS)) ?? 0) + 1;
			this.settling = false;
			if (attempts >= RELAY_SETTLEMENT_MAX_ATTEMPTS) {
				return this.markBillingUnresolved("realtime_settlement_retry_exhausted");
			}
			await this.state.storage.put(STORAGE_SETTLEMENT_ATTEMPTS, attempts);
			await this.state.storage.setAlarm(Date.now() + RELAY_SETTLEMENT_RETRY_MS);
			// The call itself is over: tell the client now and let it fetch the
			// final bill later instead of holding its socket open across retries.
			if (!this.endedSent) {
				this.sendSessionEnded("pending");
				this.closeClient("realtime_billing_pending");
			}
			return false;
		}
		this.settling = false;
		this.closeSockets("realtime_relay_settled");
		return true;
	}

	private async markBillingUnresolved(reason: string): Promise<boolean> {
		if (!this.session) return false;
		this.acceptingAudio = false;
		this.clearTimers();
		// Never leave a WebRTC call running once nothing is watching its usage.
		if (this.webrtc && !this.usage.live_final) await this.hangupLive();
		await this.state.storage.put({
			[STORAGE_SESSION_ID]: this.session.session_id,
			[STORAGE_USAGE]: this.usage,
			[STORAGE_PROVIDER_STATE]: this.providerState,
		});
		this.closeUpstream("realtime_billing_unresolved");
		try {
			this.session = await markRealtimeSessionBillingUnresolved({
				auth: authForSession(this.session, `realtime_relay_unresolved:${this.session.session_id}`),
				sessionId: this.session.session_id,
				usage: {
					...this.usage,
					assistant_response_in_flight: true,
					recovery_provider_state: this.providerState,
				},
				reason,
				session: this.session,
			});
			this.settled = true;
			// The authoritative unresolved record now lives in Supabase and this
			// terminal session is not retried through the Durable Object (only an
			// unconfirmed WebRTC hangup is).
			await this.clearStorageAfterBilling();
			this.noteEnd(reason);
			this.sendSessionEnded("unresolved");
			this.closeSockets("realtime_billing_unresolved");
			console.error("realtime_relay_billing_unresolved", {
				sessionId: this.session.session_id,
				workspaceId: this.session.workspace_id,
				provider: this.session.provider,
				reason,
			});
			return true;
		} catch (error) {
			console.error("realtime_relay_mark_unresolved_failed", error);
			await this.state.storage.setAlarm(Date.now() + RELAY_SETTLEMENT_RETRY_MS);
			return false;
		}
	}

	/**
	 * Loads persisted state after an eviction. A live object keeps its newer
	 * in-memory state: storage checkpoints are throttled and may be older.
	 */
	private async restoreStateIfEvicted(sessionId: string) {
		const inMemory = this.session?.session_id === sessionId
			&& (Object.keys(this.usage).length > 0 || this.upstream != null || this.client != null);
		if (inMemory) return;
		this.session = await getRealtimeSessionForInternal(sessionId);
		this.usage = (await this.state.storage.get<RelayUsageAggregate>(STORAGE_USAGE)) ?? this.session.usage ?? {};
		// The provider connection died with the old instance (a deploy or an
		// eviction), so it ended at its last recorded activity, not whenever this
		// object was woken. Billing the gap would charge for a dead connection.
		if (this.usage.provider_connected_at_ms && !this.usage.provider_closed_at_ms) {
			this.usage.provider_closed_at_ms = toNumber(this.usage.provider_last_seen_ms)
				|| toNumber(this.usage.provider_connected_at_ms);
		}
		this.providerState = (await this.state.storage.get<RelayProviderState>(STORAGE_PROVIDER_STATE)) ?? this.providerState;
		this.responseInFlight = this.usage.assistant_response_in_flight === true;
		this.providerCompletedResponseSeen = this.usage.provider_response_completed === true;
		this.inputSinceLastResponse = this.usage.input_audio_pending === true;
		this.waitingForOpenAIInputClear = this.usage.input_audio_clear_pending === true;
		this.pendingSettlement = (await this.state.storage.get<PendingSettlement>(STORAGE_PENDING_SETTLEMENT)) ?? null;
		this.claimedAtMs = (await this.state.storage.get<number>(STORAGE_CLAIMED_AT)) ?? this.claimedAtMs;
		this.deadlineMs = (await this.state.storage.get<number>(STORAGE_DEADLINE)) ?? this.deadlineMs;
		this.webrtc = (await this.state.storage.get<string>(STORAGE_LIVE_TRANSPORT)) === "webrtc";
		if (this.webrtc) {
			// The call outlived the old instance; only the sideband needs reattaching.
			this.liveSessionId = (await this.state.storage.get<string>(STORAGE_LIVE_SESSION_ID)) ?? null;
			this.providerSetupComplete = this.liveSessionId != null;
			this.liveSeenEventIds = (await this.state.storage.get<string[]>(STORAGE_LIVE_EVENT_IDS)) ?? [];
			const warnings = await this.state.storage.get<{ warnings: Record<string, unknown>[]; sent: string[] }>(STORAGE_LIVE_WARNINGS);
			this.liveWarnings = warnings?.warnings ?? [];
			this.warningsSent = new Set(warnings?.sent ?? []);
			this.liveStandby = (await this.state.storage.get<boolean>(STORAGE_LIVE_STANDBY)) ?? null;
			this.liveDrainDeadlineMs = (await this.state.storage.get<number>(STORAGE_LIVE_DRAIN_DEADLINE)) ?? 0;
			this.liveHangup = (await this.state.storage.get<LiveHangupState>(STORAGE_LIVE_HANGUP)) ?? null;
			// The last persisted sighting: the gap to the next attach counts from there.
			this.liveSidebandSeenMs = this.liveSidebandSeenPersistedMs = (await this.state.storage.get<number>(STORAGE_LIVE_SIDEBAND_SEEN)) ?? 0;
			this.liveClosing = this.pendingSettlement?.phase === "authoritative";
		}
	}

	async alarm() {
		const sessionId = await this.state.storage.get<string>(STORAGE_SESSION_ID);
		if (!sessionId) return;
		// A WebRTC call's alarm is mostly a heartbeat; it ends the call only at a deadline.
		if (this.webrtc || (await this.state.storage.get<string>(STORAGE_LIVE_TRANSPORT)) === "webrtc") {
			await this.webrtcAlarm(sessionId);
			return;
		}
		// Every alarm ends the session (expiry, drain backup, settlement retry):
		// stop accepting audio before anything else.
		this.acceptingAudio = false;
		await this.restoreStateIfEvicted(sessionId);
		const pending = this.pendingSettlement
			?? (await this.state.storage.get<PendingSettlement>(STORAGE_PENDING_SETTLEMENT))
			?? null;
		if (pending?.phase === "drain") {
			this.pendingSettlement = null;
			await this.forceAuthoritativeUsage(pending.status, pending.reason, { statusFromResponses: pending.statusFromResponses });
			return;
		}
		if (!pending && (this.hasPendingBilling() || this.waitingForOpenAIInputClear || this.transcriptionFinishPending())) {
			await this.forceAuthoritativeUsage("expired", "realtime_max_duration");
			return;
		}
		await this.settle(
			pending ? this.pendingSettlementStatus(pending) : "expired",
			pending?.reason ?? "realtime_max_duration",
		);
	}

	private isHealthy(): boolean {
		// A WebRTC call has no client socket here; its sideband is attached or being reattached.
		if (this.webrtc) {
			return !this.settled && !this.settling && !this.liveClosing
				&& (this.upstream?.readyState === WebSocket.OPEN || this.sidebandAttach != null);
		}
		return !this.settled
			&& !this.settling
			&& !this.pendingSettlement
			&& this.client?.readyState === WebSocket.OPEN
			&& (this.upstream?.readyState === WebSocket.OPEN || this.googleResuming || (this.isScribe && !this.scribeReady))
			// An API call with both sockets open is healthy however quiet it is.
			&& (!this.isPlayground || Date.now() - this.lastActivityAt < REALTIME_IDLE_TIMEOUT_SECONDS * 1_000);
	}

	private async reconcile(sessionId: string): Promise<Response> {
		const storedSessionId = await this.state.storage.get<string>(STORAGE_SESSION_ID);
		if (!storedSessionId || storedSessionId !== sessionId) {
			return Response.json({ active: false, settled: false });
		}
		// A connected session with recent traffic is not stuck: leave it alone.
		if (this.session?.session_id === sessionId && this.isHealthy()) {
			return Response.json({ active: true, settled: false, healthy: true });
		}
		if (this.webrtc || (await this.state.storage.get<string>(STORAGE_LIVE_TRANSPORT)) === "webrtc") {
			// The browser may still be talking to OpenAI: run the heartbeat (reattach, deadlines)
			// rather than settle from stored usage. It ends the call itself when it can't recover.
			await this.webrtcAlarm(sessionId);
			return Response.json({ active: true, settled: this.settled, healthy: !this.settled });
		}
		this.acceptingAudio = false;
		await this.restoreStateIfEvicted(sessionId);
		const pending = this.pendingSettlement
			?? (await this.state.storage.get<PendingSettlement>(STORAGE_PENDING_SETTLEMENT))
			?? null;
		if (pending?.phase === "authoritative" && this.upstream?.readyState === WebSocket.OPEN) {
			// Still inside its bounded wait for final usage.
			return Response.json({ active: true, settled: false, healthy: true });
		}
		const needsAuthoritativeDrain = this.hasPendingBilling() || this.waitingForOpenAIInputClear || this.transcriptionFinishPending();
		if (pending?.phase === "drain" || (!pending && needsAuthoritativeDrain)) {
			this.pendingSettlement = null;
			await this.forceAuthoritativeUsage(
				pending?.status ?? "expired",
				pending?.reason ?? "realtime_session_reconciliation_expired",
				{ statusFromResponses: pending?.statusFromResponses },
			);
		} else {
			await this.settle(
				pending ? this.pendingSettlementStatus(pending) : "expired",
				pending?.reason ?? "realtime_session_reconciliation_expired",
			);
		}
		const settled = this.settled;
		return Response.json({ active: true, settled }, { status: settled ? 200 : 503 });
	}

	private closeUpstream(reason: string) {
		this.markProviderClosed();
		try {
			this.upstream?.close(1000, reason);
		} catch {
			// The provider socket may already be closed.
		}
		this.upstream = null;
		// A Google connection switch in progress is abandoned with the call.
		try {
			this.resumeSocket?.close(1000, reason);
		} catch {
			// Already closed.
		}
		this.resumeSocket = null;
		this.googleResuming = false;
		this.resumeAudio = [];
		this.resumeAudioMs = 0;
		if (this.resumeTimer != null) clearTimeout(this.resumeTimer);
		this.resumeTimer = null;
	}

	private async requestLiveClose(status: PendingSettlement["status"], reason: string) {
		if (this.settled || this.liveClosing) return;
		this.noteEnd(reason);
		if (!this.usage.live_started || this.liveUsageComplete()) {
			await this.settle(status, reason); return;
		}
		if (this.upstream?.readyState !== WebSocket.OPEN && !this.webrtc) {
			await this.markBillingUnresolved("live_socket_closed_without_final_usage"); return;
		}
		this.liveClosing = true;
		this.acceptingAudio = false;
		this.clearTimers();
		await this.state.storage.put(STORAGE_PENDING_SETTLEMENT, { status, reason, phase: "authoritative" } satisfies PendingSettlement);
		await this.checkpointUsage(true);
		if (this.webrtc) {
			// session.close on the sideband, then the REST hangup as a safety net, then settle
			// from session.closed (or, past the deadline, from the last usage under review).
			this.liveDrainDeadlineMs = Date.now() + RELAY_DRAIN_TIMEOUT_MS;
			await this.state.storage.put(STORAGE_LIVE_DRAIN_DEADLINE, this.liveDrainDeadlineMs);
			await this.scheduleWebRTCAlarm();
			if (this.upstream?.readyState === WebSocket.OPEN) this.sendUpstream({ type: "session.close" });
			else {
				await this.hangupLive();
				this.state.waitUntil(this.ensureSideband());
			}
			this.drainTimer = setTimeout(() => {
				this.drainTimer = null;
				this.queueUpstreamEvent(async () => { if (!this.settled) await this.hangupLive(); });
			}, LIVE_WEBRTC_HANGUP_AFTER_MS) as unknown as number;
			this.liveFinalTimer = setTimeout(() => {
				this.liveFinalTimer = null;
				this.queueUpstreamEvent(async () => { await this.settle(status, "live_final_usage_timeout"); });
			}, RELAY_DRAIN_TIMEOUT_MS) as unknown as number;
			return;
		}
		await this.state.storage.setAlarm(Date.now() + RELAY_DRAIN_TIMEOUT_MS);
		if (this.providerSetupComplete) this.sendUpstream({ type: "session.close" });
		this.drainTimer = setTimeout(() => {
			this.queueUpstreamEvent(async () => { await this.settle(status, "live_final_usage_timeout"); });
		}, RELAY_DRAIN_TIMEOUT_MS) as unknown as number;
	}

	private closeSockets(reason: string) {
		this.closeUpstream(reason);
		this.closeClient(reason);
	}

	private closeClient(reason: string) {
		try {
			this.client?.close(1000, reason);
		} catch {
			// The browser socket may already be closed.
		}
		this.client = null;
	}

	/**
	 * The final event on every end path, sent best-effort while the client
	 * socket is still open. Pending and unresolved bills point at the request
	 * row that settlement completes later.
	 */
	private sendSessionEnded(
		billingStatus: RealtimeBillingStatus,
		bill?: { costNanos: number; debtNanos: number; uncollectedNanos: number },
	) {
		if (this.endedSent || !this.session) return;
		this.endedSent = true;
		const end = this.end ?? { reason: "gateway_error", initiatedBy: "gateway" } satisfies RealtimeEnd;
		const usage = normalizeRealtimeUsage(this.usage as Record<string, unknown>, this.session.metadata);
		const settled = billingStatus === "settled" && bill != null;
		this.sendClient(buildSessionEndedEvent({
			sessionId: this.session.session_id,
			end,
			durationSeconds: this.claimedAtMs > 0 ? (Date.now() - this.claimedAtMs) / 1000 : 0,
			usage,
			costNanos: settled ? bill.costNanos : Number(this.session.estimated_cost_nanos ?? 0) || 0,
			estimated: settled ? this.usage.billing_estimated === true : true,
			estimateBasis: settled ? this.usage.estimate_basis ?? "metered_audio" : "running_estimate",
			debtNanos: bill?.debtNanos,
			uncollectedNanos: bill?.uncollectedNanos,
			billingStatus,
			clientReason: this.clientEndReason,
			providerCloseCode: end.reason === "provider_closed" || end.reason === "provider_error" ? this.providerCloseCode : null,
		}));
	}

	private sendUpstream(payload: unknown) {
		if (this.upstream?.readyState !== WebSocket.OPEN) return;
		this.upstream.send(JSON.stringify(payload));
	}

	private sendClient(payload: unknown) {
		this.sendClientRaw(JSON.stringify(payload));
	}

	private sendClientRaw(payload: string) {
		if (this.client?.readyState !== WebSocket.OPEN) return;
		if (this.client.bufferedAmount > RELAY_MAX_BUFFERED_BYTES) {
			try {
				this.client.close(1009, "realtime_client_backpressure");
			} catch {
				// The browser socket may already be closing.
			}
			return;
		}
		this.lastSentAt = Date.now();
		this.client.send(payload);
	}
}
