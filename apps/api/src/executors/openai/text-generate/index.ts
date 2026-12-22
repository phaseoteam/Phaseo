// Purpose: Executor for openai / text-generate.
// Why: Isolates provider-specific behavior per capability.
// How: Transforms IR to OpenAI-compatible APIs and normalizes usage.

import type { IRChatRequest, IRReasoning } from "@core/ir";
import { isOpenAIHostedToolType } from "@core/nativeTools";
import { withScopedPromptCacheKey } from "@executors/_shared/text-generate/prompt-cache";
import type { ExecutorExecuteArgs, ExecutorResult, Bill, ProviderExecutor } from "@executors/types";
import { fetchUpstream } from "@executors/_shared/timing/upstream";
import { normalizeTextUsageForPricing } from "@executors/_shared/usage/text";
import {
	capabilitySupportsReasoning,
	ensureEncryptedReasoningInclude,
	irToOpenAIResponses,
	openAIResponsesToIR,
} from "@executors/_shared/text-generate/openai-compat/transform";
import { irToOpenAIChat, openAIChatToIR } from "@executors/_shared/text-generate/openai-compat/transform-chat";
import { bufferStreamToIR, resolveStreamForProtocol } from "@executors/_shared/text-generate/openai-compat";
import { sanitizeOpenAICompatRequest } from "@executors/_shared/text-generate/openai-compat/provider-policy";
import { irRequestsTwelveHourCache } from "@executors/_shared/text-generate/openai-compat/prompt-cache-ttl";
import {
	openAICompatHeaders,
	openAICompatUrl,
	resolveOpenAICompatKey,
	resolveOpenAICompatRoute,
} from "@providers/openai-compatible/config";
import { upstreamTestHeaders } from "@providers/shared/testing";
import { canReplayReasoning } from "@core/reasoning-state";
import { getBatchFileMeta } from "@core/batch-jobs";

type ReasoningEffort = "none" | "minimal" | "low" | "medium" | "high" | "xhigh" | "max";

const REASONING_EFFORT_ORDER: ReasoningEffort[] = [
	"none",
	"minimal",
	"low",
	"medium",
	"high",
	"xhigh",
	"max",
];

const REASONING_EFFORT_TO_PERCENT: Record<ReasoningEffort, number> = {
	none: 0.0,
	minimal: 0.15,
	low: 0.30,
	medium: 0.50,
	high: 0.75,
	xhigh: 0.90,
	max: 1.0,
};

const OPENAI_REASONING_EFFORT_SUPPORT: Record<string, Set<ReasoningEffort>> = {
	"gpt-5": new Set(["minimal", "low", "medium", "high"]),
	// gpt-5-pro "defaults to (and only supports) reasoning.effort: high".
	"gpt-5-pro": new Set(["high"]),
	"gpt-5-pro-preview": new Set(["high"]),
	"gpt-5.1": new Set(["none", "minimal", "low", "medium", "high"]),
	"gpt-5.1-codex-max": new Set(["none", "minimal", "low", "medium", "high", "xhigh"]),
	"gpt-5.2": new Set(["none", "minimal", "low", "medium", "high", "xhigh"]),
	"gpt-5.2-codex": new Set(["none", "minimal", "low", "medium", "high", "xhigh"]),
	"gpt-5.2-pro": new Set(["medium", "high", "xhigh"]),
	"gpt-5.3": new Set(["none", "minimal", "low", "medium", "high", "xhigh"]),
	"gpt-5.3-codex": new Set(["low", "medium", "high", "xhigh"]),
	"gpt-5.4": new Set(["none", "low", "medium", "high", "xhigh"]),
	"gpt-5.4-mini": new Set(["none", "low", "medium", "high", "xhigh"]),
	"gpt-5.4-nano": new Set(["none", "low", "medium", "high", "xhigh"]),
	"gpt-5.4-pro": new Set(["medium", "high", "xhigh"]),
	// https://developers.openai.com/api/docs/models/gpt-5.5 and /gpt-5.5-pro
	"gpt-5.5": new Set(["none", "low", "medium", "high", "xhigh"]),
	"gpt-5.5-pro": new Set(["medium", "high", "xhigh"]),
	"gpt-5.6-luna": new Set(["none", "low", "medium", "high", "xhigh", "max"]),
	"gpt-5.6-luna-pro": new Set(["none", "low", "medium", "high", "xhigh", "max"]),
	"gpt-5.6-sol": new Set(["none", "low", "medium", "high", "xhigh", "max"]),
	"gpt-5.6-sol-pro": new Set(["none", "low", "medium", "high", "xhigh", "max"]),
	"gpt-5.6-terra": new Set(["none", "low", "medium", "high", "xhigh", "max"]),
	"gpt-5.6-terra-pro": new Set(["none", "low", "medium", "high", "xhigh", "max"]),
	"gpt-6-astra": new Set(["low", "medium", "high", "xhigh", "max"]),
	"gpt-6-astra-pro": new Set(["low", "medium", "high", "xhigh", "max"]),
	"gpt-6-luna": new Set(["none", "low", "medium", "high", "xhigh", "max"]),
	"gpt-6-luna-pro": new Set(["none", "low", "medium", "high", "xhigh", "max"]),
	"gpt-6-sol": new Set(["none", "low", "medium", "high", "xhigh", "max"]),
	"gpt-6-sol-pro": new Set(["none", "low", "medium", "high", "xhigh", "max"]),
	"gpt-6.1-sol": new Set(["low", "medium", "high", "xhigh", "max"]),
	"gpt-6.1-sol-pro": new Set(["low", "medium", "high", "xhigh", "max"]),
	// https://developers.openai.com/api/docs/models/gpt-6.1-terra
	"gpt-6.1-terra": new Set(["none", "low", "medium", "high", "xhigh", "max"]),
	"gpt-6.1-terra-pro": new Set(["low", "medium", "high", "xhigh", "max"]),
	// https://developers.openai.com/api/docs/guides/reasoning: GPT-6.2 rejects "none".
	"gpt-6.2-astra": new Set(["low", "medium", "high", "xhigh", "max"]),
	"gpt-6.2-astra-pro": new Set(["low", "medium", "high", "xhigh", "max"]),
	"gpt-6.2-sol": new Set(["low", "medium", "high", "xhigh", "max"]),
	"gpt-6.2-sol-pro": new Set(["low", "medium", "high", "xhigh", "max"]),
	"o1":new Set(["low", "medium", "high"]),
	"o1-preview": new Set(["low", "medium", "high"]),
	"o1-mini": new Set(["low", "medium", "high"]),
	"o3-mini": new Set(["low", "medium", "high"]),
};

