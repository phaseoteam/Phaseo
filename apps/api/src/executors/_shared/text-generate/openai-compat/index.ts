// Purpose: Shared OpenAI wire-format primitives for provider-owned executors.
// Why: Keep IR/SSE behavior consistent without using a generic provider adapter.
// How: Provider executors supply policy; this module maps wire formats and streams.

import { checkMoonshotMedia } from "./providers/moonshot-ai/media";
import { isMoonshot } from "./providers/moonshot-ai/quirks";
import { signatureRequestHeaders } from "./providers/moonshot-ai/signature";
// OpenAI-Compatible Executor
// Handles: OpenAI, Groq, DeepSeek, Together, Fireworks, and other OpenAI-compatible providers
// Uses OpenAI Responses API format upstream for consistency

import { withScopedPromptCacheKey } from "../prompt-cache";
import type { ExecutorExecuteArgs, ExecutorResult, Bill, ProviderReceiptCheck } from "@executors/types";
import { fetchUpstream, UpstreamHeadersTimeoutError } from "@executors/_shared/timing/upstream";
import type { IRChatResponse } from "@core/ir";
import { resolveCacheTokenUsage, uncachedInputTokens } from "@core/cache-usage";
import {
	anthropicStopReasonFor,
	normalizeFinishReason,
	readGatewayContextManagement,
	readGatewayStop,
	responsesOutputHasRefusal,
	type AnthropicStopReason,
} from "@core/finish-reason";
import { irToOpenAIResponses, openAIResponsesToIR } from "./transform";
import { providerAcceptsStreamOptions } from "./prompt-cache-policy";
import { irToOpenAIChat, openAIChatToIR } from "./transform-chat";
import { inlineAudioUrlsForProvider } from "./inline-audio";
import { isMistralProvider, normalizeMistralStreamChunk, splitContentChunks } from "./providers/mistral/quirks";
import {
	openAICompatHeaders,
	openAICompatUrl,
	resolveOpenAICompatKey,
	resolveOpenAICompatModel,
	resolveOpenAICompatRoute,
} from "@providers/openai-compatible/config";
import { resolveProviderKey } from "@providers/keys";
import { cloudflareAccountAiBase, cloudflareByokCredential, cloudflareByokHeaders } from "@providers/cloudflare/credentials";
import { upstreamTestHeaders } from "@providers/shared/testing";
import { normalizeTextUsageForPricing } from "@executors/_shared/usage/text";
import { sanitizeOpenAICompatRequest } from "./provider-policy";
import { toAnthropicCitations } from "@protocols/shared/citations";
import {
	transformChatStream,
	transformChatStreamToResponses,
	transformResponsesStreamToChat,
	normalizeTerminalResponsesFrames,
	cancelledReaders,
	readUntilFailure,
	repairStreamedToolCalls,
	singleFunctionToolName,
} from "./stream-transforms";
import {
	adaptRequestFromUpstreamError,
	readErrorPayload,
} from "./retry-policy";
import { SseParser } from "@core/sse-parser";
import { readUpstreamStreamError } from "@core/stream-errors";
import {
	ANTHROPIC_REASONING_FORMAT,
	isSealedReasoningValue,
	openReasoningState,
	reasoningFormatForRoute,
	sealReasoningState,
} from "@core/reasoning-state";

const OPENAI_COMPAT_MAX_ADAPTIVE_RETRIES = 1;
const OPENAI_COMPAT_MAX_TRANSIENT_RETRIES = 1;
const OPENAI_COMPAT_TRANSIENT_RETRY_BASE_DELAY_MS = 120;
const OPENAI_COMPAT_TRANSIENT_RETRY_MAX_DELAY_MS = 600;
const OPENAI_COMPAT_MAX_RETRY_AFTER_MS = 10_000;

function shouldRetryOpenAICompatStatus(status: number): boolean {
	if (status === 408 || status === 409 || status === 429) return true;
	return status >= 500;
}

function parseRetryAfterMs(value: string | null): number | null {
	if (!value) return null;
	const trimmed = value.trim();
	if (!trimmed) return null;

	const seconds = Number(trimmed);
	if (Number.isFinite(seconds) && seconds >= 0) {
		return Math.min(Math.round(seconds * 1000), OPENAI_COMPAT_MAX_RETRY_AFTER_MS);
	}

	const at = Date.parse(trimmed);
	if (!Number.isFinite(at)) return null;
	const delta = at - Date.now();
	if (delta <= 0) return 0;
	return Math.min(delta, OPENAI_COMPAT_MAX_RETRY_AFTER_MS);
}

async function sleep(ms: number): Promise<void> {
	if (ms <= 0) return;
	await new Promise((resolve) => setTimeout(resolve, ms));
}

// Providers that keep prompt caches per replica and route on a session header, by the
// header each one documents. The value is the workspace-namespaced cache key, never the
// raw client key.
// - Fireworks: https://docs.fireworks.ai/guides/prompt-caching
// - Cloudflare: https://developers.cloudflare.com/workers-ai/features/prompt-caching
// - Baseten: "Reuse the same x-session-affinity value for related requests to improve
//   cached input tokens reuse" (https://docs.baseten.co/inference/model-apis/pricing-and-limits)
// - Morph: "x-session-id ... Use this one: it reaches both region and worker placement"
//   (https://docs.morphllm.com/sdk/components/caching)
const SESSION_AFFINITY_HEADERS: ReadonlyMap<string, string> = new Map([
	["fireworks", "x-session-affinity"],
	["cloudflare", "x-session-affinity"],
	["baseten", "x-session-affinity"],
	["morph", "x-session-id"],
]);

export function sessionAffinityHeaders(args: Pick<ExecutorExecuteArgs, "providerId" | "meta">): Record<string, string> {
	const key = args.meta?.cacheAffinityKey;
	if (typeof key !== "string" || key.length === 0) return {};
	const header = SESSION_AFFINITY_HEADERS.get(String(args.providerId ?? "").trim().toLowerCase());
	return header ? { [header]: key } : {};
}

export type OpenAIWirePolicy = {
	transport?: typeof fetch;
	forceChat?: boolean;
	useClientStreamingMode?: boolean;
	transientRetries?: 0 | 1;
	urlProviderId?: string;
	emptyDoneBehavior?: "length";
	/** Reads the successful upstream body through a provider receipt check (EmpirioLabs). */
	tapReceipt?: (res: Response, requestBody: string) => { response: Response; receipt: Promise<ProviderReceiptCheck> };
};

