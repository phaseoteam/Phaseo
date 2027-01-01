import { acceptedBlocks, normalizeClaudeSchema, schemaPolicy } from "./schemaPolicy";
﻿// Purpose: Executor for anthropic / text-generate.
// Why: Isolates provider-specific behavior per capability.
// How: Transforms IR and calls the provider API for this capability.

// Anthropic Executor
// Handles: Anthropic Messages API
// CRITICAL FIX: Properly extracts tool_use blocks from responses!

import type { ExecutorExecuteArgs, ExecutorResult, Bill, ProviderExecutor } from "@executors/types";
import { fetchUpstream } from "@executors/_shared/timing/upstream";
import type { IRChatRequest, IRChatResponse, IRChoice, IRClaudeEffort, IRContentPart, IREffortRecord, IRToolCall } from "@core/ir";
import { hasExplicitEffortMarkers, planClaudePerMessageEffort, type ClaudeEffortPlan } from "@core/claudePerMessageEffort";
import { routeOutputTokenLimit } from "@core/route-token-limits";
import { getBindings } from "@/runtime/env";
import { anthropicUserProfileApplies, anthropicUserProfileHeaders } from "@core/anthropic-user-profiles";
import { resolveProviderKey } from "@providers/keys";
import { claudeControlBetas } from "@core/claudeModelCapabilities";
import { azureAnthropicHeaders, azureAnthropicUrl, resolveAzureConfig, resolveAzureCredential } from "@providers/azure/config";
import { upstreamTestHeaders } from "@providers/shared/testing";
import { normalizeTextUsageForPricing } from "@executors/_shared/usage/text";
import { normaliseAnthropicCacheBreakpoints } from "./breakpoints";
import {
	ANTHROPIC_CACHE_USAGE_SEMANTICS,
	createAnthropicStreamAccounting,
	createClaude56MessagesStream,
	createAnthropicToResponsesStreamTransformer,
} from "./stream-transformer";
import { SseParser } from "@core/sse-parser";
import { mergeMessagesStreamUsage } from "@core/usage-normalization";
import { toIRAnnotations } from "@protocols/shared/citations";
import { resolveStreamForProtocol } from "@executors/_shared/text-generate/openai-compat";
import { mapIrEffortToAnthropic } from "@core/reasoningEffort";
import { isIRNativeToolDefinition } from "@core/nativeTools";
import { ANTHROPIC_REASONING_FORMAT, canReplayReasoning } from "@core/reasoning-state";
import { applyAnthropicCacheControlDefaults, normalizeAnthropicCacheControlValue } from "./cache-control";
import {
	ANTHROPIC_PER_MESSAGE_EFFORT_BETA,
	supportsAnthropicMidConversationSystemMessages,
	supportsAnthropicPerMessageEffort,
	isAnthropicSystemMessagePlacementValid,
	isClaude56,
	anthropicThinkingOffType,
	clampClaudeEffort,
	isClaude46,
	supportsAnthropicInferenceGeo,
	usesClaudeAdaptiveThinkingControls,
} from "@core/claudeModelCapabilities";
import {
	parseBedrockCredentialMaterial,
	signAwsV4Request,
} from "@executors/amazon-bedrock/text-generate/bedrock-utils";

const ANTHROPIC_FAST_MODE_BETA = "fast-mode-2026-02-01";
const ANTHROPIC_ADVISOR_BETA = "advisor-tool-2026-03-01";

function anthropicBaseUrl(): string {
	const bindings = getBindings() as unknown as Record<string, string | undefined>;
	return String(bindings.ANTHROPIC_BASE_URL || "https://api.anthropic.com").replace(/\/+$/, "");
}

type AnthropicAwsAuth = {
	baseUrl: string;
	region: string;
	workspaceId: string;
	mode: "api_key" | "sigv4";
	apiKey?: string;
	credentials?: NonNullable<ReturnType<typeof parseBedrockCredentialMaterial>>;
};

function isAnthropicAwsProvider(providerId: string): boolean {
	return providerId === "anthropic-aws" || providerId === "anthropic-aws-us";
}

function optionalJsonRecord(value: string): Record<string, unknown> | null {
	if (!value.trim().startsWith("{")) return null;
	try {
		const parsed = JSON.parse(value);
		return parsed && typeof parsed === "object" && !Array.isArray(parsed)
			? parsed as Record<string, unknown>
			: null;
	} catch {
		return null;
	}
}

function stringField(record: Record<string, unknown> | null, ...keys: string[]): string | undefined {
	for (const key of keys) {
		const value = record?.[key];
		if (typeof value === "string" && value.trim()) return value.trim();
	}
	return undefined;
}

export function resolveAnthropicAwsAuth(
	rawKey: string,
	bindings: Record<string, unknown>,
): AnthropicAwsAuth {
	const key = rawKey.trim();
	if (!key) throw new Error("anthropic_aws_key_missing");
	const material = optionalJsonRecord(key);
	const credentials = parseBedrockCredentialMaterial(key);
	const baseUrlHint = stringField(material, "baseUrl", "base_url", "endpoint")
		?? (typeof bindings.ANTHROPIC_AWS_BASE_URL === "string" ? bindings.ANTHROPIC_AWS_BASE_URL : undefined);
	const region = (
		stringField(material, "region", "aws_region", "AWS_REGION")
		?? (typeof bindings.ANTHROPIC_AWS_REGION === "string" ? bindings.ANTHROPIC_AWS_REGION : undefined)
		?? (typeof bindings.AWS_REGION === "string" ? bindings.AWS_REGION : undefined)
		?? baseUrlHint?.match(/^https?:\/\/aws-external-anthropic\.([a-z0-9-]+)\.api\.aws/i)?.[1]
		?? "us-west-2"
	).trim();
	const baseUrl = String(baseUrlHint ?? `https://aws-external-anthropic.${region}.api.aws`).replace(/\/+$/, "");
	const workspaceId = (
		stringField(material, "workspaceId", "workspace_id", "anthropic_workspace_id")
		?? (typeof bindings.ANTHROPIC_AWS_WORKSPACE_ID === "string" ? bindings.ANTHROPIC_AWS_WORKSPACE_ID : "")
	).trim();
	if (!/^wrkspc_[A-Za-z0-9]+$/.test(workspaceId)) {
		throw new Error("anthropic_aws_workspace_id_missing");
	}
	let hostname: string;
	try {
		hostname = new URL(baseUrl).hostname.toLowerCase();
	} catch {
		throw new Error("anthropic_aws_base_url_invalid");
	}
	const testEndpoint = hostname === "localhost" || hostname === "127.0.0.1" || hostname.endsWith(".example");
	if (!testEndpoint && !/^aws-external-anthropic\.[a-z0-9-]+\.api\.aws$/.test(hostname)) {
		throw new Error("anthropic_aws_endpoint_required");
	}
	return credentials
		? { baseUrl, region, workspaceId, mode: "sigv4", credentials }
		: { baseUrl, region, workspaceId, mode: "api_key", apiKey: key };
}

export async function buildAnthropicAwsHeaders(
	auth: AnthropicAwsAuth,
	body: string,
	headers: Record<string, string>,
): Promise<Record<string, string>> {
	const scopedHeaders = {
		...headers,
		"anthropic-workspace-id": auth.workspaceId,
	};
	if (auth.mode === "api_key") {
		return { "x-api-key": auth.apiKey!, ...scopedHeaders };
	}
	return signAwsV4Request({
		method: "POST",
		url: `${auth.baseUrl}/v1/messages`,
		body,
		region: auth.region,
		service: "aws-external-anthropic",
		accessKeyId: auth.credentials!.accessKeyId,
		secretAccessKey: auth.credentials!.secretAccessKey,
		sessionToken: auth.credentials!.sessionToken,
		headers: scopedHeaders,
	});
}

function usesAnthropicNativeWebFetch(requestBody: any): boolean {
	return Array.isArray(requestBody?.tools) &&
		requestBody.tools.some((tool: any) => tool?.type === "web_fetch_20260209");
}

function usesAnthropicNativeAdvisor(requestBody: any): boolean {
	return Array.isArray(requestBody?.tools) &&
		requestBody.tools.some((tool: any) => tool?.type === "advisor_20260301");
}