// Models whose pages list Chat Completions as not supported (Responses and Batch only), e.g.
// https://developers.openai.com/api/docs/models/gpt-5.5-pro and /gpt-5.3-codex. A dated
// snapshot of the same model matches too.
const OPENAI_RESPONSES_ONLY_MODELS = /^(?:gpt-5(?:\.[245])?-pro|o1-pro|o3-pro|gpt-5\.3-codex)(?:-\d{4}-\d{2}-\d{2})?$/;

// GPT-6 models whose Chat Completions requests with tools must go to Responses.
const OPENAI_GPT6_RESPONSES_TOOL_MODELS = /^gpt-6-(?:astra|sol|luna)(?:-\d{4}-\d{2}-\d{2})?$/;

// Chat Completions fields with no CreateResponse property
// (https://raw.githubusercontent.com/openai/openai-openapi/main/openapi.yaml).
const OPENAI_CHAT_ONLY_FIELDS = ["stop", "seed", "frequency_penalty", "presence_penalty", "logit_bias"] as const;

const OPENAI_WEBSOCKET_RECOVERABLE_ERRORS = new Set([
	"session_timeout",
	"concurrency_limit_exceeded",
	"websocket_connection_limit_reached",
]);
const OPENAI_WEBSOCKET_MAX_RECONNECTS = 1;
const OPENAI_WEBSOCKET_HANDSHAKE_MAX_RETRIES = 1;
const OPENAI_INTERNAL_REQUEST_ID_METADATA_KEY = "phaseo_request_id";

function isOpenAIProviderOffer(providerId: string): boolean {
	return providerId === "openai" || providerId === "openai-eu";
}

function buildOpenAIResponsesWebSocketUrl(providerId: string): string {
	// Cloudflare Workers WebSocket fetch upgrade expects https:// URL.
	return openAICompatUrl(providerId, "/responses");
}

function normalizeResponsesRequestForWebSocket(request: Record<string, any>): Record<string, any> {
	const next: Record<string, any> = { ...request };
	// WebSocket mode is realtime by default and rejects these HTTP-oriented flags.
	delete next.stream;
	delete next.stream_options;
	delete next.background;
	delete next.background_options;
	// Enforce non-store for ZDR-style behavior in gateway-managed mode.
	next.store = false;
	return next;
}

async function decodeWebSocketMessageData(data: unknown): Promise<string | null> {
	if (typeof data === "string") return data;
	if (data instanceof ArrayBuffer) {
		return new TextDecoder().decode(new Uint8Array(data));
	}
	if (ArrayBuffer.isView(data)) {
		return new TextDecoder().decode(
			new Uint8Array(data.buffer, data.byteOffset, data.byteLength),
		);
	}
	if (typeof Blob !== "undefined" && data instanceof Blob) {
		return await data.text();
	}
	return null;
}

function resolveWebSocketErrorCode(payload: any): string | null {
	if (!payload || typeof payload !== "object") return null;
	if (typeof payload.code === "string") return payload.code;
	if (typeof payload.error?.code === "string") return payload.error.code;
	return null;
}