export async function executeOpenAIWire(
	args: ExecutorExecuteArgs,
	policy: OpenAIWirePolicy = {},
): Promise<ExecutorResult> {
	// Resolve API key (gateway or BYOK)
	const keyInfo = args.privateEndpoint
		? resolveProviderKey(
			{ providerId: args.providerId, byokMeta: args.byokMeta },
			() => undefined,
		)
		: resolveOpenAICompatKey({
			providerId: args.providerId,
			byokMeta: args.byokMeta,
		} as any);

	// A Cloudflare BYOK key runs on the customer's own account with their token.
	const cloudflareByok = args.providerId === "cloudflare" && !args.privateEndpoint
		? cloudflareByokCredential(keyInfo)
		: null;

	// Choose endpoint based on provider capabilities
	const modelForRouting = resolveOpenAICompatModel(
		args.providerId,
		args.providerModelSlug?.trim() || args.ir.model,
	);
	const defaultRoute = args.privateEndpoint
		? (args.privateEndpoint.supportsResponses ? "responses" : "chat")
		: resolveOpenAICompatRoute(args.providerId, modelForRouting);
	let route: "responses" | "chat" = policy.forceChat ? "chat" : defaultRoute;

	const endpointForRoute = (targetRoute: "responses" | "chat") =>
		targetRoute === "responses" ? "/responses" : "/chat/completions";

	// Audio given by URL is downloaded and sent as base64 input_audio.
	const inlinedAudio = await inlineAudioUrlsForProvider(args.ir, args);
	if (inlinedAudio.ok === false) return inlinedAudio.result;
	const encodeIr = await withScopedPromptCacheKey(inlinedAudio.ir, args, keyInfo.source);

	const buildPayloadForRoute = (targetRoute: "responses" | "chat"): Record<string, any> => {
		const requestPayload = targetRoute === "responses"
			? irToOpenAIResponses(encodeIr, modelForRouting, args.providerId, args.capabilityParams)
			: irToOpenAIChat(encodeIr, modelForRouting, args.providerId, args.capabilityParams);

		const upstreamStream = policy.useClientStreamingMode ? args.ir.stream : true;
		const payload: Record<string, any> = {
			...requestPayload,
			stream: upstreamStream,
		};
		// Never re-add stream_options for providers whose profile rejects it
		// (their quirks have already removed any client value).
		if (
			targetRoute === "chat" &&
			upstreamStream &&
			args.providerId !== "ai21" &&
			args.providerId !== "mancer" &&
			providerAcceptsStreamOptions(args.providerId)
		) {
			payload.stream_options = {
				...(payload.stream_options ?? {}),
				include_usage: true,
			};
		}
		return payload;
	};

	const sendPayload = async (
		targetRoute: "responses" | "chat",
		payload: Record<string, any>,
	) => {
		const requestBuildStartMs = Date.now();
		const sanitized = sanitizeOpenAICompatRequest({
			providerId: args.providerId,
			route: targetRoute,
			model: modelForRouting,
			request: payload,
		});
		const requestBody = JSON.stringify(sanitized.request);
		if (args.meta.debug?.enabled && sanitized.dropped.length > 0) {
			console.log("[gateway-debug] provider request sanitized", {
				provider: args.providerId,
				route: targetRoute,
				dropped: sanitized.dropped,
			});
		}
		try {
			(args.ir as any).rawRequest = sanitized.request;
		} catch {
			// ignore if readonly
		}

		const fetchStartMs = Date.now();
		const bytePlusMcpBeta = args.providerId === "byteplus"
			&& Array.isArray(sanitized.request.tools)
			&& sanitized.request.tools.some((tool: any) => tool?.type === "mcp");
		const upstreamUrl = args.privateEndpoint
			? `${args.privateEndpoint.baseUrl.replace(/\/+$/, "")}${endpointForRoute(targetRoute)}`
			: cloudflareByok
				? `${cloudflareAccountAiBase(cloudflareByok.accountId)}/v1${endpointForRoute(targetRoute)}`
				: openAICompatUrl(
					policy.urlProviderId ?? args.providerId,
					endpointForRoute(targetRoute),
					modelForRouting,
				);
		const upstreamHeaders = args.privateEndpoint
			? {
				Authorization: `Bearer ${keyInfo.key}`,
				"Content-Type": "application/json",
				...upstreamTestHeaders(args.meta),
			}
			: openAICompatHeaders(args.providerId, keyInfo.key, {
				...upstreamTestHeaders(args.meta),
				...sessionAffinityHeaders(args),
				...signatureRequestHeaders(args.providerId, args.meta.moonshotNonce),
				...(bytePlusMcpBeta ? { "ark-beta-mcp": "true" } : {}),
			});
		const response = await fetchUpstream(args, upstreamUrl, {
			method: "POST",
			...(args.privateEndpoint ? { redirect: "manual" as const } : {}),
			headers: cloudflareByok ? cloudflareByokHeaders(cloudflareByok, upstreamHeaders) : upstreamHeaders,
			body: requestBody,
		}, "provider", policy.transport);

		return {
			response,
			fetchStartMs,
			requestBody,
			request: sanitized.request,
			requestBuildMs: Math.max(0, fetchStartMs - requestBuildStartMs),
			upstreamHeadersMs: Math.max(0, Date.now() - fetchStartMs),
		};
	};

	const maxTransientRetries = policy.transientRetries ?? 0;
	// With other ranked candidates waiting, a transient failure (and any
	// Retry-After of up to 10 s) is cheaper to route around than to sit out on
	// this provider, so return it and let the attempt loop fail over.
	const failOverInsteadOfRetry = args.hasAlternateCandidates === true;

	const sendPayloadWithRetry = async (
		targetRoute: "responses" | "chat",
		payload: Record<string, any>,
	) => {
		let delayMs = OPENAI_COMPAT_TRANSIENT_RETRY_BASE_DELAY_MS;
		let totalRetryDelayMs = 0;
		for (let transientAttempt = 0; transientAttempt <= maxTransientRetries; transientAttempt += 1) {
			try {
				const result = await sendPayload(targetRoute, payload);
				const hasRetryLeft = transientAttempt < maxTransientRetries;
				if (
					!hasRetryLeft ||
					failOverInsteadOfRetry ||
					!shouldRetryOpenAICompatStatus(result.response.status)
				) {
					return {
						...result,
						transientRetryDelayMs: totalRetryDelayMs,
					};
				}

				const retryAfterMs = parseRetryAfterMs(result.response.headers.get("retry-after"));
				const sleepMs = retryAfterMs ?? delayMs;
				totalRetryDelayMs += sleepMs;
				await sleep(sleepMs);
				delayMs = Math.min(delayMs * 2, OPENAI_COMPAT_TRANSIENT_RETRY_MAX_DELAY_MS);
			} catch (error) {
				const hasRetryLeft = transientAttempt < maxTransientRetries;
				// A provider that stalled past the headers deadline would likely
				// stall again; fail over rather than wait a second deadline.
				if (!hasRetryLeft || (failOverInsteadOfRetry && error instanceof UpstreamHeadersTimeoutError)) {
					throw error;
				}
				totalRetryDelayMs += delayMs;
				await sleep(delayMs);
				delayMs = Math.min(delayMs * 2, OPENAI_COMPAT_TRANSIENT_RETRY_MAX_DELAY_MS);
			}
		}

		const finalResult = await sendPayload(targetRoute, payload);
		return {
			...finalResult,
			transientRetryDelayMs: totalRetryDelayMs,
		};
	};

	const initialPayload = buildPayloadForRoute(route);
	if (isMoonshot(args.providerId) && keyInfo.source === "gateway") {
		const denied = await checkMoonshotMedia(initialPayload, args.workspaceId);
		if (denied) return denied;
	}
	let attempt = await sendPayloadWithRetry(route, initialPayload);
	let res = attempt.response;
	let requestBody = attempt.requestBody;
	let mappedRequest = (args.meta.echoUpstreamRequest || args.meta.returnUpstreamRequest) ? requestBody : undefined;
	let requestBuildMs = attempt.requestBuildMs;
	const upstreamFetchStartMs = attempt.fetchStartMs;
	let upstreamHeadersMs = attempt.upstreamHeadersMs;
	let transientRetryDelayMs = attempt.transientRetryDelayMs;

	let adaptiveRetryCount = 0;
	while (!res.ok && adaptiveRetryCount < OPENAI_COMPAT_MAX_ADAPTIVE_RETRIES) {
		const { errorText, errorPayload } = await readErrorPayload(res);

		const adapted = adaptRequestFromUpstreamError({
			providerId: args.providerId,
			route,
			request: attempt.request,
			errorText,
			errorPayload,
		});
		if (!adapted.changed) {
			break;
		}

		if (args.meta.debug?.enabled) {
			console.log("[gateway-debug] provider request adapted from upstream error", {
				provider: args.providerId,
				route,
				status: res.status,
				dropped: adapted.dropped,
			});
		}

		attempt = await sendPayloadWithRetry(route, adapted.request);
		res = attempt.response;
		requestBody = attempt.requestBody;
		mappedRequest = (args.meta.echoUpstreamRequest || args.meta.returnUpstreamRequest) ? requestBody : undefined;
		requestBuildMs = attempt.requestBuildMs;
		upstreamHeadersMs = attempt.upstreamHeadersMs;
		transientRetryDelayMs = attempt.transientRetryDelayMs;
		adaptiveRetryCount += 1;
	}

	const bill: Bill = {
		cost_cents: 0,
		currency: "USD",
		usage: undefined,
		upstream_id: res.headers.get("x-request-id") || res.headers.get("inference-id") || undefined,
		finish_reason: null,
	};
	if (!res.ok) {
		// The model slug tells a retired or renamed route (404) from a rejected request (400)
		// without logging the provider's error body, which can echo customer content.
		console.error(`Upstream error for provider ${args.providerId}: ${res.status} ${res.statusText} (model ${modelForRouting}, route ${route})`);
		return {
			kind: "completed",
			ir: undefined,
			bill,
			upstream: res,
			keySource: keyInfo.source,
			byokKeyId: keyInfo.byokId,
			mappedRequest,
			timing: {
				requestBuildMs,
				upstreamFetchStartMs,
				upstreamHeadersMs,
				transientRetryDelayMs,
			},
		};
	}

	// The receipt covers the exact bytes on the wire, so the body is read through the tap
	// before anything parses or rewrites it. `res` stays the upstream response for logging.
	const tapped = policy.tapReceipt?.(res, requestBody);
	const body = tapped?.response ?? res;
	const providerReceipt = tapped?.receipt;

	const upstreamIsStreaming = attempt.request.stream === true;
	if (!upstreamIsStreaming) {
		const json = await body.json();
		const ir = route === "responses"
			? openAIResponsesToIR(json, args.requestId, modelForRouting, args.providerId)
			: openAIChatToIR(json, args.requestId, modelForRouting, args.providerId);
		const usageMeters = normalizeTextUsageForPricing(ir?.usage ?? json?.usage);
		if (usageMeters) bill.usage = usageMeters;
		return {
			kind: "completed",
			ir,
			bill,
			upstream: res,
			keySource: keyInfo.source,
			byokKeyId: keyInfo.byokId,
			mappedRequest,
			rawResponse: json,
			...(providerReceipt ? { providerReceipt } : {}),
			timing: {
				requestBuildMs,
				upstreamFetchStartMs,
				upstreamHeadersMs,
				transientRetryDelayMs,
			},
		};
	}

	// Handle streaming vs non-streaming
	if (args.ir.stream) {
		const stream = resolveStreamForProtocol(body, args, route);
		return {
			kind: "stream",
			stream,
			...(providerReceipt ? { providerReceipt } : {}),
			usageFinalizer: createUsageFinalizer(res, args),
			bill,
			upstream: res,
			keySource: keyInfo.source,
			byokKeyId: keyInfo.byokId,
			mappedRequest,
			timing: {
				latencyMs: undefined,
				generationMs: undefined,
				requestBuildMs,
				upstreamFetchStartMs,
				upstreamHeadersMs,
				transientRetryDelayMs,
			},
		};
	} else {
		// Buffer the stream and return complete response
		const selectedDispatchAtMs =
			args.upstreamTiming?.timingFor(res)?.dispatchAtMs ?? Date.now();
		const { ir, usage, rawResponse, firstByteMs, totalMs } = await bufferStreamToIR(
			body,
			args,
			route,
			selectedDispatchAtMs,
			policy.emptyDoneBehavior,
		);
		if (ir) {
			(ir as any).rawResponse = rawResponse;
		}

		// Calculate pricing
		const usageMeters = normalizeTextUsageForPricing(ir?.usage ?? usage);
		if (usageMeters) {
			bill.usage = usageMeters;
		}

		return {
			kind: "completed",
			ir,
			bill,
			upstream: res,
			keySource: keyInfo.source,
			byokKeyId: keyInfo.byokId,
			mappedRequest,
			rawResponse,
			...(providerReceipt ? { providerReceipt } : {}),
			timing: {
			latencyMs: firstByteMs ?? undefined,
				generationMs: totalMs,
				requestBuildMs,
				upstreamFetchStartMs,
				upstreamHeadersMs,
				transientRetryDelayMs,
			},
		};
	}
}