// Context editing (clear_tool_uses_*, clear_thinking_*) is a beta:
// https://platform.claude.com/docs/en/build-with-claude/context-editing
const ANTHROPIC_CONTEXT_MANAGEMENT_BETA = "context-management-2025-06-27";

function anthropicContextManagementBetas(requestBody: any): string[] {
	return requestBody?.context_management ? [ANTHROPIC_CONTEXT_MANAGEMENT_BETA] : [];
}

function usesAnthropicFileReference(value: unknown): boolean {
	if (Array.isArray(value)) return value.some(usesAnthropicFileReference);
	if (!value || typeof value !== "object") return false;
	const record = value as Record<string, unknown>;
	if (record.type === "file" && typeof record.file_id === "string") return true;
	return Object.values(record).some(usesAnthropicFileReference);
}

/**
 * Executes IR requests using Anthropic Messages API
 */
/**
 * Claude takes text, image and document content, but no audio or video
 * (https://docs.claude.com/en/api/messages). Without this check those parts
 * would reach it as meaningless text, so the request is rejected with a 400
 * before anything is sent. Shared by the Claude routes on Bedrock and Vertex.
 */
export function anthropicUnsupportedMediaResult(ir: IRChatRequest, requestId: string): ExecutorResult | null {
	const kinds = new Set<string>();
	for (const message of ir.messages ?? []) {
		const parts: IRContentPart[] = message.role === "tool"
			? (message.toolResults ?? []).flatMap((result) => result.parts ?? [])
			: Array.isArray(message.content) ? message.content : [];
		for (const part of parts) {
			if (part?.type === "audio" || part?.type === "video") kinds.add(part.type);
		}
	}
	if (kinds.size === 0) return null;
	const named = Array.from(kinds).sort().join(" or ");
	return {
		kind: "completed",
		terminal: true,
		localClientError: true,
		upstream: Response.json({
			error: "unsupported_content_type",
			message: `Claude models do not accept ${named} input. Remove the ${named} content parts, or choose a model that accepts them.`,
			request_id: requestId,
		}, { status: 400 }),
		bill: { cost_cents: 0, currency: "USD" },
	};
}

export async function executeAnthropic(args: ExecutorExecuteArgs): Promise<ExecutorResult> {
		const unsupportedMedia = anthropicUnsupportedMediaResult(args.ir as IRChatRequest, args.requestId);
		if (unsupportedMedia) return unsupportedMedia;
		const awsPlatform = isAnthropicAwsProvider(args.providerId);
		const bindings = getBindings() as any;
		const azureArgs = { ...args, model: args.ir.model, forceGatewayKey: args.meta.forceGatewayKey } as any;
		const azureConfig = args.providerId === "azure" ? resolveAzureConfig(azureArgs) : null;
		const azureCredential = azureConfig ? resolveAzureCredential(azureArgs) : null;
		// Resolve API key (gateway or BYOK)
		const keyInfo = azureCredential ?? resolveProviderKey(
			{
				providerId: args.providerId,
				byokMeta: args.byokMeta,
				forceGatewayKey: args.meta.forceGatewayKey,
			} as any,
			() => {
				if (!awsPlatform) return bindings.ANTHROPIC_API_KEY;
				if (typeof bindings.ANTHROPIC_AWS_API_KEY === "string" && bindings.ANTHROPIC_AWS_API_KEY.trim()) {
					return bindings.ANTHROPIC_AWS_API_KEY;
				}
				const accessKeyId = String(bindings.ANTHROPIC_AWS_ACCESS_KEY_ID ?? bindings.AWS_ACCESS_KEY_ID ?? "").trim();
				const secretAccessKey = String(bindings.ANTHROPIC_AWS_SECRET_ACCESS_KEY ?? bindings.AWS_SECRET_ACCESS_KEY ?? "").trim();
				const sessionToken = String(bindings.ANTHROPIC_AWS_SESSION_TOKEN ?? bindings.AWS_SESSION_TOKEN ?? "").trim();
				if (!accessKeyId || !secretAccessKey) return undefined;
				return JSON.stringify({ accessKeyId, secretAccessKey, sessionToken: sessionToken || undefined });
			},
		);

		// Transform IR to Anthropic Messages format
		const requestPayload = irToAnthropicMessages(
			args.ir,
			args.maxOutputTokens,
			args.providerModelSlug || args.ir.model,
			{
				inferenceGeo: resolveAnthropicInferenceGeo(args.providerId, args.ir),
				providerId: args.providerId,
				eagerInputStreaming: args.ir.stream === true && !azureConfig,
			},
		);

		const requestBody = {
			...requestPayload,
			model: azureConfig?.deployment || args.providerModelSlug || args.ir.model,
			stream: true,
		};
		if (awsPlatform && requestBody.speed === "fast") {
			delete requestBody.speed;
			requestBody.service_tier = "auto";
		}
		const requestPayloadJson = JSON.stringify(requestBody);
		const mappedRequest = (args.meta.echoUpstreamRequest || args.meta.returnUpstreamRequest) ? (requestBody.mcp_servers
			? JSON.stringify(requestBody, (key, value) => key === "authorization_token" ? "[REDACTED]" : value)
			: requestPayloadJson) : undefined;
	const anthropicBetas = [
		...claudeControlBetas(requestPayload),
		requestPayload.mcp_servers ? "mcp-client-2026-11-21" : null,
		requestBody.speed === "fast" ? ANTHROPIC_FAST_MODE_BETA : null,
		usesAnthropicNativeWebFetch(requestBody) ? "web-fetch-2026-02-09" : null,
		usesAnthropicNativeAdvisor(requestBody) ? ANTHROPIC_ADVISOR_BETA : null,
		usesAnthropicFileReference(requestBody) ? "files-api-2025-04-14" : null,
		...anthropicContextManagementBetas(requestBody),
		usesAnthropicPerMessageEffort(requestBody) ? ANTHROPIC_PER_MESSAGE_EFFORT_BETA : null,
	].filter((entry): entry is string => Boolean(entry));

		// Execute upstream call
	const baseHeaders = {
		"Content-Type": "application/json",
		"anthropic-version": "2023-06-01",
		...(anthropicBetas.length > 0 ? { "anthropic-beta": anthropicBetas.join(",") } : {}),
		...upstreamTestHeaders(args.meta),
	};
	const awsAuth = awsPlatform
		? resolveAnthropicAwsAuth(keyInfo.key, bindings)
		: null;
	const url = azureConfig
		? azureAnthropicUrl(azureConfig.baseUrl)
		: awsAuth ? `${awsAuth.baseUrl}/v1/messages` : `${anthropicBaseUrl()}/v1/messages`;
	// How long this request waited for its Anthropic user profile, reported as a routing step.
	let userProfileMs: number | undefined;
	const headers = azureCredential ? { ...azureAnthropicHeaders(azureCredential.key, azureCredential.authType), ...baseHeaders } : awsAuth
		? await buildAnthropicAwsHeaders(awsAuth, requestPayloadJson, baseHeaders)
		: await (async () => {
			const profileInput = { providerId: args.providerId, keySource: keyInfo.source, workspaceId: args.workspaceId };
			const profileStartMs = Date.now();
			const profileHeaders = await anthropicUserProfileHeaders(profileInput);
			if (anthropicUserProfileApplies(profileInput)) userProfileMs = Math.max(0, Date.now() - profileStartMs);
			return { "x-api-key": keyInfo.key, ...baseHeaders, ...profileHeaders };
		})();
	const profileTiming = userProfileMs === undefined ? undefined : { userProfileMs };

		const res = await fetchUpstream(args, url, {
			method: "POST",
			headers,
			body: requestPayloadJson,
		});

		// Initialize billing
                const bill: Bill = {
                        cost_cents: 0,
                        currency: "USD",
                        usage: undefined,
                        upstream_id: awsPlatform
							? res.headers.get("x-amzn-requestid") || res.headers.get("request-id") || undefined
							: res.headers.get("request-id") || undefined,
                        finish_reason: null,
                };
                if (!res.ok) {
                        return {
                                kind: "completed",
                                ir: undefined,
                                bill,
                                upstream: res,
                                keySource: keyInfo.source,
                                byokKeyId: keyInfo.byokId,
                                mappedRequest,
                                timing: profileTiming,
                        };
                }

                // Handle streaming vs non-streaming
                if (args.ir.stream) {
                        if (!res.body) {
                                throw new Error("anthropic_stream_missing_body");
                        }
						// The transformer records usage/stop reason as frames pass through,
						// so no tee()'d accounting branch has to buffer the response.
						const accounting = createAnthropicStreamAccounting();

                        const model = args.providerModelSlug || args.ir.model;
						const nativeMessages = isClaude56(model) && args.protocol === "anthropic.messages";
						const responsesStream = nativeMessages ? null : res.body.pipeThrough(
                                createAnthropicToResponsesStreamTransformer(args.requestId, model, {
									request: args.ir,
									accounting,
									providerId: args.providerId,
									keepContextManagement: args.protocol === "anthropic.messages",
									effortRecord: anthropicEffortRecordForClient(requestPayload, args.protocol),
								}),
                        );
                        const normalized = nativeMessages
							? res.body.pipeThrough(createClaude56MessagesStream(accounting, model, args.ir))
							: resolveStreamForProtocol(
                                new Response(responsesStream, {
                                        status: res.status,
                                        headers: res.headers,
                                }),
                                args,
                                "responses",
                                { canonicalResponsesEvents: true },
                        );

                        return {
                                kind: "stream",
                                stream: normalized,
								// Only invoked by the after-stage once the client stream has
								// reached its terminal frame or ended, i.e. after the
								// transformer has observed the upstream usage events.
								usageFinalizer: async () => {
									const final = accounting.snapshot();
									return {
										...bill,
										usage: anthropicUsageForPricing(final.usage),
										finish_reason: mapAnthropicStopReason(final.stopReason),
									};
								},
								usageFinalizerAuthoritative: true,
								usageSnapshot: () => anthropicUsageForPricing(accounting.snapshot().usage) ?? null,
                                bill,
                                upstream: res,
                                keySource: keyInfo.source,
                                byokKeyId: keyInfo.byokId,
                                mappedRequest,
                                timing: profileTiming,
                        };
                } else {
                        // Buffer streaming response into a final snapshot
						const selectedDispatchAtMs =
							args.upstreamTiming?.timingFor(res)?.dispatchAtMs ?? Date.now();
						const { message, firstFrameMs, totalMs } = await bufferAnthropicStreamToMessage(
							res,
							selectedDispatchAtMs,
							isClaude56(args.providerModelSlug || args.ir.model),
						);

                        // CRITICAL: Convert to IR with proper tool_use extraction
                        const ir = anthropicMessagesToIR(message, args.requestId, args.ir.model, args.providerId, args.ir);
						attachEffortRecord(ir, anthropicEffortRecordForClient(requestPayload, args.protocol));

			// Calculate pricing
			const usageMeters = normalizeTextUsageForPricing(ir.usage, ANTHROPIC_CACHE_USAGE_SEMANTICS);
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
                                rawResponse: message,
                                timing: {
                                        ...profileTiming,
                                        latencyMs: firstFrameMs ?? undefined,
										generationMs: totalMs ?? undefined,
                                },
                        };
                }
}