async function createOpenAIResponsesWebSocketStream(args: {
	executorArgs: ExecutorExecuteArgs;
	providerId: string;
	key: string;
	request: Record<string, any>;
	initialBill: Bill;
}): Promise<{
	ok: true;
	upstream: Response;
	usageFinalizer: () => Promise<Bill | null>;
	mappedRequestBody: string;
} | {
	ok: false;
	upstream: Response;
	mappedRequestBody: string;
}> {
	const wsRequest = normalizeResponsesRequestForWebSocket(args.request);
	const wsEnvelope = {
		type: "response.create",
		...wsRequest,
	};
	const mappedRequestBody = JSON.stringify(wsEnvelope);

	const connectWebSocket = async (): Promise<{
		handshake: Response;
		upstreamId?: string;
		ws?: WebSocket;
	}> => {
		const baseUrl = buildOpenAIResponsesWebSocketUrl(args.providerId);
		for (let attempt = 0; attempt <= OPENAI_WEBSOCKET_HANDSHAKE_MAX_RETRIES; attempt += 1) {
			const handshake = await fetchUpstream(args.executorArgs, baseUrl, {
				headers: {
					Authorization: `Bearer ${args.key}`,
					Upgrade: "websocket",
				},
			});
			const ws = (handshake as Response & { webSocket?: WebSocket }).webSocket;
			if (handshake.status === 101 && ws) {
				ws.accept();
				return {
					handshake,
					upstreamId: handshake.headers.get("x-request-id") || undefined,
					ws,
				};
			}

			const retryable = handshake.status >= 500;
			const hasAttemptsLeft = attempt < OPENAI_WEBSOCKET_HANDSHAKE_MAX_RETRIES;
			if (!retryable || !hasAttemptsLeft) {
				return { handshake };
			}

			await new Promise((resolve) => setTimeout(resolve, 50));
		}

		// Unreachable; loop always returns.
		return { handshake: new Response(null, { status: 500 }) };
	};

	const initialConnection = await connectWebSocket();
	if (!initialConnection.ws) {
		return {
			ok: false,
			upstream: initialConnection.handshake,
			mappedRequestBody,
		};
	}
	let upstreamId = initialConnection.upstreamId;

	let settled = false;
	let finalResponsePayload: any = null;
	let finishReason: string | null = null;
	let reconnectAttempts = 0;
	let activeWs: WebSocket | null = initialConnection.ws;

	let resolveBillPromise: (value: Bill | null) => void = () => { };
	const billPromise = new Promise<Bill | null>((resolve) => {
		resolveBillPromise = resolve;
	});

	const settle = () => {
		if (settled) return;
		settled = true;

		const bill: Bill = {
			...args.initialBill,
			upstream_id:
				(typeof finalResponsePayload?.id === "string" && finalResponsePayload.id) ||
				upstreamId ||
				args.initialBill.upstream_id ||
				null,
			finish_reason: finishReason ?? args.initialBill.finish_reason ?? null,
		};

		const usageMeters = normalizeTextUsageForPricing(finalResponsePayload?.usage);
		if (usageMeters) {
			bill.usage = usageMeters;
		}

		resolveBillPromise(bill);
	};

	const encoder = new TextEncoder();
	const stream = new ReadableStream<Uint8Array>({
		start(controller) {
			const emitFrame = (payload: any) => {
				if (!payload) return;
				const eventName = typeof payload?.type === "string" ? payload.type : null;
				const encoded = JSON.stringify(payload);
				const frame = eventName
					? `event: ${eventName}\ndata: ${encoded}\n\n`
					: `data: ${encoded}\n\n`;
				try {
					controller.enqueue(encoder.encode(frame));
				} catch {
					// Downstream closed; ignore.
				}
			};

			const closeStream = () => {
				if (!settled) {
					try {
						controller.enqueue(encoder.encode("data: [DONE]\n\n"));
					} catch {
						// Ignore if downstream is already closed.
					}
				}
				try {
					controller.close();
				} catch {
					// Ignore duplicate closes.
				}
				settle();
			};

			const attachSocket = (socket: WebSocket) => {
				socket.addEventListener("message", (event: MessageEvent) => {
					void (async () => {
						if (socket !== activeWs) return;
						const text = await decodeWebSocketMessageData((event as MessageEvent).data);
						if (!text) return;

						let payload: any;
						try {
							payload = JSON.parse(text);
						} catch {
							return;
						}

						emitFrame(payload);

						const type = typeof payload?.type === "string" ? payload.type : "";
						// response.incomplete (max_output_tokens, content filter) ends the
						// response just like response.completed.
						if ((type === "response.completed" || type === "response.incomplete") && payload?.response) {
							finalResponsePayload = payload.response;
							try {
								const ir = openAIResponsesToIR(
									payload.response,
									args.executorArgs.requestId,
									(args.executorArgs.ir as IRChatRequest).model,
									args.executorArgs.providerId,
								);
								finishReason = ir?.choices?.[0]?.finishReason ?? null;
							} catch {
								finishReason = null;
							}
							closeStream();
							try {
								socket.close(1000, "response_completed");
							} catch {
								// no-op
							}
							return;
						}

						if (type === "response.failed") {
							finishReason = "error";
							closeStream();
							try {
								socket.close(1011, "response_failed");
							} catch {
								// no-op
							}
							return;
						}

						if (type === "error") {
							const errorCode = resolveWebSocketErrorCode(payload);
							const canReconnect =
								typeof errorCode === "string" &&
								OPENAI_WEBSOCKET_RECOVERABLE_ERRORS.has(errorCode) &&
								reconnectAttempts < OPENAI_WEBSOCKET_MAX_RECONNECTS;

							if (canReconnect) {
								reconnectAttempts += 1;
								const reconnect = await connectWebSocket();
								if (reconnect.ws) {
									const previous = activeWs;
									activeWs = reconnect.ws;
									if (reconnect.upstreamId) {
										upstreamId = reconnect.upstreamId;
									}
									attachSocket(reconnect.ws);
									try {
										reconnect.ws.send(mappedRequestBody);
									} catch {
										finishReason = "error";
										closeStream();
										try {
											reconnect.ws.close(1011, "reconnect_send_failed");
										} catch {
											// no-op
										}
									}
									try {
										previous?.close(1000, "reconnecting");
									} catch {
										// no-op
									}
									return;
								}
							}

							finishReason = "error";
							closeStream();
							try {
								socket.close(1011, "response_error");
							} catch {
								// no-op
							}
						}
					})();
				});

				socket.addEventListener("close", () => {
					if (socket !== activeWs) return;
					closeStream();
				});

				socket.addEventListener("error", () => {
					if (socket !== activeWs) return;
					finishReason = "error";
					closeStream();
				});
			};

			if (!activeWs) {
				finishReason = "error";
				closeStream();
				return;
			}

			attachSocket(activeWs);
			try {
				activeWs.send(mappedRequestBody);
			} catch {
				finishReason = "error";
				closeStream();
				try {
					activeWs.close(1011, "send_failed");
				} catch {
					// no-op
				}
			}
		},
		cancel() {
			settle();
			try {
				activeWs?.close(1000, "client_cancelled");
			} catch {
				// no-op
			}
		},
	});

	return {
		ok: true,
		upstream: new Response(stream, {
			status: 200,
			headers: {
				"Content-Type": "text/event-stream",
				"Cache-Control": "no-store",
			},
		}),
		usageFinalizer: () => billPromise,
		mappedRequestBody,
	};
}