type StreamAdapterState = {
	requestId: string;
	providerId: string;
	/** Gateway model id of the request, recorded on sealed reasoning state. */
	model?: string | null;
	choiceStates: Map<number, { reasoningChunks: string[] }>;
	aionStates?: Map<number, any>;
};

function createStreamAdapterState(args: ExecutorExecuteArgs): StreamAdapterState {
	return {
		requestId: args.requestId,
		providerId: args.providerId,
		model: args.ir.model,
		choiceStates: new Map(),
	};
}

/**
 * Normalize Responses API SSE event names to unified format
 *
 * OpenAI sends multiple different event names for reasoning content:
 * - response.reasoning.delta (older format)
 * - response.reasoning_summary_text.delta (reasoning summaries)
 *
 * We normalize all to response.reasoning_text.delta for consistency across providers.
 * This ensures clients receive unified events regardless of which provider is used.
 *
 * @see https://platform.openai.com/docs/api-reference/responses-streaming
 */
function normalizeResponsesEvent(event: string | null): string | null {
	if (!event) return event;

	// Normalize all reasoning-related events to unified format
	if (event === "response.reasoning.delta") return "response.reasoning_text.delta";
	if (event === "response.reasoning_summary_text.delta") return "response.reasoning_text.delta";
	if (event === "response.reasoning_summary.delta") return "response.reasoning_text.delta";

	// Normalize text output events (should already be standardized, but just in case)
	if (event === "response.output.delta") return "response.output_text.delta";
	if (event === "response.text.delta") return "response.output_text.delta";

	return event;
}

export type ResolveStreamOptions = {
	/**
	 * The body is already a gateway-encoded Responses event stream: every frame
	 * is `event: <normalized name>\ndata: <JSON.stringify output>\n\n` and no
	 * frame is a chat chunk (e.g. createAnthropicToResponsesStreamTransformer).
	 * The chat->responses normaliser is a byte-identical pass for such input, so
	 * it is skipped instead of parsing and re-stringifying every frame again.
	 */
	canonicalResponsesEvents?: boolean;
};

export function resolveStreamForProtocol(
	res: Response,
	args: ExecutorExecuteArgs,
	route: "responses" | "chat",
	options?: ResolveStreamOptions,
): ReadableStream<Uint8Array> {
	if (!res.body) {
		throw new Error("openai_stream_missing_body");
	}

	const protocol = args.protocol ?? (args.endpoint === "responses" ? "openai.responses" : "openai.chat.completions");
	const state = createStreamAdapterState(args);
	const canonicalResponses = route === "responses" && options?.canonicalResponsesEvents === true;
	// A native Responses upstream reaches clients unparsed; provider quirks fix its terminal
	// response (usage) so streamed clients and billing match a buffered response.
	const body = route === "responses" && !canonicalResponses
		? normalizeTerminalResponsesFrames(res.body, args.providerId)
		: res.body;

	if (protocol === "openai.chat.completions") {
		if (route === "responses") {
			return transformResponsesStreamToChat(body, args, state);
		}
		return transformChatStream(body, args, state);
	}

	if (protocol === "openai.responses") {
		if (canonicalResponses) return body;
		return transformChatStreamToResponses(body, args, state);
	}

	if (protocol === "anthropic.messages") {
		// Always normalize through chat->responses adapter first.
		// This keeps /messages streaming compatible whether upstream emits responses events
		// or chat-completion chunks on a responses route.
		const responsesStream = canonicalResponses
			? body
			: transformChatStreamToResponses(body, args, state);
		return transformResponsesStreamToAnthropic(responsesStream, args);
	}

	// Default: passthrough (responses protocol or unknown)
	return body;
}