export async function collectAnthropicStreamUsage(
	stream: ReadableStream<Uint8Array>,
): Promise<{ usage: Record<string, unknown>; stopReason: string | null }> {
	const reader = stream.getReader();
	const parser = new SseParser();
	const accounting = createAnthropicStreamAccounting();
	const consume = (data: string) => {
		if (!data || data === "[DONE]") return;
		try {
			accounting.observe(JSON.parse(data));
		} catch {
			// The client stream remains authoritative and is forwarded unchanged.
		}
	};
	while (true) {
		const { value, done } = await reader.read();
		if (done) break;
		for (const frame of parser.pushBytes(value)) consume(frame.data.trim());
	}
	for (const frame of parser.flush()) consume(frame.data.trim());
	return accounting.snapshot();
}

export function mapAnthropicStopReason(stopReason: string | null): Bill["finish_reason"] {
	if (stopReason === "max_tokens" || stopReason === "model_context_window_exceeded") return "length";
	if (stopReason === "tool_use") return "tool_calls";
	if (stopReason === "refusal") return "content_filter";
	if (stopReason === "schema_enforcement_failed") return "error";
	return stopReason ? "stop" : null;
}

export async function bufferAnthropicStreamToMessage(res: Response, upstreamStartMs: number, requireCompletion = false): Promise<{ message: any; firstFrameMs: number | null; totalMs: number | null }> {
	if (!res.body) throw new Error("anthropic_stream_missing_body");
	const reader = res.body.getReader();
	const parser = new SseParser();
	let firstFrameMs: number | null = null;
	let terminalAtMs: number | null = null;
	let finished = false;

	type AnthropicBlock = {
		type: string;
		text?: string;
		thinking?: string;
		signature?: string;
		id?: string;
		name?: string;
		input?: any;
		_partialInputJson?: string;
		[key: string]: any;
	};

	const message: any = {
		content: [],
		usage: {},
	};

	const getBlock = (index: number): AnthropicBlock => {
		if (!message.content[index]) {
			message.content[index] = { type: "text", text: "" };
		}
		return message.content[index];
	};

	const applyUsage = (usage: any) => {
		if (!usage || typeof usage !== "object") return;
		message.usage = mergeMessagesStreamUsage(message.usage, usage);
	};

	const parsePartialJson = (value: string): any => {
		try {
			return JSON.parse(value);
		} catch {
			return undefined;
		}
	};

	while (true) {
		const { value, done } = await reader.read();
		if (done) break;
		for (const frame of parser.pushBytes(value)) {
			const data = frame.data;
			if (!data || data === "[DONE]") continue;

			let payload: any;
			try {
				payload = JSON.parse(data);
			} catch {
				continue;
			}
			if (firstFrameMs === null) {
				firstFrameMs = Math.max(0, Date.now() - upstreamStartMs);
			}

			const type = payload?.type;
			if (!type) continue;

			if (type === "error") {
				await reader.cancel().catch(() => {});
				throw new Error("anthropic_stream_error");
			}
			if (type === "message_start") {
				const started = payload?.message ?? {};
				message.id = started.id ?? message.id;
				message.type = started.type ?? "message";
				message.role = started.role ?? "assistant";
				message.model = started.model ?? message.model;
				if (Array.isArray(started.input_transformations)) message.input_transformations = started.input_transformations;
				if (isPlainObject(started.stop_details)) message.stop_details = started.stop_details;
				message.stop_reason = started.stop_reason ?? message.stop_reason;
				message.stop_sequence = started.stop_sequence ?? message.stop_sequence;
				message.content = Array.isArray(started.content) ? [...started.content] : [];
				applyUsage(started.usage);
				continue;
			}

			if (type === "content_block_start") {
				const index = Number(payload?.index ?? 0);
				const block = payload?.content_block ?? {};
				message.content[index] = {
					...block,
					...(block?.type === "tool_use" ? { _partialInputJson: "" } : {}),
				};
				continue;
			}

			if (type === "content_block_delta") {
				const index = Number(payload?.index ?? 0);
				const delta = payload?.delta ?? {};
				const block = getBlock(index);

				if (delta?.type === "text_delta" && typeof delta?.text === "string") {
					block.type = block.type ?? "text";
					block.text = `${block.text ?? ""}${delta.text}`;
				} else if (delta?.type === "input_json_delta" && typeof delta?.partial_json === "string") {
					if (block.type !== "server_tool_use" && block.type !== "mcp_tool_use") block.type = "tool_use";
					block._partialInputJson = `${block._partialInputJson ?? ""}${delta.partial_json}`;
				} else if (delta?.type === "thinking_delta" && typeof delta?.thinking === "string") {
					block.type = "thinking";
					block.thinking = `${block.thinking ?? ""}${delta.thinking}`;
				} else if (delta?.type === "signature_delta" && typeof delta?.signature === "string") {
					block.signature = `${block.signature ?? ""}${delta.signature}`;
				}
				continue;
			}

			if (type === "content_block_stop") {
				const index = Number(payload?.index ?? 0);
				const block = getBlock(index);
				if (typeof block?._partialInputJson === "string") {
					const parsed = parsePartialJson(block._partialInputJson);
					if (parsed !== undefined) {
						block.input = parsed;
					} else if (block.input == null) {
						block.input = {};
					}
				}
				continue;
			}

			if (type === "message_delta") {
				const delta = payload?.delta ?? {};
				if (typeof delta?.stop_reason === "string" || delta?.stop_reason === null) {
					message.stop_reason = delta.stop_reason;
				}
				if (Array.isArray(delta?.input_transformations)) message.input_transformations = delta.input_transformations;
				if (isPlainObject(delta?.stop_details)) message.stop_details = delta.stop_details;
				if (typeof delta?.stop_sequence === "string" || delta?.stop_sequence === null) {
					message.stop_sequence = delta.stop_sequence;
				}
				// Context editing reports the edits it applied on the final message_delta.
				if (isPlainObject(payload?.context_management)) {
					message.context_management = payload.context_management;
				}
				applyUsage(payload?.usage);
				continue;
			}

			if (type === "message_stop") {
				const stopped = payload?.message;
				if (stopped && typeof stopped === "object") {
					Object.assign(message, stopped);
					if (Array.isArray(stopped.content)) {
						message.content = [...stopped.content];
					}
					applyUsage(stopped.usage);
				}
				finished = true;
				terminalAtMs = Date.now();
				continue;
			}

			if (type === "message") {
				// Some variants emit a full message object directly.
				const whole = payload?.message ?? payload;
				Object.assign(message, whole);
				finished = true;
				if (!Array.isArray(message.content)) message.content = [];
				applyUsage(whole?.usage);
			}
		}
	}

	if (requireCompletion && (!finished || !message.stop_reason)) throw new Error("anthropic_stream_missing_completion");
	if (!finished && !message.id && (!Array.isArray(message.content) || message.content.length === 0)) {
		throw new Error("anthropic_stream_missing_completion");
	}

	for (const block of message.content ?? []) {
		if (block?._partialInputJson && block?.input == null) {
			const parsed = parsePartialJson(block._partialInputJson);
			block.input = parsed ?? {};
		}
		if (block && typeof block === "object" && "_partialInputJson" in block) {
			delete block._partialInputJson;
		}
	}

	const totalMs = Math.max(0, (terminalAtMs ?? Date.now()) - upstreamStartMs);
	return { message, firstFrameMs, totalMs };
}