function normalizeModelName(model?: string | null): string {
	if (!model) return "";
	const value = model.trim();
	if (!value) return "";
	const parts = value.split("/");
	return parts[parts.length - 1] || value;
}

function normalizeOpenAIProModelSlug(model?: string | null): {
	model: string | null;
	proMode: boolean;
} {
	const normalized = normalizeModelName(model);
	if (!normalized) return { model: model ?? null, proMode: false };
	const match = normalized.match(/^(gpt-5\.6-(?:sol|terra|luna)|gpt-6-(?:sol|luna|astra)|gpt-6\.1-(?:sol|terra)|gpt-6\.2-(?:sol|astra))-pro$/i);
	if (!match) return { model: model ?? null, proMode: false };
	return { model: match[1].toLowerCase(), proMode: true };
}

function withOpenAIProReasoningMode(
	ir: IRChatRequest,
	providerId: string,
	modelForRouting: string | null | undefined,
): IRChatRequest {
	if (!isOpenAIProviderOffer(providerId)) return ir;
	const routed = normalizeOpenAIProModelSlug(modelForRouting);
	const requested = normalizeOpenAIProModelSlug(ir.model);
	if (!routed.proMode && !requested.proMode) return ir;

	return {
		...ir,
		reasoning: {
			...(ir.reasoning ?? {}),
			mode: "pro",
		},
	};
}

function getSupportedEfforts(model: string): ReasoningEffort[] {
	const normalized = normalizeModelName(model);
	if (normalized in OPENAI_REASONING_EFFORT_SUPPORT) {
		return Array.from(OPENAI_REASONING_EFFORT_SUPPORT[normalized]).sort();
	}
	const prefixMatch = Object.entries(OPENAI_REASONING_EFFORT_SUPPORT)
		.sort(([left], [right]) => right.length - left.length)
		.find(([modelPrefix]) => normalized.startsWith(`${modelPrefix}-`) || normalized.startsWith(`${modelPrefix}_`));
	if (prefixMatch) {
		return Array.from(prefixMatch[1]).sort();
	}
	return ["low", "medium", "high"];
}

function clampEffort(requested: ReasoningEffort, supported: ReasoningEffort[]): ReasoningEffort {
	if (supported.includes(requested)) return requested;
	const supportedOrdered = REASONING_EFFORT_ORDER.filter((effort) => supported.includes(effort));
	if (supportedOrdered.length === 0) return requested;

	const requestedIndex = REASONING_EFFORT_ORDER.indexOf(requested);
	if (requestedIndex < 0) return requested;
	if (requestedIndex === 0) return supportedOrdered[0];
	if (requestedIndex >= REASONING_EFFORT_ORDER.length - 1) {
		return supportedOrdered[supportedOrdered.length - 1];
	}

	return supportedOrdered.includes("medium")
		? "medium"
		: supportedOrdered[Math.floor(supportedOrdered.length / 2)];
}

function tokensToEffort(tokens: number, maxReasoningTokens: number): ReasoningEffort {
	if (tokens <= 0 || maxReasoningTokens <= 0) return "none";
	const percent = tokens / maxReasoningTokens;
	let closest: ReasoningEffort = "medium";
	let minDiff = Infinity;
	for (const [effort, effortPercent] of Object.entries(REASONING_EFFORT_TO_PERCENT)) {
		const diff = Math.abs(percent - effortPercent);
		if (diff < minDiff) {
			minDiff = diff;
			closest = effort as ReasoningEffort;
		}
	}
	return closest;
}

function normalizeOpenAIReasoning(
	reasoning: IRReasoning | undefined,
	model: string | null | undefined,
	maxReasoningTokens?: number | null,
): IRReasoning | undefined {
	if (!reasoning) return undefined;
	const normalized: IRReasoning = { ...reasoning };
	const maxTokens = typeof maxReasoningTokens === "number" ? maxReasoningTokens : undefined;
	if (normalized.persistentDeadline) {
		delete normalized.effort;
		delete normalized.enabled;
		delete normalized.maxTokens;
		return normalized;
	}

	if (normalized.enabled === false) {
		normalized.effort = "none";
		delete normalized.maxTokens;
		delete normalized.enabled;
		return normalized;
	}

	if (!normalized.effort) {
		if (typeof normalized.maxTokens === "number" && maxTokens) {
			normalized.effort = tokensToEffort(normalized.maxTokens, maxTokens);
		} else if (normalized.enabled === true || normalized.maxTokens !== undefined || normalized.summary !== undefined) {
			normalized.effort = "medium";
		}
	}

	if (normalized.effort) {
		const supported = getSupportedEfforts(model ?? "");
		normalized.effort = clampEffort(normalized.effort as ReasoningEffort, supported);
		delete normalized.enabled;
	}

	delete normalized.maxTokens;
	return normalized;
}