function transformResponsesStreamToAnthropic(
	stream: ReadableStream<Uint8Array>,
	args: ExecutorExecuteArgs,
): ReadableStream<Uint8Array> {
	const reader = stream.getReader();
	const parser = new SseParser();
	const encoder = new TextEncoder();

	const emit = (
		controller: ReadableStreamDefaultController<Uint8Array>,
		eventName: string,
		payload: any,
	) => {
		controller.enqueue(encoder.encode(`event: ${eventName}\ndata: ${JSON.stringify(payload)}\n\n`));
	};

	return new ReadableStream<Uint8Array>({
		async start(controller) {
			let upstreamError: unknown;
			let messageStarted = false;
			let nextBlockIndex = 0;
			let terminalEmitted = false;
			let latestResponse: any = null;
			type AnthropicBlock = {
				index: number;
				type: "text" | "thinking" | "tool_use";
				open: boolean;
				emittedContent: boolean;
				toolId?: string;
				toolName?: string;
				emittedCitations?: boolean;
			};
			const blocksByAlias = new Map<string, AnthropicBlock>();
			const blocks: AnthropicBlock[] = [];
			let activeBlock: AnthropicBlock | null = null;

			const aliasesFor = (value: {
				id?: unknown;
				itemId?: unknown;
				callId?: unknown;
				outputIndex?: unknown;
			}) => {
				const aliases: string[] = [];
				const add = (prefix: string, candidate: unknown) => {
					if (candidate !== undefined && candidate !== null && candidate !== "") {
						aliases.push(`${prefix}:${String(candidate)}`);
					}
				};
				add("id", value.id);
				add("id", value.itemId);
				add("call", value.callId);
				add("output", value.outputIndex);
				return aliases;
			};

			const ensureMessageStart = (response?: any) => {
				if (messageStarted) return;
				messageStarted = true;
				emit(controller, "message_start", {
					type: "message_start",
					message: {
						id: response?.nativeResponseId ?? response?.id ?? args.requestId,
						type: "message",
						role: "assistant",
						model: response?.model ?? args.providerModelSlug ?? args.ir.model,
						content: [],
						stop_reason: null,
						stop_sequence: null,
						usage: normalizeUsageToAnthropic(response?.usage),
					},
				});
			};

			const ensureBlock = (
				aliases: string[],
				type: "text" | "thinking" | "tool_use",
				tool?: { id?: string; name?: string },
			) => {
				const existing = aliases.map((alias) => blocksByAlias.get(alias)).find(Boolean);
				if (existing) {
					for (const alias of aliases) blocksByAlias.set(alias, existing);
					if (tool?.id) existing.toolId = tool.id;
					if (tool?.name) existing.toolName = tool.name;
					if (activeBlock !== existing) {
						if (activeBlock) stopBlock(activeBlock);
						activeBlock = existing.open ? existing : null;
					}
					return existing;
				}
				ensureMessageStart();
				if (activeBlock) stopBlock(activeBlock);
				const block: AnthropicBlock = {
					index: nextBlockIndex++,
					type,
					open: true,
					emittedContent: false,
					toolId: tool?.id,
					toolName: tool?.name,
				};
				blocks.push(block);
				for (const alias of aliases) blocksByAlias.set(alias, block);
				activeBlock = block;
				emit(controller, "content_block_start", {
					type: "content_block_start",
					index: block.index,
					content_block: type === "tool_use"
						? {
							type: "tool_use",
							id: block.toolId ?? `tool_${args.requestId}_${block.index}`,
							name: block.toolName ?? "tool",
							input: {},
						}
						: type === "thinking"
							? { type: "thinking", thinking: "" }
							: { type: "text", text: "" },
				});
				return block;
			};

			// Finish a reasoning item as a Messages block: Claude's own signature
			// goes out raw in a signature_delta, redacted thinking as a
			// redacted_thinking block, and other providers' state sealed.
			const completedReasoning = new Set<AnthropicBlock>();
			const completeReasoningItem = (item: any, aliases: string[]) => {
				const existing = aliases.map((alias) => blocksByAlias.get(alias)).find(Boolean);
				if (existing && completedReasoning.has(existing)) return;
				const model = args.providerModelSlug ?? args.ir.model;
				const state = openReasoningState(item?.encrypted_content, {
					format: reasoningFormatForRoute(args.providerId, model),
					kind: "encrypted",
				});
				if (state?.format === ANTHROPIC_REASONING_FORMAT && state.kind === "redacted" && !existing) {
					ensureMessageStart();
					if (activeBlock) stopBlock(activeBlock);
					const block: AnthropicBlock = { index: nextBlockIndex++, type: "thinking", open: false, emittedContent: true };
					blocks.push(block);
					for (const alias of aliases) blocksByAlias.set(alias, block);
					completedReasoning.add(block);
					emit(controller, "content_block_start", {
						type: "content_block_start",
						index: block.index,
						content_block: { type: "redacted_thinking", data: state.value },
					});
					emit(controller, "content_block_stop", { type: "content_block_stop", index: block.index });
					return;
				}
				const block = existing ?? ensureBlock(aliases, "thinking");
				completedReasoning.add(block);
				if (!block.emittedContent) {
					const text = extractOutputText(item?.content) || extractOutputText(item?.summary);
					if (text) {
						emit(controller, "content_block_delta", {
							type: "content_block_delta",
							index: block.index,
							delta: { type: "thinking_delta", thinking: text },
						});
					}
					block.emittedContent = true;
				}
				if (state && block.open) {
					const signature = state.format === ANTHROPIC_REASONING_FORMAT && state.kind === "signature"
						? state.value
						: sealReasoningState({
							format: state.format,
							kind: state.kind,
							value: state.value,
							model: state.model ?? model,
							provider: state.provider ?? args.providerId,
							...(state.callId ? { callId: state.callId } : {}),
						});
					emit(controller, "content_block_delta", {
						type: "content_block_delta",
						index: block.index,
						delta: { type: "signature_delta", signature },
					});
				}
				stopBlock(block);
			};

			// Citations go on the text block they cite. Only Claude's own citations
			// have a valid Messages form; plain URL citations are left off (see
			// toAnthropicCitations). When the cited block has already closed, they
			// wait for the end of the message and go on an empty text block of their
			// own; the gateway drops empty text blocks when the conversation is
			// replayed to Claude.
			const lateCitations: Array<Record<string, any>> = [];
			const emitCitations = (block: AnthropicBlock, annotations: unknown[]) => {
				const citations = toAnthropicCitations(annotations);
				if (citations.length === 0) return;
				block.emittedCitations = true;
				if (!block.open) {
					lateCitations.push(...citations);
					return;
				}
				for (const citation of citations) {
					emit(controller, "content_block_delta", {
						type: "content_block_delta",
						index: block.index,
						delta: { type: "citations_delta", citation },
					});
				}
			};
			const flushLateCitations = () => {
				if (lateCitations.length === 0) return;
				const index = nextBlockIndex++;
				emit(controller, "content_block_start", {
					type: "content_block_start",
					index,
					content_block: { type: "text", text: "" },
				});
				for (const citation of lateCitations.splice(0)) {
					emit(controller, "content_block_delta", {
						type: "content_block_delta",
						index,
						delta: { type: "citations_delta", citation },
					});
				}
				emit(controller, "content_block_stop", { type: "content_block_stop", index });
			};

			function stopBlock(block: { index: number; open: boolean }) {
				if (!block.open) return;
				block.open = false;
				if (activeBlock === block) activeBlock = null;
				emit(controller, "content_block_stop", {
					type: "content_block_stop",
					index: block.index,
				});
			}

			const finishMessage = (response: any) => {
				if (terminalEmitted) return;
				terminalEmitted = true;
				ensureMessageStart(response);

				const outputItems = Array.isArray(response?.output)
					? response.output
					: (Array.isArray(response?.output_items) ? response.output_items : []);
				let hasToolUse = false;
				for (let outputIndex = 0; outputIndex < outputItems.length; outputIndex += 1) {
					const item = outputItems[outputIndex];
					const itemType = String(item?.type ?? "").toLowerCase();
					if (itemType === "reasoning") {
						completeReasoningItem(item, aliasesFor({ id: item?.id, outputIndex }));
						continue;
					}
					if (itemType === "message") {
						const blockType = "text" as "text" | "thinking";
						const block = ensureBlock(aliasesFor({ id: item?.id, outputIndex }), blockType);
						if (!block.emittedContent) {
							const text = extractOutputText(item?.content) || extractRefusalText(item?.content);
							if (text) {
								emit(controller, "content_block_delta", {
									type: "content_block_delta",
									index: block.index,
									delta: blockType === "thinking"
										? { type: "thinking_delta", thinking: text }
										: { type: "text_delta", text },
								});
								block.emittedContent = true;
							}
						}
						if (!block.emittedCitations) {
							emitCitations(block, (Array.isArray(item?.content) ? item.content : [])
								.flatMap((part: any) => (part?.type === "output_text" && Array.isArray(part.annotations) ? part.annotations : [])));
						}
						stopBlock(block);
						continue;
					}

					if (itemType === "function_call" || itemType === "tool_call") {
						hasToolUse = true;
						const toolId = item?.call_id ?? item?.id ?? `tool_${outputIndex}`;
						const block = ensureBlock(aliasesFor({
							id: item?.id,
							callId: item?.call_id,
							outputIndex,
						}), "tool_use", {
							id: toolId,
							name: item?.name ?? "tool",
						});
						if (!block.emittedContent && typeof item?.arguments === "string" && item.arguments.length > 0) {
							emit(controller, "content_block_delta", {
								type: "content_block_delta",
								index: block.index,
								delta: { type: "input_json_delta", partial_json: item.arguments },
							});
							block.emittedContent = true;
						}
						stopBlock(block);
					}
				}

				for (const block of blocks) stopBlock(block);
				flushLateCitations();
				hasToolUse ||= blocks.some((block) => block.type === "tool_use");
				const usage = normalizeUsageToAnthropic(response?.usage);
				const stopReason = mapResponsesStatusToAnthropicStopReason(response, hasToolUse);
				const stopSequence = stopReason === "stop_sequence" ? readGatewayStop(response)?.sequence ?? null : null;
				// Context editing reports its applied edits on the final message_delta.
				const contextManagement = readGatewayContextManagement(response);
				emit(controller, "message_delta", {
					type: "message_delta",
					delta: {
						stop_reason: stopReason,
						stop_sequence: stopSequence,
					},
					usage,
					...(contextManagement ? { context_management: contextManagement } : {}),
				});
				emit(controller, "message_stop", { type: "message_stop" });
			};

			try {
				while (true) {
					const { value, done } = await readUntilFailure(reader, () => terminalEmitted);
					if (done) break;
					for (const frame of parser.pushBytes(value)) {
						const { event, data } = frame;
						if (!data || data === "[DONE]") continue;
						let payload: any;
						try {
							payload = JSON.parse(data);
						} catch {
							continue;
						}

						const normalizedEvent = normalizeResponsesEvent(event);
						if (normalizedEvent === "response.created") {
							latestResponse = payload?.response ?? payload;
							ensureMessageStart(latestResponse);
							continue;
						}
						if (normalizedEvent === "response.output_text.delta" && typeof payload?.delta === "string") {
							const block = ensureBlock(aliasesFor({
								itemId: payload?.item_id,
								outputIndex: payload?.output_index ?? 0,
							}), "text");
							emit(controller, "content_block_delta", {
								type: "content_block_delta",
								index: block.index,
								delta: { type: "text_delta", text: payload.delta },
							});
							block.emittedContent = true;
							continue;
						}
						// Messages has no refusal field: refusal text is the assistant's text.
						if (normalizedEvent === "response.refusal.delta" && typeof payload?.delta === "string" && payload.delta.length > 0) {
							const block = ensureBlock(aliasesFor({
								itemId: payload?.item_id,
								outputIndex: payload?.output_index ?? 0,
							}), "text");
							emit(controller, "content_block_delta", {
								type: "content_block_delta",
								index: block.index,
								delta: { type: "text_delta", text: payload.delta },
							});
							block.emittedContent = true;
							continue;
						}
						if (normalizedEvent === "response.output_text.annotation.added" && payload?.annotation) {
							const aliases = aliasesFor({
								itemId: payload?.item_id,
								outputIndex: payload?.output_index ?? 0,
							});
							const closed = aliases.map((alias) => blocksByAlias.get(alias)).find((candidate) => candidate && !candidate.open);
							emitCitations(closed ?? ensureBlock(aliases, "text"), [payload.annotation]);
							continue;
						}
						if (normalizedEvent === "response.reasoning_text.delta" && typeof payload?.delta === "string") {
							const block = ensureBlock(aliasesFor({
								itemId: payload?.item_id,
								outputIndex: payload?.output_index ?? 0,
							}), "thinking");
							emit(controller, "content_block_delta", {
								type: "content_block_delta",
								index: block.index,
								delta: { type: "thinking_delta", thinking: payload.delta },
							});
							block.emittedContent = true;
							continue;
						}
						if (normalizedEvent === "response.output_item.added") {
							const item = payload?.item;
							const itemType = String(item?.type ?? "").toLowerCase();
							if (itemType === "function_call" || itemType === "tool_call") {
								const toolId = item?.call_id ?? item?.id ?? payload?.item_id;
								ensureBlock(aliasesFor({
									id: item?.id,
									itemId: payload?.item_id,
									callId: item?.call_id,
									outputIndex: payload?.output_index,
								}), "tool_use", { id: toolId, name: item?.name });
							}
							continue;
						}
						if (normalizedEvent === "response.function_call_arguments.delta" && typeof payload?.delta === "string") {
							const toolId = payload?.call_id ?? payload?.item_id ?? payload?.output_index ?? 0;
							const block = ensureBlock(aliasesFor({
								itemId: payload?.item_id,
								callId: payload?.call_id,
								outputIndex: payload?.output_index,
							}), "tool_use", { id: payload?.call_id ?? toolId });
							emit(controller, "content_block_delta", {
								type: "content_block_delta",
								index: block.index,
								delta: { type: "input_json_delta", partial_json: payload.delta },
							});
							block.emittedContent = true;
							continue;
						}
						if (normalizedEvent === "response.output_item.done" && payload?.item?.type === "reasoning") {
							completeReasoningItem(payload.item, aliasesFor({
								id: payload.item?.id,
								itemId: payload?.item_id,
								outputIndex: payload?.output_index,
							}));
							continue;
						}
						// reasoning_text.done leaves the thinking block open: the reasoning item's
						// output_item.done follows and closes it, after adding its signature.
						if (
							normalizedEvent === "response.output_text.done" ||
							normalizedEvent === "response.output_item.done"
						) {
							const item = payload?.item;
							const block = aliasesFor({
								id: item?.id,
								itemId: payload?.item_id,
								callId: item?.call_id ?? payload?.call_id,
								outputIndex: payload?.output_index,
							}).map((alias) => blocksByAlias.get(alias)).find(Boolean);
							if (block) stopBlock(block);
							continue;
						}
						if (normalizedEvent === "error" || normalizedEvent === "response.failed") {
							// Messages clients receive a failure after output began as an
							// `error` event with no message_delta or message_stop.
							if (terminalEmitted) continue;
							const failure = readUpstreamStreamError(payload);
							emit(controller, "error", {
								type: "error",
								error: { type: anthropicStreamErrorType(failure.code), message: failure.message },
							});
							terminalEmitted = true;
							continue;
						}
						// response.incomplete is terminal too: its response carries the
						// usage and the max_output_tokens or content_filter reason.
						if (normalizedEvent === "response.completed" || normalizedEvent === "response.incomplete") {
							latestResponse = payload?.response ?? payload;
							finishMessage(latestResponse);
							continue;
						}
						if (!normalizedEvent && payload?.object === "response") {
							latestResponse = payload;
							finishMessage(payload);
						}
					}
				}
			} catch (err) {
				// A client cancel ends the read loop early; that is not a failure.
				// After message_stop (or the failure event) the Messages stream is complete: a transport
				// error then is only teardown.
				if (!cancelledReaders.has(reader) && !terminalEmitted) {
					console.error("openai compat responses->anthropic stream transform failed:", err);
					upstreamError = err;
				}
			} finally {
				if (cancelledReaders.has(reader)) return;
				// A genuine upstream failure (a reset connection) errors this stream too, so billing
				// sees a broken stream rather than an incomplete message that ended normally.
				if (upstreamError !== undefined) {
					controller.error(upstreamError);
					return;
				}
				if (messageStarted && !terminalEmitted) {
					finishMessage({ ...latestResponse, status: "incomplete" });
				}
				controller.close();
			}
		},
		// Pass a client cancel on to the stream this one reads, so the upstream stops too.
		cancel(reason) {
			cancelledReaders.add(reader);
		return reader.cancel(reason);
		},
	});
}