/**
 * Transform IR request to Anthropic Messages format
 */
function parseAnthropicToolInput(argumentsRaw: unknown): Record<string, any> {
	if (argumentsRaw && typeof argumentsRaw === "object" && !Array.isArray(argumentsRaw)) {
		return argumentsRaw as Record<string, any>;
	}
	if (typeof argumentsRaw === "string" && argumentsRaw.trim().length > 0) {
		try {
			const parsed = JSON.parse(argumentsRaw);
			if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
				return parsed as Record<string, any>;
			}
		} catch {
			// Treat incomplete or malformed tool-call arguments as empty input.
		}
	}
	return {};
}

export function irToAnthropicMessages(
	ir: IRChatRequest,
	providerMaxOutputTokens?: number | null,
	modelHint?: string | null,
	options?: {
		inferenceGeo?: "global" | "us" | null;
		eagerInputStreaming?: boolean;
		/** Gateway provider the request goes to; decides which signatures are replayed. */
		providerId?: string | null;
	},
): any {
	const messages: any[] = [];
	const systemSegments: Array<string | any[]> = [];
	let conversationStarted = false;
	const resolvedModel = modelHint || ir.model;
	const usesAdaptiveThinkingControls = usesClaudeAdaptiveThinkingControls(resolvedModel);
	const replayTarget = { providerId: options?.providerId ?? "anthropic", model: resolvedModel };
	const perMessageEffortRoute = supportsAnthropicPerMessageEffort(resolvedModel, options?.providerId);
	// A client's effort change goes in as a per-message marker rather than a new
	// top-level value, so the cached prefix survives (core/claudePerMessageEffort.ts).
	// Clients that send their own markers (Messages) keep them as sent.
	const effortPlan = perMessageEffortRoute
		&& usesAdaptiveThinkingControls
		&& ir.reasoning
		&& ir.reasoning.enabled !== false
		&& ir.reasoning.effort !== "none"
		&& !hasExplicitEffortMarkers(ir.messages)
		? planClaudePerMessageEffort(ir.messages, mapIrEffortToAnthropic(ir.reasoning.effort, { preferXHigh: true }), resolvedModel)
		: null;
	// Where each IR message's output ends in `messages`, for placing planned markers.
	const endOfIRMessage: number[] = [];

	for (const [irIndex, msg] of ir.messages.entries()) {
		if (irIndex > 0) endOfIRMessage[irIndex - 1] = messages.length;
		if (msg.role === "system" && msg.effort) {
			// An explicit effort-only message. Routes without per-message effort have
			// it folded into the top-level effort before they get here
			// (pipeline/execute/normalize.ts); drop any that remain.
			if (perMessageEffortRoute) messages.push(anthropicEffortMarker(msg.effort));
			continue;
		}
		if (msg.role === "system" || msg.role === "developer") {
			const mapped = mapSystemContentToAnthropic(msg.content);
			if (!mapped) continue;
			// Leading system and developer messages form the top-level system
			// prompt. Later ones are placed after the loop.
			if (!conversationStarted) systemSegments.push(mapped);
			else messages.push({ role: "system", content: mapped, [LATE_SYSTEM_MESSAGE]: true });
			continue;
		}
		conversationStarted = true;
		if (msg.role === "user") {
			messages.push({
				role: "user",
				content: msg.content.map(mapIRContentToAnthropic),
			});
		} else if (msg.role === "assistant") {
			const content: any[] = [];
			const toolCallIds = new Set((msg.toolCalls ?? []).map((call) => call.id));
			const anchoredThinking = new Map<string, any[]>();

			for (const part of msg.content) {
				if (part.type === "text") {
					// Chat clients send content "" next to tool calls; Anthropic
					// rejects empty text blocks.
					if (part.text.length === 0) continue;
					content.push(mapIRContentToAnthropic(part));
					continue;
				}
				if (part.type === "reasoning_text") {
					// Only Claude's own thinking goes back, with its signature;
					// anything else is dropped rather than sent as a forged block.
					const block = toAnthropicThinkingBlock(part, replayTarget);
					if (!block) continue;
					if (part.beforeToolCallId && toolCallIds.has(part.beforeToolCallId)) {
						anchoredThinking.set(part.beforeToolCallId, [...(anchoredThinking.get(part.beforeToolCallId) ?? []), block]);
					} else {
						content.push(block);
					}
					continue;
				}
				if (part.type === "provider_block") {
					// Copy so cache defaults never write back into the shared IR.
					content.push({ ...part.block });
				}
			}

			// Add tool_use blocks
			if (msg.toolCalls) {
				for (const tc of msg.toolCalls) {
					content.push(...(anchoredThinking.get(tc.id) ?? []));
					content.push({
						type: "tool_use",
						id: tc.id,
						name: tc.name,
						input: parseAnthropicToolInput(tc.arguments),
					});
				}
			}

			messages.push({ role: "assistant", content });
		} else if (msg.role === "tool") {
			// Tool results as user message with tool_result blocks
			messages.push({
				role: "user",
				content: msg.toolResults.map((result) => {
					const cacheControl = normalizeAnthropicCacheControlValue(result.cacheControl);
					// tool_result content takes text and image blocks, so a client's
					// content parts are kept; a plain result stays a string.
					const blocks = (result.parts ?? [])
						.filter((part) => (part.type === "text" && part.text.length > 0) || part.type === "image")
						.map(mapIRContentToAnthropic);
					return {
						type: "tool_result",
						tool_use_id: result.toolCallId,
						content: blocks.length > 0 ? blocks : result.content,
						...(result.isError ? { is_error: true } : {}),
						...(cacheControl ? { cache_control: cacheControl } : {}),
					};
				}),
			});
		}
	}

	if (ir.messages.length > 0) endOfIRMessage[ir.messages.length - 1] = messages.length;
	if (effortPlan && effortPlan.markersAfter.size > 0) {
		// Insert from the end so earlier positions stay valid.
		const planned = [...effortPlan.markersAfter.entries()]
			.map(([irIndex, effort]) => ({ at: endOfIRMessage[irIndex] ?? messages.length, effort }))
			.sort((a, b) => b.at - a.at);
		for (const { at, effort } of planned) messages.splice(at, 0, anthropicEffortMarker(effort));
	}

	// Microsoft Foundry (`azure`) is not among the platforms Anthropic lists for
	// mid-conversation system messages, so those requests always hoist.
	placeLateSystemMessages(
		messages,
		systemSegments,
		options?.providerId !== "azure" && supportsAnthropicMidConversationSystemMessages(resolvedModel),
	);
	let system = joinAnthropicSystemSegments(systemSegments);

	// Use IR maxTokens if provided, otherwise fall back to provider's max_output_tokens
	// (a stored 0 is unknown, not a limit), otherwise 4096
	const maxTokens = ir.maxTokens ?? routeOutputTokenLimit(providerMaxOutputTokens) ?? 4096;

	const request: any = {
		messages,
		system: system || undefined,
		max_tokens: maxTokens,
		...(isClaude56(resolvedModel) && ir.anthropicMcpServers && (options?.providerId === "anthropic" || options?.providerId === "anthropic-us")
			? { mcp_servers: ir.anthropicMcpServers } : {}),
	};
	// Older models reject `inference_geo`. "global" is their default, so it is left out; "us"
	// is still sent, so a US-only request fails rather than running outside the US.
	if (options?.inferenceGeo && (options.inferenceGeo === "us" || supportsAnthropicInferenceGeo(resolvedModel))) {
		request.inference_geo = options.inferenceGeo;
	}
	// Context editing from /v1/messages. Routes that cannot send its beta header
	// never see it: the execute stage drops it for them (unsupportedParams.ts).
	if (ir.anthropicContextManagement) {
		request.context_management = ir.anthropicContextManagement;
	}

	// Adaptive-thinking Claude models reject non-default sampling params, so omit them.
	if (!usesAdaptiveThinkingControls) {
		if (ir.temperature !== undefined) request.temperature = ir.temperature;
		if (ir.topP !== undefined) request.top_p = ir.topP;
		if (ir.topK !== undefined) request.top_k = ir.topK;
	}

	// Add tools
	if (ir.tools && ir.tools.length > 0) {
		request.tools = ir.tools.map((t) => {
			const cacheControl = normalizeAnthropicCacheControlValue(t.cacheControl ?? t.raw?.cache_control);
			if (isIRNativeToolDefinition(t)) {
				if (isClaude56(resolvedModel) && t.type === "mcp_toolset") return { ...t.raw, type: t.type };
				if (isClaude56(resolvedModel) && t.type === "computer_toolset_20260801") return { type: t.type };
				return {
					...(t.raw ?? {}),
					type: t.type,
					name: t.name,
				};
			}
			return {
				name: t.name,
				description: t.description,
				input_schema: isClaude56(resolvedModel) && t.strict ? normalizeClaudeSchema(t.parameters) : t.parameters,
				...(ir.stream && !t.strict && options?.eagerInputStreaming ? { eager_input_streaming: true } : {}),
				...(typeof t.strict === "boolean" ? { strict: t.strict } : {}),
				...(cacheControl ? { cache_control: cacheControl } : {}),
			};
		});
	}

	if (ir.toolChoice) {
		if (typeof ir.toolChoice === "string") {
			if (ir.toolChoice === "auto") request.tool_choice = { type: "auto" };
			else if (ir.toolChoice === "required") request.tool_choice = { type: "any" };
			else if (ir.toolChoice === "none") request.tool_choice = { type: "none" };
		} else {
			request.tool_choice = { type: "tool", name: ir.toolChoice.name };
		}
	}
	if (ir.parallelToolCalls === false && !request.tool_choice && Array.isArray(request.tools) && request.tools.length > 0) {
		// Anthropic carries the switch on tool_choice; "auto" is its default choice.
		request.tool_choice = { type: "auto" };
	}
	if (request.tool_choice && request.tool_choice.type !== "none" && ir.parallelToolCalls === false) {
		request.tool_choice.disable_parallel_tool_use = true;
	}

	// Add other parameters
	if (ir.stop) request.stop_sequences = Array.isArray(ir.stop) ? ir.stop : [ir.stop];
	// Anthropic's metadata accepts only `user_id` and rejects any other key.
	const anthropicUserId = resolveAnthropicMetadataUserId(ir);
	if (anthropicUserId) request.metadata = { user_id: anthropicUserId };
	const reasoningDisabled = ir.reasoning?.enabled === false || ir.reasoning?.effort === "none";

	// Without client reasoning settings `thinking` is omitted, so the model's own
	// default applies (off on Opus 4.7 and 4.8, adaptive on the 5-series).
	const thinkingOffType = reasoningDisabled ? anthropicThinkingOffType(resolvedModel) : null;
	if (usesAdaptiveThinkingControls && ir.reasoning) {
		if (thinkingOffType) {
			// `between_tools` and `disabled` take no other field. Both are accepted at effort
			// high or below, so a client's low, medium or high effort still applies.
			request.thinking = { type: thinkingOffType };
			const offEffort = ir.reasoning?.effort;
			if (offEffort === "low" || offEffort === "medium" || offEffort === "high") {
				request.output_config = { ...(request.output_config ?? {}), effort: offEffort };
			}
		} else {
			request.thinking = {
				type: "adaptive",
				display: ir.anthropicThinkingDisplay ?? "summarized",
			};
			if (!reasoningDisabled) {
				// With a plan, the top level keeps the conversation's base effort and
				// changes travel as markers.
				const anthropicEffort = effortPlan
					? effortPlan.topLevel
					: mapIrEffortToAnthropic(ir.reasoning?.effort, { preferXHigh: true });
				if (anthropicEffort) {
					request.output_config = {
						...(request.output_config ?? {}),
						effort: anthropicEffort,
					};
				}
			}
		}
	} else if (ir.reasoning) {
		const hasThinkingControl =
			reasoningDisabled ||
			ir.reasoning.enabled === true ||
			typeof ir.reasoning.maxTokens === "number";

		const reasoningMaxTokens = typeof ir.reasoning.maxTokens === "number" && ir.reasoning.maxTokens > 0
			? ir.reasoning.maxTokens
			: undefined;
		if (reasoningDisabled) {
			request.thinking = { type: "disabled" };
		} else if (
			isClaude46(resolvedModel) &&
			reasoningMaxTokens === undefined &&
			(ir.reasoning.enabled === true || Boolean(ir.reasoning.effort))
		) {
			// Opus 4.6 and Sonnet 4.6 think only when `thinking` is set, and adaptive is their
			// documented mode, so a reasoning request without a budget (effort alone, or
			// Messages `adaptive`) turns adaptive thinking on, steered by effort.
			// https://platform.claude.com/docs/en/build-with-claude/thinking
			request.thinking = { type: "adaptive" };
		} else if (hasThinkingControl) {
			if (reasoningMaxTokens !== undefined) {
				request.thinking = { type: "enabled", budget_tokens: reasoningMaxTokens };
			} else if (ir.reasoning.enabled === true) {
				request.thinking = { type: "enabled", budget_tokens: 1024 };
			}
		}
		if (isClaude46(resolvedModel) && request.thinking && request.thinking.type !== "disabled") {
			// With thinking on, these models reject temperature and top_k, and take top_p
			// only from 0.95 to 1. Reasoning wins over the sampling settings.
			delete request.temperature;
			delete request.top_k;
			if (typeof request.top_p === "number" && request.top_p < 0.95) delete request.top_p;
		}

		const anthropicEffort = mapIrEffortToAnthropic(ir.reasoning.effort);
		const supportedEffort = reasoningDisabled ? undefined : clampClaudeEffort(resolvedModel, anthropicEffort);
		if (supportedEffort) {
			request.output_config = {
				...(request.output_config ?? {}),
				effort: supportedEffort,
			};
		}
	}

	if (ir.responseFormat?.type === "json_schema") {
		request.output_config = {
			...(request.output_config ?? {}),
			format: {
				type: "json_schema",
				schema: isClaude56(resolvedModel) ? normalizeClaudeSchema(ir.responseFormat.schema) : ir.responseFormat.schema,
			},
		};
	}
	const structuredOutputInstruction = ir.responseFormat?.type === "json_schema"
		? null
		: buildAnthropicStructuredOutputInstruction(ir);
	if (structuredOutputInstruction) {
		system = appendAnthropicSystemText(system, structuredOutputInstruction);
		request.system = system;
	}
	if (ir.anthropicTaskBudget) {
		request.output_config = { ...request.output_config, task_budget: ir.anthropicTaskBudget };
	}
	if (ir.anthropicBlockBinding) {
		request.thinking = { ...request.thinking, type: "adaptive", block_binding: ir.anthropicBlockBinding };
	}
	enforceManualThinkingTurnStructure(request);
	applyAnthropicCacheControlDefaults(request, ir.anthropicCacheControl);
	applyAnthropicServiceControls(request, {
		serviceTier: ir.serviceTier,
	});
	normaliseAnthropicCacheBreakpoints(request);
	// Not enumerable: the executor reads it, and it never reaches the upstream body.
	if (effortPlan) Object.defineProperty(request, ANTHROPIC_EFFORT_PLAN, { value: effortPlan, enumerable: false });

	return request;
}