function withNormalizedReasoning(
	ir: IRChatRequest,
	modelOverride?: string | null,
	capabilityParams?: Record<string, any> | null,
): IRChatRequest {
	const nextReasoning = normalizeOpenAIReasoning(
		ir.reasoning,
		modelOverride ?? ir.model,
		capabilityParams?.reasoning?.maxReasoningTokens,
	);
	if (nextReasoning === ir.reasoning) return ir;
	const next: IRChatRequest = { ...ir };
	if (nextReasoning) {
		next.reasoning = nextReasoning;
	} else {
		delete next.reasoning;
	}
	return next;
}

function withOpenAIRequestMetadata(
	ir: IRChatRequest,
	providerId: string,
	requestId: string,
	workspaceId: string,
	options?: {
		includeMetadata?: boolean;
	},
): IRChatRequest {
	if (!isOpenAIProviderOffer(providerId)) return ir;
	const includeMetadata = options?.includeMetadata !== false;
	const next: IRChatRequest = { ...ir };
	const workspaceSafetyIdentifier = typeof workspaceId === "string" && workspaceId.trim().length > 0
		? workspaceId.trim()
		: undefined;
	const safetyIdentifier = normalizeOpenAISafetyIdentifier(workspaceSafetyIdentifier);
	if (!includeMetadata) {
		delete next.metadata;
		if (safetyIdentifier) {
			next.safetyIdentifier = safetyIdentifier;
		} else {
			delete next.safetyIdentifier;
		}
		return next;
	}

	const metadata = { ...(ir.metadata ?? {}) };
	if (
		typeof metadata[OPENAI_INTERNAL_REQUEST_ID_METADATA_KEY] !== "string" ||
		metadata[OPENAI_INTERNAL_REQUEST_ID_METADATA_KEY].length === 0
	) {
		metadata[OPENAI_INTERNAL_REQUEST_ID_METADATA_KEY] = requestId;
	}

	next.metadata = metadata;
	if (safetyIdentifier) {
		next.safetyIdentifier = safetyIdentifier;
	} else {
		delete next.safetyIdentifier;
	}
	return next;
}

function normalizeOpenAISafetyIdentifier(value: string | undefined): string | undefined {
	const trimmed = value?.trim();
	if (!trimmed) return undefined;
	return trimmed.slice(0, 64);
}

function openAIRequestHeaders(
	providerId: string,
	requestId: string,
	testId?: string | null,
): Record<string, string> | undefined {
	const testHeaders = upstreamTestHeaders({ testId });
	if (!isOpenAIProviderOffer(providerId)) {
		return Object.keys(testHeaders).length > 0 ? testHeaders : undefined;
	}
	return {
		"Idempotency-Key": requestId,
		...testHeaders,
	};
}

function cherryPickIRParams(
	ir: IRChatRequest,
	capabilityParams?: Record<string, any> | null,
): IRChatRequest {
	const rawAllowlist =
		capabilityParams?.request?.allowlist ??
		capabilityParams?.request?.params ??
		capabilityParams?.params;
	let allowlist: string[] = [];
	if (Array.isArray(rawAllowlist)) {
		allowlist = rawAllowlist.filter((entry) => typeof entry === "string");
	} else if (rawAllowlist && typeof rawAllowlist === "object") {
		for (const [key, value] of Object.entries(rawAllowlist)) {
			if (key === "reasoning" && value && typeof value === "object" && !Array.isArray(value)) {
				for (const subKey of Object.keys(value)) {
					allowlist.push(`reasoning.${subKey}`);
				}
				continue;
			}
			allowlist.push(key);
		}
	}
	if (allowlist.length === 0) return ir;

	const next: IRChatRequest = {
		messages: ir.messages,
		model: ir.model,
		stream: ir.stream,
	};

	let reasoning: IRReasoning | undefined = undefined;
	let responseFormat: IRChatRequest["responseFormat"] | undefined = undefined;

	for (const entry of allowlist) {
		if (typeof entry !== "string") continue;
		if (entry.includes(".")) {
			const [root, leaf] = entry.split(".", 2);
			if (root === "reasoning") {
				reasoning ??= {};
				if (leaf === "effort") reasoning.effort = ir.reasoning?.effort;
				if (leaf === "mode") reasoning.mode = ir.reasoning?.mode;
				if (leaf === "summary") reasoning.summary = ir.reasoning?.summary;
				if (leaf === "context") reasoning.context = ir.reasoning?.context;
				if (leaf === "enabled") reasoning.enabled = ir.reasoning?.enabled;
				if (leaf === "maxTokens" || leaf === "max_tokens") reasoning.maxTokens = ir.reasoning?.maxTokens;
			}
			if (root === "responseFormat") {
				responseFormat = ir.responseFormat;
			}
			continue;
		}
		const mappedKey = (() => {
			switch (entry) {
				case "max_tokens":
				case "max_output_tokens":
					return "maxTokens";
				case "temperature":
					return "temperature";
				case "top_p":
					return "topP";
				case "top_k":
					return "topK";
				case "seed":
					return "seed";
				case "stop":
					return "stop";
				case "logit_bias":
					return "logitBias";
				case "logprobs":
					return "logprobs";
				case "top_logprobs":
					return "topLogprobs";
				case "frequency_penalty":
					return "frequencyPenalty";
				case "presence_penalty":
					return "presencePenalty";
				case "tools":
					return "tools";
				case "tool_choice":
					return "toolChoice";
				case "parallel_tool_calls":
					return "parallelToolCalls";
				case "max_tool_calls":
					return "maxToolCalls";
				case "response_format":
					return "responseFormat";
				case "background":
					return "background";
				case "service_tier":
					return "serviceTier";
				case "prompt_cache_key":
					return "promptCacheKey";
				case "prompt_cache_retention":
					return "promptCacheRetention";
				case "prompt_cache_options":
					return "promptCacheOptions";
				case "verbosity":
					return "textVerbosity";
				case "audio":
					return "audioConfig";
				case "context_management":
					return "contextManagement";
				case "safety_identifier":
					return "safetyIdentifier";
				case "user":
				case "user_id":
					return "userId";
				default:
					return entry;
			}
		})();

		if (mappedKey in ir) {
			(next as any)[mappedKey] = (ir as any)[mappedKey];
		}
	}

	if (reasoning && Object.keys(reasoning).length > 0) {
		next.reasoning = reasoning;
	}
	if (responseFormat) {
		next.responseFormat = responseFormat;
	}

	const openAIVendor = (ir.vendor as any)?.openai;
	const openAIContextManagement = ir.contextManagement
		?? openAIVendor?.context_management;
	if ((openAIVendor && typeof openAIVendor === "object") || openAIContextManagement) {
		(next as any).vendor = {
			...((next as any).vendor ?? {}),
			openai: {
				...(openAIVendor ?? {}),
				...(openAIContextManagement ? { context_management: openAIContextManagement } : {}),
			},
		};
	}

	if (ir.reasoning && !next.reasoning) {
		next.reasoning = ir.reasoning;
	}
	if (ir.reasoning?.persistentDeadline && next.reasoning) next.reasoning.persistentDeadline = ir.reasoning.persistentDeadline;

	return next;
}