const ANTHROPIC_STREAM_ERROR_TYPES = new Set([
	"invalid_request_error",
	"authentication_error",
	"permission_error",
	"not_found_error",
	"request_too_large",
	"rate_limit_error",
	"api_error",
	"overloaded_error",
]);

function anthropicStreamErrorType(code: string | null): string {
	const value = String(code ?? "").toLowerCase();
	if (ANTHROPIC_STREAM_ERROR_TYPES.has(value)) return value;
	if (value.includes("overload")) return "overloaded_error";
	if (value.includes("rate_limit")) return "rate_limit_error";
	return "api_error";
}

function normalizeUsageToAnthropic(usage: any): {
	input_tokens: number;
	output_tokens: number;
	cache_read_input_tokens?: number;
	cache_creation_input_tokens?: number;
	cache_creation?: { ephemeral_5m_input_tokens: number; ephemeral_1h_input_tokens: number };
	cached_write_text_tokens_30m?: number;
	cached_write_text_tokens_12h?: number;
	server_tool_use?: Record<string, number>;
} {
	const inputTokens = Number(
		usage?.input_tokens ??
		usage?.prompt_tokens ??
		usage?.inputTokens ??
		0,
	);
	const outputTokens = Number(
		usage?.output_tokens ??
		usage?.completion_tokens ??
		usage?.outputTokens ??
		0,
	);
	const safeInput = Number.isFinite(inputTokens) ? inputTokens : 0;
	// Responses usage counts cache reads and writes inside input_tokens; Anthropic reports
	// them separately, on top of input_tokens.
	const cache = resolveCacheTokenUsage(usage, safeInput, { readSubsetDefault: true });
	const read = cache.readTokens;
	const write = cache.writeTokens;
	return {
		input_tokens: uncachedInputTokens(safeInput, cache),
		output_tokens: Number.isFinite(outputTokens) ? outputTokens : 0,
		...(typeof read === "number" ? { cache_read_input_tokens: read } : {}),
		...(typeof write === "number" ? { cache_creation_input_tokens: write } : {}),
		...(typeof cache.write5mTokens === "number" || typeof cache.write1hTokens === "number"
			? {
				cache_creation: {
					ephemeral_5m_input_tokens: cache.write5mTokens ?? 0,
					ephemeral_1h_input_tokens: cache.write1hTokens ?? 0,
				},
			}
			: {}),
		// Messages has no field for OpenAI write lifetimes; these internal meters carry the
		// split to billing and are not part of the client usage.
		...(typeof cache.write30mTokens === "number" ? { cached_write_text_tokens_30m: cache.write30mTokens } : {}),
		...(typeof cache.write12hTokens === "number" ? { cached_write_text_tokens_12h: cache.write12hTokens } : {}),
		// Messages usage has its own server_tool_use counts; billing reads web searches from it.
		...(usage?.server_tool_use && typeof usage.server_tool_use === "object" ? { server_tool_use: usage.server_tool_use } : {}),
	};
}