const ANTHROPIC_EFFORT_PLAN = Symbol("anthropicEffortPlan");

/** Put a reply's effort record on its first choice, for the Chat and Responses encoders. */
export function attachEffortRecord(ir: IRChatResponse | undefined, record: IREffortRecord | undefined): void {
	const choice = ir?.choices?.[0];
	if (!record || !choice?.message) return;
	choice.message.effortRecord = record;
}

/** The per-message effort plan irToAnthropicMessages used for this request, if any. */
export function anthropicEffortPlanOf(request: unknown): ClaudeEffortPlan | null {
	if (!request || typeof request !== "object") return null;
	return ((request as any)[ANTHROPIC_EFFORT_PLAN] as ClaudeEffortPlan | undefined) ?? null;
}

/**
 * The effort record a Chat or Responses client should get back for this request.
 * Messages clients use per-message effort themselves, and their thinking blocks go
 * out exactly as Claude returned them, so they get none.
 */
export function anthropicEffortRecordForClient(request: unknown, protocol: string | null | undefined): IREffortRecord | undefined {
	if (protocol === "anthropic.messages") return undefined;
	return anthropicEffortPlanOf(request)?.record;
}

/** An effort-only system message (https://platform.claude.com/docs/en/build-with-claude/effort-per-message). */
function anthropicEffortMarker(effort: IRClaudeEffort): Record<string, any> {
	return { role: "system", content: [], output_config: { effort } };
}