/**
 * True when an assistant turn in the history carries encrypted reasoning this
 * route can continue from. Only the Responses API takes it back (Chat
 * Completions has no field for it), so such a request must go there even when
 * it does not set `reasoning` again.
 * https://platform.openai.com/docs/guides/reasoning#encrypted-reasoning-items
 */
function historyCarriesReplayableReasoning(ir: IRChatRequest, providerId: string, model: string): boolean {
	return (ir.messages ?? []).some((message) =>
		message.role === "assistant" &&
		Array.isArray(message.content) &&
		message.content.some((part) =>
			part.type === "reasoning_text" &&
			Boolean(part.encryptedContent) &&
			canReplayReasoning(
				{ format: part.reasoningFormat, model: part.reasoningModel, provider: part.reasoningProvider },
				{ providerId, model },
			)));
}

function requestsChatAudioOutput(ir: IRChatRequest): boolean {
	return ir.audioConfig != null || (Array.isArray(ir.modalities) && ir.modalities.includes("audio"));
}

async function executeOpenAIProvider(args: ExecutorExecuteArgs): Promise<ExecutorResult> {
	const requestBuildStartMs = Date.now();
	const keyInfo = resolveOpenAICompatKey({
		providerId: args.providerId,
		byokMeta: args.byokMeta,
	} as any);
	// Files uploaded with the shared OpenAI credential belong to a workspace.
	// A provider file ID alone must never grant another workspace access.
	if (keyInfo.source === "gateway") {
		const fileRefs = (args.ir as IRChatRequest).messages.flatMap((message) =>
			message.role === "tool" ? [] : message.content.flatMap<readonly [string, boolean]>((part) =>
				part.type === "responses_media" && typeof part.block.file_id === "string"
					? [[part.block.file_id, true] as const]
					: (part.type === "file" || part.type === "image") && part.source === "id"
						? [[part.data, false] as const] : []));
		const fileIds = new Map<string, boolean>();
		for (const [id, media] of fileRefs) fileIds.set(id, media || fileIds.get(id) === true);
		for (const [fileId, mediaReference] of fileIds) {
			let file;
			try {
				file = await getBatchFileMeta(args.workspaceId, fileId);
			} catch {
				return { kind: "completed", ir: undefined, bill: { cost_cents: 0, currency: "USD" }, upstream: new Response(JSON.stringify({ error: { type: "file_ownership_unavailable", message: "Unable to verify ownership of the input file." } }), { status: 503, headers: { "Content-Type": "application/json" } }), keySource: keyInfo.source, byokKeyId: keyInfo.byokId };
			}
			if (file?.provider !== "openai" || file.keySource === "byok" || (mediaReference && file.purpose !== "user_data") || file.status === "deleted") {
				return { kind: "completed", ir: undefined, bill: { cost_cents: 0, currency: "USD" }, upstream: new Response(JSON.stringify({ error: { type: "file_not_found_or_not_owned", message: "The input file was not found or is not owned by this workspace." } }), { status: 404, headers: { "Content-Type": "application/json" } }), keySource: keyInfo.source, byokKeyId: keyInfo.byokId };
			}
		}
	}

	const requestedRoutingModel = args.providerModelSlug ?? (args.ir as IRChatRequest).model;
	const normalizedRoutingModel = normalizeOpenAIProModelSlug(requestedRoutingModel);
	const modelForRouting = normalizedRoutingModel.model ?? requestedRoutingModel;
	const normalizedModel = normalizeModelName(modelForRouting).toLowerCase();
	const isCyber62 = isOpenAIProviderOffer(args.providerId) && normalizedModel === "gpt-6.2-cyber";
	if (isCyber62 && (keyInfo.source !== "byok" || args.meta.forceGatewayKey)) {
		return {
			kind: "completed", terminal: true, localClientError: true,
			upstream: Response.json({ error: { type: "invalid_request_error", code: "byok_required", message: "GPT-6.2 Cyber requires your own OpenAI key with Daybreak Red access." } }, { status: 403 }),
			bill: { cost_cents: 0, currency: "USD" },
		};
	}
	const requiresResponsesRoute = isCyber62 || normalizedModel === "gpt-6.1-sol" ||
		OPENAI_RESPONSES_ONLY_MODELS.test(normalizedModel) ||
		(normalizedModel === "gpt-6-astra" && (args.ir as IRChatRequest).serviceTier === "ultrafast");
	// GPT-6 Astra takes tools only on Responses. GPT-6 Sol and Luna take function tools on
	// Chat Completions only at reasoning_effort "none", which a request without reasoning
	// does not set (a request that sets it already goes to Responses).
	// https://developers.openai.com/api/docs/guides/latest-model
	const toolsRequireResponses = OPENAI_GPT6_RESPONSES_TOOL_MODELS.test(normalizedModel) &&
		((args.ir as IRChatRequest).tools?.length ?? 0) > 0;
	const hasAsyncTool = (args.ir as IRChatRequest).tools?.some((tool) => tool.async === true) ?? false;
	// Chat Completions defines only function and custom tools; hosted tools such
	// as web_search run on /v1/responses.
	const hasHostedTool = (args.ir as IRChatRequest).tools?.some((tool) => isOpenAIHostedToolType(tool.type)) ?? false;
	// The 12-hour prompt cache is documented on the Responses API only; Chat Completions
	// takes "30m". (Routes that cannot take 12h never get it: pipeline/execute/prompt-cache-ttl.ts.)
	// https://developers.openai.com/api/docs/guides/prompt-caching
	const requestsTwelveHourCache = irRequestsTwelveHourCache(args.ir as IRChatRequest);
	const useNativeChatRoute =
		isOpenAIProviderOffer(args.providerId) &&
		args.protocol === "openai.chat.completions" &&
		!(args.ir as IRChatRequest).reasoning &&
		!requiresResponsesRoute &&
		!toolsRequireResponses &&
		!hasAsyncTool &&
		!hasHostedTool &&
		!requestsTwelveHourCache &&
		!historyCarriesReplayableReasoning(args.ir as IRChatRequest, args.providerId, modelForRouting);
	const irWithRequestMetadata = withOpenAIRequestMetadata(
		await withScopedPromptCacheKey(args.ir as IRChatRequest, args, keyInfo.source),
		args.providerId,
		args.requestId,
		args.workspaceId,
		{ includeMetadata: !useNativeChatRoute },
	);
	const route = isOpenAIProviderOffer(args.providerId)
		? (useNativeChatRoute ? "chat" : "responses")
		: resolveOpenAICompatRoute(args.providerId, modelForRouting);
	const endpoint = route === "responses" ? "/responses" : "/chat/completions";

	const requestPayload = route === "responses"
		? irToOpenAIResponses(irWithRequestMetadata, modelForRouting, args.providerId, args.capabilityParams)
		: irToOpenAIChat(irWithRequestMetadata, modelForRouting, args.providerId, args.capabilityParams);

	if (isCyber62) requestPayload.access_programs = { cyber: "daybreak_red" };

	if (route === "responses" && isOpenAIProviderOffer(args.providerId) && args.protocol === "openai.chat.completions") {
		// Chat requests rerouted to /v1/responses (Responses-only models, reasoning) can carry
		// Chat-only fields that OpenAI's CreateResponse does not define. Logprobs have a
		// Responses form: include message.output_text.logprobs (with top_logprobs).
		for (const field of OPENAI_CHAT_ONLY_FIELDS) delete requestPayload[field];
		if (requestPayload.logprobs === true) {
			const include = Array.isArray(requestPayload.include) ? requestPayload.include : [];
			if (!include.includes("message.output_text.logprobs")) include.push("message.output_text.logprobs");
			requestPayload.include = include;
		}
		delete requestPayload.logprobs;
		// CreateResponse's stream_options only defines include_obfuscation; Chat's include_usage
		// is rejected as an unknown parameter. Responses streams always report usage.
		if (requestPayload.stream_options && typeof requestPayload.stream_options === "object") {
			const { include_usage: _includeUsage, ...responsesStreamOptions } = requestPayload.stream_options;
			if (Object.keys(responsesStreamOptions).length > 0) requestPayload.stream_options = responsesStreamOptions;
			else delete requestPayload.stream_options;
		}
	}

	// Chat audio output streams only as pcm16, and some audio models do not stream at all
	// (https://developers.openai.com/api/docs/guides/audio-chat-completions), so a
	// non-streaming audio request is sent as one: its JSON body is read by bufferStreamToIR.
	const chatAudioOutput = route === "chat" && requestsChatAudioOutput(irWithRequestMetadata);
	// A buffered background request is answered at once with a queued response (JSON). Streaming
	// it would hold the connection until the job finishes, and the 2h / 8h windows reject stream.
	const backgroundSubmit = route === "responses" && irWithRequestMetadata.background === true && !irWithRequestMetadata.stream;
	const upstreamStreams = !(chatAudioOutput && !irWithRequestMetadata.stream) && !backgroundSubmit;
	requestPayload.stream = upstreamStreams;
	// Responses requests always go upstream with store: false (documented on the
	// Responses endpoint page). Chat Completions does not store by default, so
	// store is only sent there when the client set it, and then as false.
	// Background mode keeps store: false too: OpenAI holds a background response temporarily
	// (encrypted) until it is retrieved either way (probed 2026-11-19: store:false job retrievable).
	if (route === "responses" || (args.ir as IRChatRequest).store !== undefined) requestPayload.store = false;
	if (
		route === "responses"
		&& isOpenAIProviderOffer(args.providerId)
		&& (requestPayload.reasoning || capabilitySupportsReasoning(args.capabilityParams))
	) {
		ensureEncryptedReasoningInclude(requestPayload);
	}
	if (route === "chat" && !upstreamStreams) {
		delete requestPayload.stream_options;
	} else if (route === "chat") {
		requestPayload.stream_options = {
			...(requestPayload.stream_options ?? {}),
			include_usage: true,
		};
	}
	const sanitized = sanitizeOpenAICompatRequest({
		providerId: args.providerId,
		route,
		model: modelForRouting,
		request: requestPayload,
	});
	const requestBody = JSON.stringify(sanitized.request);
	const captureRequest = Boolean(
		args.meta.returnUpstreamRequest ||
		args.meta.echoUpstreamRequest ||
		args.meta.debug?.return_upstream_request ||
		args.meta.debug?.trace,
	);
	const mappedRequest = captureRequest ? requestBody : undefined;
	const requestBuildMs = Math.max(0, Date.now() - requestBuildStartMs);
	try {
		(args.ir as any).rawRequest = sanitized.request;
	} catch {
		// ignore if readonly
	}

	const upstreamHeadersStartMs = Date.now();
	const res = await fetchUpstream(args, openAICompatUrl(args.providerId, endpoint), {
		method: "POST",
		headers: openAICompatHeaders(
			args.providerId,
			keyInfo.key,
			openAIRequestHeaders(args.providerId, args.requestId, args.meta.testId),
		),
		body: requestBody,
	});
	const upstreamHeadersMs = Math.max(0, Date.now() - upstreamHeadersStartMs);
	const selectedDispatchAtMs = args.upstreamTiming?.timingFor(res)?.dispatchAtMs ?? upstreamHeadersStartMs;

	const bill: Bill = {
		cost_cents: 0,
		currency: "USD",
		usage: undefined,
		upstream_id: res.headers.get("x-request-id") || undefined,
		finish_reason: null,
	};

	if (!res.ok) {
		console.error(`Upstream error for provider ${args.providerId}: ${res.status} ${res.statusText}`);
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
				upstreamFetchStartMs: upstreamHeadersStartMs,
				upstreamHeadersMs,
			},
		};
	}

	if (irWithRequestMetadata.stream) {
		const stream =
			useNativeChatRoute &&
			route === "chat" &&
			res.body
				? res.body
				: resolveStreamForProtocol(res, args, route);
		return {
			kind: "stream",
			stream,
			usageFinalizer: async () => null,
			bill,
			upstream: res,
			keySource: keyInfo.source,
			byokKeyId: keyInfo.byokId,
			mappedRequest,
			timing: {
				latencyMs: undefined,
				generationMs: undefined,
				requestBuildMs,
				upstreamFetchStartMs: upstreamHeadersStartMs,
				upstreamHeadersMs,
			},
		};
	}

	if (backgroundSubmit) {
		const json = await res.json();
		const ir = openAIResponsesToIR(json, args.requestId, (args.ir as IRChatRequest).model, args.providerId);
		(ir as any).rawResponse = json;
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
			timing: {
				generationMs: Math.max(0, Date.now() - selectedDispatchAtMs),
				requestBuildMs,
				upstreamFetchStartMs: upstreamHeadersStartMs,
				upstreamHeadersMs,
			},
		};
	}

	const { ir, usage, rawResponse, firstByteMs, totalMs } = await bufferStreamToIR(
		res,
		args,
		route,
		selectedDispatchAtMs,
	);

	if (ir) {
		(ir as any).rawResponse = rawResponse;
	}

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
		timing: {
			latencyMs: firstByteMs ?? undefined,
			generationMs: totalMs,
			requestBuildMs,
			upstreamFetchStartMs: upstreamHeadersStartMs,
			upstreamHeadersMs,
		},
	};
}