function extractOutputText(content: any): string {
	if (!Array.isArray(content)) return "";
	return content
		.map((part) => extractTextPart(part))
		.filter((part) => part.length > 0)
		.join("");
}

function extractRefusalText(content: any): string {
	if (!Array.isArray(content)) return "";
	return content
		.map((part) => (part?.type === "refusal" && typeof part.refusal === "string" ? part.refusal : ""))
		.join("");
}

function extractTextPart(part: any): string {
	if (!part || typeof part !== "object") return "";
	if (typeof part.text === "string") return part.text;
	if (part.type === "output_text" && typeof part.text === "string") return part.text;
	return "";
}

function mapResponsesStatusToAnthropicStopReason(
	response: any,
	hasToolUse: boolean,
): AnthropicStopReason | null {
	const status = String(response?.status ?? "").toLowerCase();
	if (status === "failed") return null;
	// An incomplete response wins over a tool call: the call's arguments may have been cut
	// off (max_output_tokens), and reporting tool_use would invite the client to run them.
	if (status === "incomplete") {
		const reason = String(response?.incomplete_details?.reason ?? "").toLowerCase();
		if (reason.includes("stop_sequence")) return "stop_sequence";
		if (reason.includes("content")) return "refusal";
		if (readGatewayStop(response)?.reason === "model_context_window_exceeded") return "model_context_window_exceeded";
		return "max_tokens";
	}
	if (hasToolUse) return "tool_use";
	// Responses has no status for Anthropic's stop_sequence, pause_turn or refusal;
	// the canonical stream carries them internally (core/finish-reason.ts).
	const gatewayStop = readGatewayStop(response);
	if (gatewayStop) {
		return anthropicStopReasonFor(normalizeFinishReason(gatewayStop.reason).finishReason, gatewayStop.reason);
	}
	if (responsesOutputHasRefusal(response)) return "refusal";
	return "end_turn";
}