function isAnthropicEffortMarker(message: any): boolean {
	return message?.role === "system"
		&& Array.isArray(message.content)
		&& message.content.length === 0
		&& message.output_config !== undefined;
}

/** True when the request body holds an effort-only system message, which needs its beta. */
export function usesAnthropicPerMessageEffort(requestBody: any): boolean {
	return Array.isArray(requestBody?.messages) && requestBody.messages.some(isAnthropicEffortMarker);
}

/**
 * A replayable thinking or redacted_thinking block for a reasoning part, or
 * null when the part is not Claude's own state for this route.
 * https://platform.claude.com/docs/en/build-with-claude/thinking#preserving-thinking-blocks
 */
function toAnthropicThinkingBlock(
	part: Extract<IRContentPart, { type: "reasoning_text" }>,
	target: { providerId: string; model: string },
): Record<string, any> | null {
	if (!part.thoughtSignature && !part.redactedData) return null;
	const origin = { format: part.reasoningFormat, model: part.reasoningModel, provider: part.reasoningProvider };
	if (!canReplayReasoning(origin, target)) return null;
	if (part.redactedData) return { type: "redacted_thinking", data: part.redactedData };
	return { type: "thinking", thinking: part.text, signature: part.thoughtSignature };
}

function isToolResultOnlyUserMessage(message: any): boolean {
	return message?.role === "user"
		&& Array.isArray(message.content)
		&& message.content.length > 0
		&& message.content.every((block: any) => block?.type === "tool_result");
}

/**
 * Manual thinking (`type: "enabled"`) requires the final assistant turn to
 * start with a thinking block. The turn is in progress when tool results
 * follow it. When its thinking was not returned (or came from another
 * provider and was dropped), send this step without thinking, which is what
 * the API's own mid-turn degradation does, instead of an invalid turn.
 * https://platform.claude.com/docs/en/build-with-claude/thinking#thinking-with-tool-use
 */
function enforceManualThinkingTurnStructure(request: any): void {
	if (request?.thinking?.type !== "enabled" || !Array.isArray(request.messages)) return;
	const messages = request.messages;
	let turnStart = -1;
	for (let index = messages.length - 1; index >= 0; index -= 1) {
		const message = messages[index];
		if (message?.role === "user" && !isToolResultOnlyUserMessage(message)) {
			turnStart = index;
			break;
		}
	}
	const firstAssistant = messages.slice(turnStart + 1).find((message: any) => message?.role === "assistant");
	if (!firstAssistant) return;
	const firstBlock = Array.isArray(firstAssistant.content) ? firstAssistant.content[0] : null;
	if (firstBlock?.type === "thinking" || firstBlock?.type === "redacted_thinking") return;
	const budgetTokens = request.thinking.budget_tokens;
	delete request.thinking;
	// Observable downgrade: no prompt content, only what was changed and why.
	console.warn("[gateway] manual thinking dropped for this step", {
		model: typeof request.model === "string" ? request.model : null,
		reason: "in_progress_turn_without_thinking_block",
		budget_tokens: typeof budgetTokens === "number" ? budgetTokens : null,
	});
}

const LATE_SYSTEM_MESSAGE = Symbol("lateSystemMessage");
// https://platform.claude.com/docs/en/api/messages/create: metadata.user_id maxLength 512.
const ANTHROPIC_METADATA_USER_ID_MAX_LENGTH = 512;

function resolveAnthropicMetadataUserId(ir: IRChatRequest): string | undefined {
	const candidates = [ir.metadata?.user_id, ir.userId];
	for (const candidate of candidates) {
		if (typeof candidate !== "string") continue;
		const value = candidate.trim();
		if (value && value.length <= ANTHROPIC_METADATA_USER_ID_MAX_LENGTH) return value;
	}
	return undefined;
}

/**
 * Place system or developer messages that arrive after the conversation has
 * started. Models that support mid-conversation system messages keep them in
 * place when Anthropic's placement rule holds (straight after a user turn or
 * an assistant turn ending in a server tool result, and either last or
 * followed by an assistant turn), which leaves the cached prefix untouched.
 * Anything else is hoisted into the top-level system prompt, which is how
 * Anthropic's own OpenAI compatibility layer treats them.
 */
function placeLateSystemMessages(
	messages: any[],
	systemSegments: Array<string | any[]>,
	supportsMidConversation: boolean,
): void {
	for (let index = 0; index < messages.length; index += 1) {
		const message = messages[index];
		if (!message?.[LATE_SYSTEM_MESSAGE]) continue;
		// Consecutive system messages are judged together, so merge them.
		const parts: Array<string | any[]> = [message.content];
		while (messages[index + 1]?.[LATE_SYSTEM_MESSAGE]) {
			parts.push(messages[index + 1].content);
			messages.splice(index + 1, 1);
		}
		// Effort-only markers next to it are part of the same run of system messages,
		// so the placement rule looks past them.
		let previous = index - 1;
		while (previous >= 0 && isAnthropicEffortMarker(messages[previous])) previous -= 1;
		let next = index + 1;
		while (next < messages.length && isAnthropicEffortMarker(messages[next])) next += 1;
		if (supportsMidConversation && isAnthropicSystemMessagePlacementValid(messages[previous], messages[next])) {
			messages[index] = { role: "system", content: joinAnthropicSystemSegments(parts) };
			continue;
		}
		systemSegments.push(...parts);
		messages.splice(index, 1);
		index -= 1;
	}
}