export const executor: ProviderExecutor = async (execArgs: ExecutorExecuteArgs) => {
	const proModeIr = withOpenAIProReasoningMode(
		execArgs.ir as IRChatRequest,
		execArgs.providerId,
		execArgs.providerModelSlug ?? (execArgs.ir as IRChatRequest).model,
	);
	const normalized = withNormalizedReasoning(
		proModeIr,
		execArgs.providerModelSlug ?? proModeIr.model,
		execArgs.capabilityParams,
	);
	const processed = cherryPickIRParams(normalized, execArgs.capabilityParams);
	// A Pro alias routes to the base model, so reasoning.mode is its only Pro signal. The
	// allowlist rebuilds `reasoning` from listed leaves and may omit "mode"; re-apply it so a
	// Pro alias never silently runs as the base model.
	const isProAlias = isOpenAIProviderOffer(execArgs.providerId) &&
		(normalizeOpenAIProModelSlug(execArgs.providerModelSlug ?? null).proMode ||
			normalizeOpenAIProModelSlug((execArgs.ir as IRChatRequest).model).proMode);
	const ir = isProAlias && processed.reasoning?.mode !== "pro"
		? { ...processed, reasoning: { ...(processed.reasoning ?? {}), mode: "pro" as const } }
		: processed;
	return executeOpenAIProvider({ ...execArgs, ir });
};