export async function bufferStreamToIR(
	res: Response,
	args: ExecutorExecuteArgs,
	route: "responses" | "chat",
	upstreamStartMs: number,
	emptyDoneBehavior?: "length",
): Promise<{ ir: IRChatResponse; usage: any; rawResponse: any; firstByteMs: number | null; totalMs: number }> {
	if (!res.body) {
		throw new Error("openai_stream_missing_body");
	}

	const reader = res.body.getReader();
	const parser = new SseParser();
	let finalResponse: any = null;
	let sawDone = false;
	const mistralStreamState = isMistralProvider(args.providerId) ? createStreamAdapterState(args) : null;
	const applyStreamPayload = (payload: any) => {
		if (mistralStreamState) normalizeMistralStreamChunk(payload, mistralStreamState);
		// Responses API sends response in payload.response
		if (route === "responses" && payload?.response) {
			finalResponse = payload.response;
		}
		// Some providers return chat completions even on /responses
		else if (route === "responses" && Array.isArray(payload?.choices)) {
			finalResponse = accumulateChatCompletion(finalResponse, payload);
		}
		// Chat Completions streaming: accumulate chunks into final response
		else if (route === "chat") {
			finalResponse = accumulateChatCompletion(finalResponse, payload);
		}
	};

	let firstByteMs: number | null = null;
	let terminalAtMs: number | null = null;
	while (true) {
		const { value, done } = await reader.read();
		if (done) break;
		for (const frame of parser.pushBytes(value)) {
			const data = frame.data;
			if (!data) continue;
			if (data === "[DONE]") {
				sawDone = true;
				continue;
			}

			let payload: any;
			try {
				payload = JSON.parse(data);
			} catch {
				continue;
			}
			if (firstByteMs === null) {
				firstByteMs = Math.max(0, Date.now() - upstreamStartMs);
			}
			applyStreamPayload(payload);
			if (
				payload?.type === "response.completed" ||
				payload?.type === "response.incomplete" ||
				payload?.response?.status === "completed" ||
				payload?.response?.status === "incomplete" ||
				payload?.choices?.some?.((choice: any) => choice?.finish_reason != null)
			) {
				terminalAtMs = Date.now();
			}
		}
	}
	// Text after the last frame boundary; a provider that ignored stream=true
	// returns its whole JSON body here.
	const trailing = parser.pendingText().trim();
	for (const frame of parser.flush()) {
		const data = frame.data;
		if (data === "[DONE]") {
			sawDone = true;
		} else if (data) {
			try {
				const payload = JSON.parse(data);
				applyStreamPayload(payload);
			} catch {
				// Fall through to raw JSON parse below when applicable.
			}
		}
	}

	if (!finalResponse) {
		// Some providers ignore stream=true and return a regular JSON response body.
		const fallbackText = trailing;
		if (fallbackText) {
			try {
				const parsed = JSON.parse(fallbackText);
				if (route === "responses" && parsed?.response) {
					finalResponse = parsed.response;
				} else {
					finalResponse = parsed;
				}
			} catch {
				// Keep existing error path below.
			}
		}
	}

	if (!finalResponse) {
		if (route === "chat" && sawDone && emptyDoneBehavior === "length") {
			finalResponse = {
				id: args.requestId,
				object: "chat.completion",
				created: Math.floor(Date.now() / 1000),
				model: args.providerModelSlug ?? args.ir.model,
				choices: [{
					index: 0,
					message: { role: "assistant", content: "" },
					finish_reason: "length",
				}],
			};
		}
	}

	if (!finalResponse) {
		console.error(`Missing final response for provider ${args.providerId}, route: ${route}, buf length: ${trailing.length}`);
		throw new Error("openai_stream_missing_response");
	}

	finaliseChatAudio(finalResponse);
	const isChatLikeResponse = isChatCompletionResponse(finalResponse);
	// Same repair as the streamed path: Together gpt-oss streams later calls with an empty id and no name.
	if (isChatLikeResponse) {
		repairStreamedToolCalls(finalResponse, (choiceIndex, toolIndex) => `call_${args.requestId}_${choiceIndex}_${toolIndex}`, singleFunctionToolName(args.ir.tools));
	}

	// Convert to IR using appropriate transformer
	const ir = route === "responses"
		? (isChatLikeResponse ? openAIChatToIR(finalResponse, args.requestId, args.ir.model, args.providerId) : openAIResponsesToIR(finalResponse, args.requestId, args.ir.model, args.providerId))
		: openAIChatToIR(finalResponse, args.requestId, args.ir.model, args.providerId);

	const totalMs = Math.max(0, (terminalAtMs ?? Date.now()) - upstreamStartMs);
	return {
		ir,
		usage: finalResponse.usage,
		rawResponse: finalResponse,
		firstByteMs,
		totalMs,
	};
}

/**
 * Create finalizer for streaming responses
 * This is called after the stream completes to get final usage
 */
function createUsageFinalizer(
	res: Response,
	args: ExecutorExecuteArgs,
): () => Promise<Bill | null> {
	return async () => {
		// For streaming, we don't have final usage until the stream completes
		// This is handled by the existing streaming infrastructure in pipeline/after/stream.ts
		// For now, return null and let the existing finalizer handle it
		return null;
	};
}

function isChatCompletionResponse(payload: any): boolean {
	if (!payload || !Array.isArray(payload.choices)) return false;
	return payload.choices.some((choice: any) => choice?.message || choice?.delta);
}

function parseUsageNumber(value: unknown): number | undefined {
	if (typeof value === "number" && Number.isFinite(value)) return value;
	if (typeof value === "string" && value.trim() !== "") {
		const parsed = Number(value);
		if (Number.isFinite(parsed)) return parsed;
	}
	return undefined;
}

function mergeUsageDetails(prev: any, next: any): any {
	if (!prev || typeof prev !== "object") return next;
	if (!next || typeof next !== "object") return prev;
	const merged: Record<string, any> = { ...prev, ...next };
	const keys = new Set<string>([
		...Object.keys(prev),
		...Object.keys(next),
	]);
	for (const key of keys) {
		const prevValue = parseUsageNumber(prev[key]);
		const nextValue = parseUsageNumber(next[key]);
		if (prevValue == null && nextValue == null) continue;
		if (prevValue == null) {
			merged[key] = nextValue;
			continue;
		}
		if (nextValue == null) {
			merged[key] = prevValue;
			continue;
		}
		merged[key] = Math.max(prevValue, nextValue);
	}
	return merged;
}

function mergeUsageSnapshots(prev: any, next: any): any {
	if (!prev || typeof prev !== "object") return next;
	if (!next || typeof next !== "object") return prev;

	const merged: Record<string, any> = { ...prev, ...next };
	const numericFields = [
		"prompt_tokens",
		"completion_tokens",
		"total_tokens",
		"input_tokens",
		"output_tokens",
		"input_text_tokens",
		"output_text_tokens",
	];
	for (const field of numericFields) {
		const prevValue = parseUsageNumber(prev[field]);
		const nextValue = parseUsageNumber(next[field]);
		if (prevValue == null && nextValue == null) continue;
		if (prevValue == null) {
			merged[field] = nextValue;
			continue;
		}
		if (nextValue == null) {
			merged[field] = prevValue;
			continue;
		}
		merged[field] = Math.max(prevValue, nextValue);
	}

	const detailFields = [
		"input_tokens_details",
		"output_tokens_details",
		"prompt_tokens_details",
		"completion_tokens_details",
	];
	for (const field of detailFields) {
		merged[field] = mergeUsageDetails(prev[field], next[field]);
		if (!merged[field] || typeof merged[field] !== "object") {
			delete merged[field];
		}
	}

	const inputTokens = parseUsageNumber(merged.input_tokens) ?? parseUsageNumber(merged.prompt_tokens) ?? 0;
	const outputTokens = parseUsageNumber(merged.output_tokens) ?? parseUsageNumber(merged.completion_tokens) ?? 0;
	const minTotal = inputTokens + outputTokens;
	const mergedTotal = parseUsageNumber(merged.total_tokens);
	if (mergedTotal == null || mergedTotal < minTotal) {
		merged.total_tokens = minTotal;
	}

	// Reconcile conflicting aliases only when both aliases are already present.
	// Do not synthesize new alias fields into raw upstream payloads.
	const inputAliasA = parseUsageNumber(merged.input_tokens);
	const inputAliasB = parseUsageNumber(merged.prompt_tokens);
	if (inputAliasA != null && inputAliasB != null) {
		const canonical = Math.max(inputAliasA, inputAliasB);
		merged.input_tokens = canonical;
		merged.prompt_tokens = canonical;
	}

	const outputAliasA = parseUsageNumber(merged.output_tokens);
	const outputAliasB = parseUsageNumber(merged.completion_tokens);
	if (outputAliasA != null && outputAliasB != null) {
		const canonical = Math.max(outputAliasA, outputAliasB);
		merged.output_tokens = canonical;
		merged.completion_tokens = canonical;
	}

	return merged;
}