function joinAnthropicSystemSegments(segments: Array<string | any[]>): string | any[] | undefined {
	if (segments.length === 0) return undefined;
	if (segments.length === 1) return segments[0];
	// Anthropic's compatibility layer joins system messages with one newline.
	if (segments.every((segment) => typeof segment === "string")) return segments.join("\n");
	return segments.flatMap((segment) => typeof segment === "string" ? [{ type: "text", text: segment }] : segment);
}

export function resolveAnthropicInferenceGeo(
	providerId: string,
	ir?: IRChatRequest,
): "global" | "us" | null {
	// The US AWS route is a residency-specific offer. Never let a request-level
	// geo preference downgrade it to Anthropic's global inference pool.
	if (providerId === "anthropic-us" || providerId === "anthropic-aws-us") return "us";

	const explicitInferenceGeo = String(ir?.geo?.inferenceGeo ?? "")
		.trim()
		.toLowerCase();
	if (explicitInferenceGeo === "global" || explicitInferenceGeo === "us") {
		return explicitInferenceGeo;
	}

	const requiredExecutionRegion = String(ir?.geo?.requiredExecutionRegion ?? "")
		.trim()
		.toLowerCase();
	if (requiredExecutionRegion === "us") return "us";
	if (requiredExecutionRegion === "global") return "global";

	return null;
}

function buildAnthropicStructuredOutputInstruction(ir: IRChatRequest): string | undefined {
	const format = ir.responseFormat;
	if (!format) return undefined;

	if (format.type === "json_object") {
		return [
			"You must respond with a valid JSON object.",
			"Return only JSON, with no markdown fences or additional commentary.",
		].join(" ");
	}

	if (format.type === "json_schema" && format.schema) {
		const schemaText = (() => {
			try {
				return JSON.stringify(format.schema);
			} catch {
				return undefined;
			}
		})();
		if (!schemaText) return undefined;
		return [
			"You must respond with JSON that strictly matches this schema:",
			schemaText,
			"Return only JSON, with no markdown fences or additional commentary.",
		].join(" ");
	}

	return undefined;
}

function mapSystemContentToAnthropic(content: any[]): string | any[] | undefined {
	const textBlocks = content
		.filter((part) => part?.type === "text" || (part?.type === "provider_block" &&
			(part.block?.type === "tool_addition" || part.block?.type === "tool_removal")))
		.map(mapIRContentToAnthropic);
	if (textBlocks.length === 0) return undefined;
	const hasStructuredMetadata = textBlocks.some((block) => block?.type !== "text" || block?.cache_control);
	if (hasStructuredMetadata) return textBlocks;
	return textBlocks.map((block) => block.text ?? "").join("");
}

function appendAnthropicSystemText(system: string | any[] | undefined, text: string): string | any[] {
	if (!system) return text;
	if (Array.isArray(system)) {
		return [
			...system,
			{ type: "text", text },
		];
	}
	return `${system}\n\n${text}`;
}


function applyAnthropicServiceControls(
	request: any,
	controls: { serviceTier?: string },
) {
	if (typeof controls.serviceTier !== "string") return;
	const tier = controls.serviceTier.toLowerCase();

	if (tier === "fast" || tier === "priority") {
		// Routing validates tier availability against the catalogue pricing card.
		request.speed = "fast";
		return;
	}

	if (tier === "standard") {
		request.service_tier = "standard_only";
		return;
	}

	if (tier === "auto" || tier === "default" || tier === "flex") {
		request.service_tier = "auto";
	}
}

/**
 * Map IR content part to Anthropic content block
 */
function mapIRContentToAnthropic(part: any): any {
	const cacheControl = normalizeAnthropicCacheControlValue(part?.cacheControl);
	if (part.type === "text") {
		return {
			type: "text",
			text: part.text,
			...(cacheControl ? { cache_control: cacheControl } : {}),
		};
	}

	if (part.type === "image") {
		if (part.source === "url") {
			return {
				type: "image",
				source: { type: "url", url: part.data },
				...(cacheControl ? { cache_control: cacheControl } : {}),
			};
		} else if (part.source === "id") {
			// Files API upload; the executor adds the files beta header.
			// https://platform.claude.com/docs/en/build-with-claude/files
			return {
				type: "image",
				source: { type: "file", file_id: part.data },
				...(cacheControl ? { cache_control: cacheControl } : {}),
			};
		} else {
			return {
				type: "image",
				source: {
					type: "base64",
					media_type: part.mimeType || "image/jpeg",
					data: part.data,
				},
				...(cacheControl ? { cache_control: cacheControl } : {}),
			};
		}
	}

	if (part.type === "file") {
		return mapIRFileToAnthropicDocument(part, cacheControl);
	}

	if (part.type === "provider_block") {
		// Copy so cache defaults never write back into the shared IR.
		return { ...part.block };
	}

	// Fallback
	return { type: "text", text: String(part) };
}

function decodeBase64Utf8(data: string): string | null {
	try {
		const binary = atob(data);
		const bytes = new Uint8Array(binary.length);
		for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
		return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
	} catch {
		return null;
	}
}

/**
 * A Chat `file` or Responses `input_file` part as an Anthropic `document`
 * block: base64 PDF, plain text, a URL, or a Files API id (the executor adds
 * the files beta header for `source.type: "file"`).
 * https://platform.claude.com/docs/en/build-with-claude/pdf-support
 */
function mapIRFileToAnthropicDocument(part: Extract<IRContentPart, { type: "file" }>, cacheControl: any): any {
	const cache = cacheControl ? { cache_control: cacheControl } : {};
	if (part.nativeBlock) {
		// The client's own document block. The IR's cache mark decides whether
		// it is marked, since the execute stage may have removed or changed it.
		const { cache_control: original, ...block } = part.nativeBlock;
		if (!cacheControl) return block;
		const unchanged = original && typeof original === "object" && original.ttl === part.cacheControl?.ttl;
		return { ...block, cache_control: unchanged ? original : cacheControl };
	}
	const title = part.filename ? { title: part.filename } : {};
	if (part.source === "url") {
		return { type: "document", source: { type: "url", url: part.data }, ...title, ...cache };
	}
	if (part.source === "id") {
		return { type: "document", source: { type: "file", file_id: part.data }, ...title, ...cache };
	}
	const mimeType = (part.mimeType || "application/pdf").toLowerCase();
	if (mimeType.startsWith("text/")) {
		const text = decodeBase64Utf8(part.data);
		if (text !== null) {
			return { type: "document", source: { type: "text", media_type: "text/plain", data: text }, ...title, ...cache };
		}
	}
	return { type: "document", source: { type: "base64", media_type: mimeType, data: part.data }, ...title, ...cache };
}

type AnthropicServerToolUse =NonNullable<NonNullable<IRChatResponse["usage"]>["_ext"]>["serverToolUse"];

/**
 * The numeric counters of Anthropic's `usage.server_tool_use` (web_search_requests,
 * web_fetch_requests, ...). Server tools are billed per call, so the counts must reach
 * pricing on every surface.
 */
export function anthropicServerToolUse(usage: any): AnthropicServerToolUse | undefined {
	const raw = usage?.server_tool_use ?? usage?._ext?.serverToolUse;
	if (!raw || typeof raw !== "object") return undefined;
	const counts: Record<string, number> = {};
	for (const [key, value] of Object.entries(raw)) {
		if (typeof value === "number" && Number.isFinite(value) && value >= 0) counts[key] = value;
	}
	return Object.keys(counts).length ? counts as AnthropicServerToolUse : undefined;
}

function anthropicUsageExt(usage: any): NonNullable<IRChatResponse["usage"]>["_ext"] | undefined {
	const serverToolUse = anthropicServerToolUse(usage);
	const ext: NonNullable<NonNullable<IRChatResponse["usage"]>["_ext"]> = {};
	if (typeof usage?.cache_creation_input_tokens === "number") {
		ext.cachedWriteTokens = usage.cache_creation_input_tokens;
		ext.cachedWriteTokens5m = typeof usage.cache_creation?.ephemeral_5m_input_tokens === "number"
			? usage.cache_creation.ephemeral_5m_input_tokens
			: undefined;
		ext.cachedWriteTokens1h = typeof usage.cache_creation?.ephemeral_1h_input_tokens === "number"
			? usage.cache_creation.ephemeral_1h_input_tokens
			: undefined;
	}
	if (serverToolUse) ext.serverToolUse = serverToolUse;
	if (typeof usage?.inference_geo === "string" && usage.inference_geo) ext.inferenceGeo = usage.inference_geo;
	return Object.keys(ext).length ? ext : undefined;
}