const CHAT_AUDIO_DATA_CHUNKS = Symbol("chatAudioDataChunks");

/**
 * OpenAI streams Chat audio output as `choices[].delta.audio` pieces: the id and
 * expires_at once, and base64 `data` and `transcript` in fragments
 * (https://platform.openai.com/docs/api-reference/chat-streaming/streaming).
 */
function appendChatAudioDelta(message: any, delta: any): void {
	const audio = message.audio && typeof message.audio === "object" ? message.audio : (message.audio = {});
	if (typeof delta.id === "string" && delta.id) audio.id = delta.id;
	if (typeof delta.expires_at === "number") audio.expires_at = delta.expires_at;
	if (typeof delta.transcript === "string") audio.transcript = (audio.transcript ?? "") + delta.transcript;
	if (typeof delta.data === "string" && delta.data) {
		(audio[CHAT_AUDIO_DATA_CHUNKS] ??= []).push(delta.data);
	}
}

/** Each base64 fragment is encoded on its own, so padded fragments are re-encoded as one. */
export function joinBase64Chunks(chunks: string[]): string {
	if (chunks.slice(0, -1).every((chunk) => chunk.length % 4 === 0 && !chunk.includes("="))) {
		return chunks.join("");
	}
	let binary = "";
	for (const chunk of chunks) binary += atob(chunk);
	return btoa(binary);
}

function finaliseChatAudio(response: any): void {
	for (const choice of Array.isArray(response?.choices) ? response.choices : []) {
		const audio = choice?.message?.audio;
		const chunks: string[] | undefined = audio?.[CHAT_AUDIO_DATA_CHUNKS];
		if (!chunks) continue;
		audio.data = joinBase64Chunks(chunks);
		delete audio[CHAT_AUDIO_DATA_CHUNKS];
	}
}

function accumulateChatCompletion(finalResponse: any, payload: any): any {
	if (!payload || !Array.isArray(payload?.choices)) {
		if (payload?.usage && finalResponse) {
			finalResponse.usage = mergeUsageSnapshots(finalResponse.usage, payload.usage);
		}
		return finalResponse;
	}

	let response = finalResponse;
	if (!response) {
		response = {
			id: payload.id,
			object: payload.object ?? "chat.completion",
			created: payload.created,
			model: payload.model,
			choices: [],
		};
	}

	for (const chunk of payload.choices) {
		const idx = chunk.index || 0;
		if (!response.choices[idx]) {
			response.choices[idx] = {
				index: idx,
				message: { role: "assistant", content: "" },
				finish_reason: null,
			};
		}
		const choice = response.choices[idx];

		if (chunk.message) {
			const message = chunk.message;
			const previousMessage = choice.message ?? { role: "assistant", content: "" };
			choice.message = {
				role: message.role || previousMessage.role || "assistant",
				content: message.content ?? previousMessage.content ?? "",
				...(message.tool_calls ? { tool_calls: message.tool_calls } : {}),
				...(message.reasoning_content ? { reasoning_content: message.reasoning_content } : previousMessage.reasoning_content ? { reasoning_content: previousMessage.reasoning_content } : {}),
				...(message.reasoning ? { reasoning: message.reasoning } : previousMessage.reasoning ? { reasoning: previousMessage.reasoning } : {}),
				...(Array.isArray(message.images) ? { images: message.images } : Array.isArray(previousMessage.images) ? { images: previousMessage.images } : {}),
				...(Array.isArray(message.audios) ? { audios: message.audios } : Array.isArray(previousMessage.audios) ? { audios: previousMessage.audios } : {}),
				...(message.audio && typeof message.audio === "object" ? { audio: message.audio } : previousMessage.audio ? { audio: previousMessage.audio } : {}),
				...(Array.isArray(message._contentParts)
					? { _contentParts: message._contentParts }
					: Array.isArray(previousMessage._contentParts)
						? { _contentParts: previousMessage._contentParts }
						: {}),
			};
		}

		// A chunk-list delta (Mistral ThinkChunk + TextChunk) splits into text and
		// reasoning; appending the list to the string would give "[object Object]".
		const contentChunks = splitContentChunks(chunk.delta?.content);
		if (contentChunks) {
			if (contentChunks.text) choice.message.content = (choice.message.content || "") + contentChunks.text;
			if (contentChunks.reasoning) {
				choice.message.reasoning_content = (choice.message.reasoning_content || "") + contentChunks.reasoning;
			}
		} else if (chunk.delta?.content) {
			choice.message.content = (choice.message.content || "") + chunk.delta.content;
		}
		if (chunk.delta?.reasoning_content) {
			choice.message.reasoning_content =
				(choice.message.reasoning_content || "") + chunk.delta.reasoning_content;
		}
		if (chunk.delta?.reasoning) {
			choice.message.reasoning =
				(choice.message.reasoning || "") + chunk.delta.reasoning;
		}
		// Keep reasoning state the gateway sealed into stream deltas (Mistral
		// ThinkChunk signatures) for the final response.
		if (Array.isArray(chunk.delta?.reasoning_details)) {
			const sealedDetails = chunk.delta.reasoning_details.filter((entry: any) =>
				isSealedReasoningValue(entry?.signature) || isSealedReasoningValue(entry?.data));
			if (sealedDetails.length > 0) {
				choice.message.reasoning_details = [...(choice.message.reasoning_details ?? []), ...sealedDetails];
			}
		}
		if (chunk.delta?.tool_calls) {
			if (!choice.message.tool_calls) choice.message.tool_calls = [];
			// Accumulate tool calls
			for (const tcDelta of chunk.delta.tool_calls) {
				const tcIdx = tcDelta.index || 0;
				if (!choice.message.tool_calls[tcIdx]) {
					choice.message.tool_calls[tcIdx] = {
						id: tcDelta.id || "",
						type: "function",
						function: { name: "", arguments: "" },
					};
				}
				const tc = choice.message.tool_calls[tcIdx];
				if (tcDelta.id) tc.id = tcDelta.id;
				if (tcDelta.function?.name) tc.function.name += tcDelta.function.name;
				if (tcDelta.function?.arguments) tc.function.arguments += tcDelta.function.arguments;
			}
		}
		if (Array.isArray(chunk.delta?.images) && chunk.delta.images.length > 0) {
			if (!Array.isArray(choice.message.images)) {
				choice.message.images = [];
			}
			choice.message.images.push(...chunk.delta.images);
		}
		if (Array.isArray(chunk.delta?.audios) && chunk.delta.audios.length > 0) {
			if (!Array.isArray(choice.message.audios)) {
				choice.message.audios = [];
			}
			choice.message.audios.push(...chunk.delta.audios);
		}
		if (chunk.delta?.audio && typeof chunk.delta.audio === "object") {
			appendChatAudioDelta(choice.message, chunk.delta.audio);
		}
		if (chunk.finish_reason) {
			choice.finish_reason = chunk.finish_reason;
		}
		if (chunk.logprobs) {
			choice.logprobs = chunk.logprobs;
		}
	}

	if (payload?.usage) {
		response.usage = mergeUsageSnapshots(response.usage, payload.usage);
	}

	return response;
}