/**
 * Pricing meters for raw Anthropic Messages usage. Keeps `server_tool_use` next to the
 * flat meters: after-stage usage shaping passes that object through, and the engine reads
 * `server_tool_use.web_search_requests` as native_web_search_requests, so web searches on
 * streamed responses are billed as well as buffered ones.
 */
export function anthropicUsageForPricing(usage: any): Record<string, unknown> | undefined {
	const meters = normalizeTextUsageForPricing(usage, ANTHROPIC_CACHE_USAGE_SEMANTICS) ?? undefined;
	// Fast mode is priced on the priority plan; its usage still says `service_tier: "standard"`.
	if (meters && typeof usage?.speed === "string" && usage.speed.toLowerCase() === "fast") {
		meters.service_tier = "priority";
		meters.serviceTier = "priority";
	}
	const serverToolUse = anthropicServerToolUse(usage);
	return meters && serverToolUse ? { ...meters, server_tool_use: serverToolUse } : meters;
}

/**
 * Transform Anthropic Messages response to IR format
 * CRITICAL FIX: Properly extracts tool_use blocks!
 */
export function anthropicMessagesToIR(
	json: any,
	requestId: string,
	model: string,
	provider: string,
	request?: IRChatRequest,
): IRChatResponse {
	const toolCalls: IRToolCall[] = [];
	const contentParts: IRContentPart[] = [];
	const unanchored: Array<Extract<IRContentPart, { type: "reasoning_text" }>> = [];

	// Extract content blocks
	for (const block of acceptedBlocks(json.content ?? [], json.stop_reason, schemaPolicy(model, request))) {
		if (block.type === "text") {
			if (block.text.length > 0) {
				const annotations = toIRAnnotations(block.citations);
				contentParts.push({ type: "text", text: block.text, ...(annotations.length > 0 ? { annotations } : {}) });
			}
		} else if (block.type === "tool_use") {
			// CRITICAL: Extract tool_use blocks
			toolCalls.push({
				id: block.id,
				name: block.name,
				arguments: JSON.stringify(block.input),
			});
			for (const reasoning of unanchored.splice(0)) reasoning.beforeToolCallId = block.id;
		} else if (block?.type === "thinking" || block?.type === "redacted_thinking") {
			// Keep the signature (or redacted data) so OpenAI-style surfaces can
			// return it and the next tool-loop step can replay it to Claude.
			const reasoning = anthropicThinkingBlockToIR(block, model, provider);
			contentParts.push(reasoning);
			if (toolCalls.length > 0) unanchored.push(reasoning);
		} else if (block && typeof block === "object") {
			contentParts.push({ type: "provider_block", block });
		}
	}

	// Determine finish reason
	let finishReason: IRChoice["finishReason"] = "stop";
	if (json.stop_reason === "schema_enforcement_failed") {
		finishReason = "error";
	} else if (json.stop_reason === "max_tokens" || json.stop_reason === "model_context_window_exceeded") {
		finishReason = "length";
	} else if (json.stop_reason === "tool_use" || toolCalls.length > 0) {
		finishReason = "tool_calls";
	} else if (json.stop_reason === "refusal") {
		finishReason = "content_filter";
	} else if (json.stop_reason === "stop_sequence") {
		finishReason = "stop";
	}

	const choice: IRChoice = {
		index: 0,
		message: {
			role: "assistant",
			content: contentParts,
			toolCalls: toolCalls.length > 0 ? toolCalls : undefined,
		},
		finishReason,
		// Preserve the native reason when several Messages stops map to the same finish.
		...(finishReason !== "tool_calls" && (json.stop_reason === "model_context_window_exceeded" || json.stop_reason === "schema_enforcement_failed" || json.stop_reason === "stop_sequence" || json.stop_reason === "pause_turn" || json.stop_reason === "refusal")
			? { finishDetail: json.stop_reason }
			: {}),
		// Preserve which stop sequence triggered (Anthropic-specific)
		stopSequence: json.stop_sequence ?? undefined,
	};

	// Validate ID presence
	if (!json.id) {
		console.warn(`[ID-VALIDATION] Provider ${provider} (Anthropic Messages) did not return response ID`);
	}
	const serviceTier = resolveAnthropicServiceTierFromResponse(json);
	// Edits applied by context editing, for Messages clients
	// (https://platform.claude.com/docs/en/build-with-claude/context-editing).
	const contextManagement = isPlainObject(json.context_management) ? json.context_management : undefined;

	return {
		id: requestId,
		nativeId: json.id,
		created: Math.floor(Date.now() / 1000),
		model,
		provider,
		choices: [choice],
		usage: json.usage
			? {
				// The buffered bill is priced from this usage, so it carries the tier too.
				...(serviceTier ? { serviceTier } : {}),
				inputTokens: json.usage.input_tokens || 0,
				outputTokens: json.usage.output_tokens || 0,
				totalTokens: (json.usage.input_tokens || 0) + (json.usage.output_tokens || 0),
				cachedInputTokens:
					typeof json.usage.cache_read_input_tokens === "number"
						? json.usage.cache_read_input_tokens
						: undefined,
				// Anthropic's input_tokens excludes cache reads and writes; both are billed on top.
				cachedReadTokensAreSubsetOfInput: false,
				cachedWriteTokensAreSubsetOfInput: false,
				_ext: anthropicUsageExt(json.usage),
			}
			: undefined,
		serviceTier,
		...(Array.isArray(json.input_transformations) ? { anthropicInputTransformations: json.input_transformations } : {}),
		...(isPlainObject(json.stop_details) ? { anthropicStopDetails: json.stop_details } : {}),
		...(contextManagement ? { anthropicContextManagement: contextManagement } : {}),
	};
}

function isPlainObject(value: unknown): value is Record<string, any> {
	return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

export function anthropicThinkingBlockToIR(
	block: any,
	model: string,
	provider: string,
): Extract<IRContentPart, { type: "reasoning_text" }> {
	const origin = {
		reasoningFormat: ANTHROPIC_REASONING_FORMAT,
		...(model ? { reasoningModel: model } : {}),
		...(provider ? { reasoningProvider: provider } : {}),
	};
	if (block?.type === "redacted_thinking") {
		return { type: "reasoning_text", text: "", redactedData: String(block.data ?? ""), ...origin };
	}
	return {
		type: "reasoning_text",
		text: typeof block?.thinking === "string" ? block.thinking : "",
		...(typeof block?.signature === "string" && block.signature ? { thoughtSignature: block.signature } : {}),
		...origin,
	};
}

function resolveAnthropicServiceTierFromResponse(json: any): string | undefined {
	// A fast-mode response reports `usage.speed: "fast"` next to `usage.service_tier: "standard"`
	// (https://platform.claude.com/docs/en/build-with-claude/fast-mode), and fast is priced
	// on the priority plan, so the speed decides first.
	const usageSpeed = typeof json?.usage?.speed === "string"
		? json.usage.speed.toLowerCase()
		: undefined;
	if (usageSpeed === "fast") return "priority";

	const usageTier = typeof json?.usage?.service_tier === "string"
		? json.usage.service_tier.toLowerCase()
		: undefined;
	if (usageTier === "standard_only") return "standard";
	if (usageTier) return usageTier;

	const responseTier = typeof json?.service_tier === "string"
		? json.service_tier.toLowerCase()
		: undefined;
	if (responseTier === "standard_only") return "standard";
	if (responseTier) return responseTier;

	const responseSpeed = typeof json?.speed === "string" ? json.speed.toLowerCase() : undefined;
	if (responseSpeed === "fast") return "priority";

	return undefined;
}

export const executor: ProviderExecutor = async (args) => executeAnthropic(args);
