// lib/gateway/after/payload.ts
// Purpose: After-stage logic for payload shaping, pricing, auditing, and streaming.
// Why: Keeps post-execution side-effects consistent.
// How: Encodes IR into protocol-specific client responses.

import { schemaEnforcementError } from "@core/finish-reason";
import type { PipelineContext } from "../before/types";
import type { RequestResult } from "../execute";
import type { GatewayCompletionsChoice } from "@core/types";
import type { IRChatResponse, IRUsage } from "@core/ir";
import { encodeAnthropicMessagesResponse } from "@/protocols/anthropic-messages/encode";
import { encodeOpenAIResponsesResponse } from "@/protocols/openai-responses/encode";
import { shapeUsageForClient } from "../usage";
import { irUsageToOpenAIStyle, openAICacheWriteTtlDetails } from "@core/cache-usage";

type AnyRecord = Record<string, any>;

function asChatResponse(ir: RequestResult["ir"] | undefined): IRChatResponse | undefined {
	if (!ir || typeof ir !== "object") return undefined;
	if (!Array.isArray((ir as AnyRecord).choices)) return undefined;
	return ir as IRChatResponse;
}

function buildServerToolUsePayload(
	serverToolUse:
		| {
			datetime_requests?: number;
			web_search_requests?: number;
			web_search_results?: number;
			web_search_extra_results?: number;
			web_fetch_requests?: number;
			advisor_requests?: number;
			image_generation_requests?: number;
			apply_patch_requests?: number;
		}
		| undefined,
) {
	if (!serverToolUse || typeof serverToolUse !== "object") return undefined;
	const payload = {
		...(typeof serverToolUse.datetime_requests === "number"
			? { datetime_requests: serverToolUse.datetime_requests }
			: {}),
		...(typeof serverToolUse.web_search_requests === "number"
			? { web_search_requests: serverToolUse.web_search_requests }
			: {}),
		...(typeof serverToolUse.web_search_results === "number"
			? { web_search_results: serverToolUse.web_search_results }
			: {}),
		...(typeof serverToolUse.web_search_extra_results === "number"
			? { web_search_extra_results: serverToolUse.web_search_extra_results }
			: {}),
		...(typeof serverToolUse.web_fetch_requests === "number"
			? { web_fetch_requests: serverToolUse.web_fetch_requests }
			: {}),
		...(typeof serverToolUse.advisor_requests === "number"
			? { advisor_requests: serverToolUse.advisor_requests }
			: {}),
		...(typeof serverToolUse.image_generation_requests === "number"
			? { image_generation_requests: serverToolUse.image_generation_requests }
			: {}),
		...(typeof serverToolUse.apply_patch_requests === "number"
			? { apply_patch_requests: serverToolUse.apply_patch_requests }
			: {}),
	};
	return Object.keys(payload).length > 0 ? payload : undefined;
}

/**
 * Enrich the protocol-encoded response with gateway metadata
 *
 * IMPORTANT: Uses result.normalized which is already protocol-encoded by encodeProtocol().
 * This ensures responses always match the requested endpoint format:
 * - /v1/chat/completions → Chat Completions format
 * - /v1/responses → Responses API format (built via buildResponsesPayload for completeness)
 * - /v1/messages → Anthropic Messages format
 */
export async function enrichSuccessPayload(ctx: PipelineContext, result: RequestResult) {
    // For Anthropic Messages, return the protocol-encoded payload without gateway-only fields.
    if (ctx.endpoint === "messages" || ctx.protocol === "anthropic.messages") {
        return result.normalized ?? {};
    }
    // For Responses API endpoint, use the complete buildResponsesPayload function
    // which includes ALL required fields (instructions, max_output_tokens, tools, etc.)
    if (ctx.endpoint === "responses") {
        const fullPayload = buildResponsesPayload(ctx, result);
        fullPayload.provider = result.provider;
        fullPayload.provider_id = result.provider;
        fullPayload.meta = {
            ...fullPayload.meta,
        };
        if (ctx.meta?.echoUpstreamRequest && result.mappedRequest) {
            fullPayload.upstream_request = result.mappedRequest;
        }
        if (ctx.meta?.debug?.return_upstream_response && result.rawResponse) {
            fullPayload.upstream_response = result.rawResponse;
        }
        return fullPayload;
    }

    // For other endpoints, use the protocol-encoded response (from encodeProtocol in pipeline/index.ts)
    const basePayload = result.normalized;
    const payload: any = basePayload ? structuredClone(basePayload) : {};

    // Separate native response ID (from response body) and upstream request ID (from headers)
    payload.nativeResponseId =
        (payload?.nativeResponseId as string | undefined) ?? null;
    payload.provider = result.provider;
    if (!payload.id) {
        payload.requestId = ctx.requestId;
    }

    payload.meta = {
        ...payload.meta,
    };
    if (ctx.meta?.echoUpstreamRequest && result.mappedRequest) {
        payload.upstream_request = result.mappedRequest;
    }
    if (ctx.meta?.debug?.return_upstream_response && result.rawResponse) {
        payload.upstream_response = result.rawResponse;
    }

    return payload;
}

function buildResponsesPayload(ctx: PipelineContext, result: RequestResult): AnyRecord {
    const raw: AnyRecord | null = (result.rawResponse as AnyRecord | null | undefined) ?? null;
    const ir = asChatResponse(result.ir);
    const request = ctx.body ?? {};
    const startedAt = typeof ctx.meta.startedAtMs === "number"
        ? Math.floor(ctx.meta.startedAtMs / 1000)
        : Math.floor(Date.now() / 1000);
    const now = Math.floor(Date.now() / 1000);
    const status = ir?.asyncStatus ?? raw?.status ?? deriveResponsesStatus(ir);
    const rawUsage = raw?.usage && typeof raw.usage === "object" ? raw.usage : undefined;
    const irUsage = ir?.usage ? encodeResponsesUsage(ir.usage) : undefined;
    // IR usage is authoritative for canonical token mapping.
    // Keep raw non-token fields by layering canonical IR usage over raw usage.
    const usage = irUsage ? { ...(rawUsage ?? {}), ...irUsage } : rawUsage;
    const rawOutputItems = Array.isArray(raw?.output)
        ? raw.output
        : (Array.isArray(raw?.output_items) ? raw.output_items : null);
    const irOutputItems = ir ? buildResponsesOutput(ir, ctx.requestId) : [];
    const sanitizedRawOutputItems =
        Array.isArray(rawOutputItems) && rawOutputItems.length > 0
            ? sanitizeResponsesOutputItems(rawOutputItems)
            : null;
    const hasOrderedNativeOutput = ir?.choices.some((choice) => choice.message.responsesOutput?.length);
    const outputRaw =
        hasOrderedNativeOutput && ir
            ? encodeOpenAIResponsesResponse(ir, ctx.requestId).output
            : Array.isArray(sanitizedRawOutputItems) && sanitizedRawOutputItems.length > 0
            ? sanitizedRawOutputItems
            : irOutputItems;
    const output = backfillAssistantPhaseFromIr(outputRaw, ir);
    const resolvedId = ctx.requestId ?? raw?.id ?? (ctx.requestId ? `resp_${ctx.requestId.replace(/^req_/, "")}` : ctx.requestId);
    // Separate native response ID (from response body) and upstream request ID (from headers)
    const nativeResponseId = raw?.id ?? raw?.nativeResponseId ?? null;

    return {
        id: resolvedId,
        object: "response",
        created_at: raw?.created_at ?? raw?.created ?? startedAt,
        status,
        finish_reason: raw?.finish_reason ?? ir?.choices?.[0]?.finishReason ?? null,
        completed_at: raw?.completed_at ?? (status === "completed" ? now : null),
        error: raw?.error ?? (ir?.choices[0]?.finishDetail === "schema_enforcement_failed" ? schemaEnforcementError : null),
        incomplete_details: raw?.incomplete_details ?? null,
        instructions: raw?.instructions ?? request.instructions ?? null,
        max_output_tokens: raw?.max_output_tokens ?? request.max_output_tokens ?? null,
        max_tool_calls: raw?.max_tool_calls ?? request.max_tool_calls ?? null,
        model: resolveClientModel(raw?.model, ctx.model),
        output,
        parallel_tool_calls: raw?.parallel_tool_calls ?? request.parallel_tool_calls ?? true,
        previous_response_id: raw?.previous_response_id ?? request.previous_response_id ?? null,
        reasoning: raw?.reasoning ?? (request.reasoning
            ? { effort: request.reasoning.effort ?? null, summary: request.reasoning.summary ?? null }
            : { effort: null, summary: null }),
        frequency_penalty: raw?.frequency_penalty ?? request.frequency_penalty ?? null,
        presence_penalty: raw?.presence_penalty ?? request.presence_penalty ?? null,
        store: raw?.store ?? request.store ?? null,
        temperature: raw?.temperature ?? request.temperature ?? null,
        text: raw?.text ?? request.text ?? null,
        tool_choice: raw?.tool_choice ?? request.tool_choice ?? null,
        tools: raw?.tools ?? request.tools ?? [],
        top_logprobs: raw?.top_logprobs ?? request.top_logprobs ?? null,
        top_p: raw?.top_p ?? request.top_p ?? null,
        truncation: raw?.truncation ?? request.truncation ?? "disabled",
        usage,
        user: raw?.user ?? request.user ?? null,
        background: raw?.background ?? request.background ?? null,
        service_tier: raw?.service_tier ?? request.service_tier ?? null,
        safety_identifier: raw?.safety_identifier ?? request.safety_identifier ?? null,
        // Echo the client key, not the workspace-namespaced key sent upstream.
        prompt_cache_key: request.prompt_cache_key ?? null,
        metadata: raw?.metadata ?? request.metadata ?? {},
        nativeResponseId,
    };
}

function backfillAssistantPhaseFromIr(outputRaw: any, ir?: IRChatResponse): any[] {
    const outputItems = Array.isArray(outputRaw) ? outputRaw : [];
    if (!ir || !Array.isArray(ir.choices) || ir.choices.length === 0) return outputItems;

    const phases = ir.choices.map((choice) => choice?.message?.phase);
    if (!phases.some((phase) => phase !== undefined && phase !== null)) {
        return outputItems;
    }

    let assistantMessageIndex = 0;
    return outputItems.map((item) => {
        if (!item || typeof item !== "object") return item;
        const type = String(item.type ?? "").toLowerCase();
        const role = String(item.role ?? "").toLowerCase();
        if (type !== "message" || role !== "assistant") return item;

        const fallbackPhase = phases[assistantMessageIndex];
        assistantMessageIndex += 1;
        if (item.phase !== undefined && item.phase !== null) return item;
        if (fallbackPhase === undefined || fallbackPhase === null) return item;
        return { ...item, phase: fallbackPhase };
    });
}

function sanitizeResponsesOutputItems(outputItems: any[]): any[] {
    return outputItems.filter((item) => {
        if (!item || typeof item !== "object") return true;
        const type = String(item.type ?? "").toLowerCase();
        if (type !== "tool_call") return true;
        return readNamedResponsesToolCall(item) !== null;
    });
}

function readNamedResponsesToolCall(item: any): string | null {
    const name = String(item?.name ?? item?.tool_name ?? item?.function?.name ?? "").trim();
    if (!name || name.toLowerCase() === "tool_call") return null;
    return name;
}

function resolveClientModel(
    rawModel: string | null | undefined,
    ctxModel: string,
): string {
    // The Phaseo model id always wins for client-facing payloads, so provider
    // snapshot and internal slugs (e.g. gpt-5-nano-2025-08-07) never leak.
    if (ctxModel) return ctxModel;
    return rawModel ?? ctxModel;
}

function deriveResponsesStatus(ir?: IRChatResponse) {
    if (ir?.asyncStatus) return ir.asyncStatus;
    const mainChoice = ir?.choices?.[0];
    if (!mainChoice) return "completed";
    if (mainChoice.finishReason === "error") return "failed";
    if (mainChoice.finishReason === "length") return "incomplete";
    return "completed";
}

function encodeResponsesUsage(usage: IRUsage) {
    const inputDetails: Record<string, any> = {};
    const outputDetails: Record<string, number> = {};
    // OpenAI semantics: input_tokens includes cache reads and writes.
    const cache = irUsageToOpenAIStyle(usage);
    if (typeof cache.readTokens === "number") {
        inputDetails.cached_tokens = cache.readTokens;
    }
    if (typeof cache.writeTokens === "number") {
        inputDetails.cache_write_tokens = cache.writeTokens;
    }
    const writeTtlDetails = openAICacheWriteTtlDetails(cache);
    if (writeTtlDetails) inputDetails.cache_write_tokens_details = writeTtlDetails;
    if (typeof usage._ext?.inputImageTokens === "number") {
        inputDetails.input_images = usage._ext.inputImageTokens;
    }
    if (typeof usage._ext?.inputAudioTokens === "number") {
        inputDetails.input_audio = usage._ext.inputAudioTokens;
    }
    if (typeof usage._ext?.inputVideoTokens === "number") {
        inputDetails.input_videos = usage._ext.inputVideoTokens;
    }
    if (typeof usage.reasoningTokens === "number") {
        outputDetails.reasoning_tokens = usage.reasoningTokens;
    }
    if (typeof usage._ext?.outputImageTokens === "number") {
        outputDetails.output_images = usage._ext.outputImageTokens;
    }
    if (typeof usage._ext?.outputAudioTokens === "number") {
        outputDetails.output_audio = usage._ext.outputAudioTokens;
    }
    if (typeof usage._ext?.outputVideoTokens === "number") {
        outputDetails.output_videos = usage._ext.outputVideoTokens;
    }

	const out: any = {
		input_tokens: cache.inputTokens,
		output_tokens: usage.outputTokens,
		total_tokens: cache.totalTokens,
	};
	// The totals above already contain the cache, which overrides raw executor hints.
	if (typeof cache.readTokens === "number") out.cached_read_tokens_are_subset_of_input = true;
	if (typeof cache.writeTokens === "number") {
		out.cached_write_text_tokens = cache.writeTokens;
		out.cached_write_tokens_are_subset_of_input = true;
	}
	if (typeof cache.write5mTokens === "number") {
		out.cached_write_text_tokens_5m = cache.write5mTokens;
	}
	if (typeof cache.write1hTokens === "number") {
		out.cached_write_text_tokens_1h = cache.write1hTokens;
	}
	if (typeof cache.write30mTokens === "number") out.cached_write_text_tokens_30m = cache.write30mTokens;
	if (typeof cache.write12hTokens === "number") out.cached_write_text_tokens_12h = cache.write12hTokens;
	const serverToolUse = buildServerToolUsePayload(usage._ext?.serverToolUse);
	if (serverToolUse) out.server_tool_use = serverToolUse;
	if (Object.keys(inputDetails).length) out.input_tokens_details = inputDetails;
	if (Object.keys(outputDetails).length) out.output_tokens_details = outputDetails;
	return out;
}

function buildResponsesOutput(ir: IRChatResponse, requestId: string) {
    const output: any[] = [];
    ir.choices.forEach((choice, idx) => {
        // Process content parts - separate reasoning from regular text
        const reasoningParts = choice.message.content.filter((p) => p.type === "reasoning_text");
        const textParts = choice.message.content.filter((p) => p.type === "text");
        const imageParts = choice.message.content.filter((p) => p.type === "image");
        const audioParts = choice.message.content.filter((p) => p.type === "audio");

        // Add reasoning output items
        for (const reasoningPart of reasoningParts) {
            output.push({
                type: "reasoning",
                id: `reasoning_${requestId}_${idx}_${output.length}`,
                status: "completed",
                content: [
                    {
                        type: "reasoning_text",
                        text: reasoningPart.text,
                    },
                ],
            });
        }

        // Add message output item with regular text, images, and audio
        if (textParts.length > 0 || imageParts.length > 0 || audioParts.length > 0) {
            output.push({
                type: "message",
                id: `msg_${requestId}_${idx}`,
                status: "completed",
                role: "assistant",
                ...(choice.message.phase !== undefined ? { phase: choice.message.phase } : {}),
                content: [
                    ...textParts.map((p) => ({
                        type: "output_text",
                        text: p.text,
                        annotations: [],
                    })),
                    ...imageParts.map((p: any) => {
                        if (p.source === "data") {
                            return {
                                type: "output_image",
                                b64_json: p.data,
                                mime_type: p.mimeType,
                            };
                        }
                        return {
                            type: "output_image",
                            image_url: {
                                url: p.data,
                            },
                            mime_type: p.mimeType,
                        };
                    }),
                    ...audioParts.map((p: any) => {
                        const mimeType = (() => {
                            if (p.format === "wav") return "audio/wav";
                            if (p.format === "mp3") return "audio/mpeg";
                            if (p.format === "flac") return "audio/flac";
                            if (p.format === "m4a") return "audio/m4a";
                            if (p.format === "ogg") return "audio/ogg";
                            if (p.format === "pcm16") return "audio/l16";
                            if (p.format === "pcm24") return "audio/l24";
                            return "audio/wav";
                        })();
                        if (p.source === "data") {
                            return {
                                type: "output_audio",
                                b64_json: p.data,
                                mime_type: mimeType,
                                ...(p.format ? { format: p.format } : {}),
                            };
                        }
                        return {
                            type: "output_audio",
                            audio_url: {
                                url: p.data,
                            },
                            mime_type: mimeType,
                            ...(p.format ? { format: p.format } : {}),
                        };
                    }),
                ],
            });
        }

        // Add function calls
        if (choice.message.toolCalls && choice.message.toolCalls.length > 0) {
            for (const toolCall of choice.message.toolCalls) {
                output.push({
                    type: "function_call",
                    call_id: toolCall.id,
                    name: toolCall.name,
                    arguments: toolCall.arguments,
                });
            }
        }
    });
    return output;
}

export function extractFinishReason(payload: any): string | null {
    // Chat Completions format: choices[].finish_reason
    if (Array.isArray(payload?.choices)) {
        return payload.choices.find((c: any) => typeof c?.finish_reason === "string")?.finish_reason ?? null;
    }

    // Anthropic Messages format: stop_reason at top level
    if (typeof payload?.stop_reason === "string") {
        return payload.stop_reason;
    }

    // Responses API format: status field + output items
    if (payload?.status) {
        if (payload.status === "failed") return "error";
        if (payload.status === "incomplete") {
            const reason = payload?.incomplete_details?.reason ?? payload?.error?.code ?? null;
            if (reason && String(reason).toLowerCase().includes("content")) return "content_filter";
            return "length";
        }
        if (payload.status === "completed") {
            const output = payload?.output ?? payload?.output_items ?? [];
            if (Array.isArray(output)) {
                const hasToolCall = output.some((item: any) => {
                    const type = String(item?.type ?? "").toLowerCase();
                    return (
                        type === "function_call" ||
                        (type === "tool_call" && readNamedResponsesToolCall(item) !== null)
                    );
                });
                if (hasToolCall) return "tool_calls";
            }
            return "stop";
        }
    }

    return null;
}

/** Endpoints whose client usage reports `cost` and `cost_details`. */
const USAGE_COST_ENDPOINTS = new Set<string>(["chat.completions", "completions", "responses", "messages", "embeddings"]);

const NANOS_PER_USD = 1_000_000_000;

function finiteNanos(value: unknown): number | undefined {
    const numeric = typeof value === "number" ? value : typeof value === "string" && value.trim() ? Number(value) : NaN;
    return Number.isFinite(numeric) ? numeric : undefined;
}

/**
 * `usage.cost` (USD) and `usage.cost_details`, read from the pricing result already attached
 * to the usage; nothing is priced again here. On a buffered response that pricing is the
 * settled charge, after any BYOK fee, data-sharing discount or zero-output waiver.
 * `upstream_inference_cost` is what the provider bills the customer's own key on a BYOK
 * request (our price card's figure for the request); otherwise it is null, because the
 * customer pays only `cost`.
 */
export function usageCostFields(pricing: unknown): {
    cost: number;
    cost_details: { upstream_inference_cost: number | null };
} | undefined {
    if (!pricing || typeof pricing !== "object") return undefined;
    const record = pricing as AnyRecord;
    const totalNanos = finiteNanos(record.total_nanos ?? record.totalNanos);
    if (totalNanos === undefined) return undefined;
    const upstreamNanos = finiteNanos(record.byok_reference_total_nanos);
    return {
        cost: totalNanos / NANOS_PER_USD,
        cost_details: {
            upstream_inference_cost: upstreamNanos === undefined ? null : upstreamNanos / NANOS_PER_USD,
        },
    };
}

export function presentUsageForClient(usage: any, ctx?: { endpoint?: PipelineContext["endpoint"]; body?: any }) {
    if (!usage || typeof usage !== "object") return usage;
    const shaped = shapeUsageForClient(usage, { endpoint: ctx?.endpoint, body: ctx?.body });
    const inputTokens = shaped.input_tokens ?? shaped.input_text_tokens ?? shaped.prompt_tokens ?? 0;
    const outputTokens = shaped.output_tokens ?? shaped.output_text_tokens ?? shaped.completion_tokens ?? 0;
    const totalTokens = shaped.total_tokens ?? inputTokens + outputTokens;
    const embeddingTokens = shaped.embedding_tokens ?? shaped.input_tokens ?? shaped.input_text_tokens;
    const outputVideoSeconds =
        typeof shaped.output_video_seconds === "number"
            ? shaped.output_video_seconds
            : undefined;

    const inputDetails = shaped.input_tokens_details ?? shaped.input_details ?? {};
    const outputDetails = shaped.output_tokens_details ?? shaped.completion_tokens_details ?? {};
    const serverToolUse =
        shaped.server_tool_use && typeof shaped.server_tool_use === "object"
            ? shaped.server_tool_use
            : undefined;
    const serviceTier = shaped.service_tier ?? shaped.serviceTier;

    const pricing = (() => {
        const p = shaped.pricing ?? shaped.pricing_breakdown;
        if (!p) return undefined;
        return {
            total_nanos: p.total_nanos ?? p.totalNanos ?? 0,
            total_usd_str: p.total_usd_str ?? p.totalUsdStr ?? (typeof p.total_nanos === "number" ? (p.total_nanos / 1e9).toString() : undefined),
            total_cents: p.total_cents ?? p.totalCents ?? 0,
            currency: p.currency ?? "USD",
            lines: p.lines ?? [],
        };
    })();
    const costFields = USAGE_COST_ENDPOINTS.has(String(ctx?.endpoint ?? ""))
        ? usageCostFields(shaped.pricing ?? shaped.pricing_breakdown)
        : undefined;

    if (ctx?.endpoint === "chat.completions" || ctx?.endpoint === "completions") {
        const out: any = {
            prompt_tokens: inputTokens,
            completion_tokens: outputTokens,
            total_tokens: totalTokens,
        };
        if (Object.keys(inputDetails).length) out.prompt_tokens_details = inputDetails;
        if (Object.keys(outputDetails).length) out.completion_tokens_details = outputDetails;
        if (serverToolUse) out.server_tool_use = serverToolUse;
        if (typeof serviceTier === "string") out.service_tier = serviceTier;
        if (pricing) out.pricing = pricing;
        if (costFields) Object.assign(out, costFields);
        return out;
    }

    const out: any = {
        input_tokens: inputTokens,
        output_tokens: outputTokens,
        total_tokens: totalTokens,
    };
    if (outputVideoSeconds !== undefined) {
        out.output_video_seconds = outputVideoSeconds;
    }
    if (ctx?.endpoint === "embeddings" && embeddingTokens != null) {
        out.embedding_tokens = embeddingTokens;
    }

    if (Object.keys(inputDetails).length) out.input_tokens_details = inputDetails;
    if (Object.keys(outputDetails).length) out.output_tokens_details = outputDetails;
    if (ctx?.endpoint === "responses") {
        // A Responses usage object always has both detail objects (the OpenAI SDKs require them):
        // no cached, cache-write or reasoning tokens reported is 0, which is also what was billed.
        out.input_tokens_details = { cached_tokens: 0, cache_write_tokens: 0, ...(out.input_tokens_details ?? {}) };
        out.output_tokens_details = { reasoning_tokens: 0, ...(out.output_tokens_details ?? {}) };
    }
    if (serverToolUse) out.server_tool_use = serverToolUse;
    if (typeof serviceTier === "string") out.service_tier = serviceTier;
    if (pricing) out.pricing_breakdown = pricing;
    if (costFields) Object.assign(out, costFields);
    return out;
}

function resolveTopLevelPricingUsage(usage: any): {
	totalNanos: number;
	totalCents: number;
	currency: string;
	lines: any[];
} | undefined {
	const pricing = usage?.pricing_breakdown ?? usage?.pricing;
	if (!pricing || typeof pricing !== "object") return undefined;

	const totalNanos =
		typeof pricing.total_nanos === "number"
			? pricing.total_nanos
			: (typeof pricing.totalNanos === "number" ? pricing.totalNanos : 0);
	const totalCents =
		typeof pricing.total_cents === "number"
			? pricing.total_cents
			: (typeof pricing.totalCents === "number" ? pricing.totalCents : 0);
	const currency = typeof pricing.currency === "string" ? pricing.currency : "USD";
	const lines = Array.isArray(pricing.lines) ? pricing.lines : [];

	if (totalNanos <= 0 && totalCents <= 0 && lines.length === 0) return undefined;
	return { totalNanos, totalCents, currency, lines };
}

function attachTopLevelPricing(body: any, usage: any) {
	if (!body || typeof body !== "object") return body;
	const pricing = resolveTopLevelPricingUsage(usage);
	if (!pricing) return body;
	if (body.cost_nanos == null) body.cost_nanos = pricing.totalNanos;
	if (body.cost_cents == null) body.cost_cents = pricing.totalCents;
	if (body.currency == null) body.currency = pricing.currency;
	if (!Array.isArray(body.pricing_lines)) body.pricing_lines = pricing.lines;
	return body;
}

function toOaiChatChoices(choices: GatewayCompletionsChoice[] | undefined) {
    if (!Array.isArray(choices)) return [];
    return choices.map((c) => ({
        index: c.index ?? 0,
        message: {
            ...c.message,
            // The encoder puts refusal and annotations on the message, as Chat documents.
            refusal: (c.message as any)?.refusal ?? (c as any).refusal ?? null,
            annotations: (c.message as any)?.annotations ?? (c as any).annotations ?? [],
        },
        logprobs: c.logprobs ?? null,
        finish_reason: c.finish_reason ?? null,
    }));
}

function buildChatCompletionsPayload(
    ctx: PipelineContext,
    result: RequestResult,
    payload: any
) {
    const ir = asChatResponse(result.ir);
    const created = payload?.created ??
        (typeof ctx.meta.startedAtMs === "number"
            ? Math.floor(ctx.meta.startedAtMs / 1000)
            : Math.floor(Date.now() / 1000));
    const resolvedId = payload?.id ??
        payload?.requestId ??
        ctx.requestId ??
        payload?.nativeResponseId ??
        null;
    const nativeResponseId =
        payload?.nativeResponseId ??
        ir?.nativeId ??
        null;
    const choices = (() => {
        if (Array.isArray(payload?.choices)) {
            return toOaiChatChoices(payload.choices);
        }
        if (ir?.choices) {
            return ir.choices.map((choice) => {
                // Extract text and reasoning content
                const textParts = choice.message.content.filter((p) => p.type === "text");
                const reasoningParts = choice.message.content.filter((p) => p.type === "reasoning_text");
                const imageParts = choice.message.content.filter((p) => p.type === "image");

                // Combine all text parts for content field
                const content = textParts.map((p) => p.text).join("");

                // Add reasoning_content if present (for Z.AI compatibility)
                const reasoningContent = reasoningParts.map((p) => p.text).join("");
                const images = imageParts.map((p: any) => ({
                    type: "image_url",
                    image_url: {
                        url: p.source === "data"
                            ? `data:${p.mimeType || "image/png"};base64,${p.data}`
                            : p.data,
                    },
                    ...(p.mimeType ? { mime_type: p.mimeType } : {}),
                }));

                return {
                    index: choice.index ?? 0,
                    message: {
                        role: "assistant",
                        content,
                        ...(images.length > 0 ? { images } : {}),
                        ...(reasoningContent ? { reasoning_content: reasoningContent } : {}),
                        tool_calls: choice.message.toolCalls?.map((tc) => ({
                            id: tc.id,
                            type: "function" as const,
                            function: {
                                name: tc.name,
                                arguments: tc.arguments,
                            },
                        })),
                        refusal: (choice.message as any)?.refusal ?? null,
                    },
                    logprobs: choice.logprobs ?? null,
                    finish_reason: choice.finishReason ?? null,
                };
            });
        }
        return [];
    })();
    const payloadUsage = payload?.usage && typeof payload.usage === "object" ? payload.usage : undefined;
    const irUsage = ir?.usage ? encodeChatUsage(ir.usage) : undefined;
    // IR usage is authoritative for canonical token mapping.
    // Keep payload non-token fields by layering canonical IR usage over payload usage.
    const usageRaw = irUsage ? { ...(payloadUsage ?? {}), ...irUsage } : payloadUsage;
    const usage = usageRaw ? presentUsageForClient(usageRaw, { endpoint: "chat.completions" }) : undefined;

    const body: any = {
        id: resolvedId,
        nativeResponseId,
        object: "chat.completion",
        created,
        model: payload?.model ?? ctx.model,
        provider: payload?.provider ?? result.provider,
        provider_id: payload?.provider_id ?? payload?.provider ?? result.provider,
        choices,
        ...(usage ? { usage } : {}),
    };
    if (nativeResponseId == null) {
        delete body.nativeResponseId;
    }
    const observedServiceTier = (ir?.usage as any)?.serviceTier ?? ir?.serviceTier;
    if (observedServiceTier || "service_tier" in (payload ?? {}) || ctx.body?.service_tier) {
        body.service_tier = observedServiceTier ?? payload?.service_tier ?? ctx.body?.service_tier ?? null;
    }
    if ("system_fingerprint" in (payload ?? {})) {
        body.system_fingerprint = payload?.system_fingerprint ?? null;
    }
    return body;
}

function buildAnthropicMessagesPayload(
    ctx: PipelineContext,
    result: RequestResult,
    payload: any,
    opts: { includeMeta: boolean; meta?: any }
) {
    const ir = asChatResponse(result.ir);
    const encoded = ir
        ? encodeAnthropicMessagesResponse(ir)
        : null;

    const candidate =
        (payload && payload.type === "message" && payload.role === "assistant") ? payload :
            ((result.rawResponse && (result.rawResponse as any).type === "message" && (result.rawResponse as any).role === "assistant")
                ? result.rawResponse
                : null);

    const base = encoded ?? (candidate ? structuredClone(candidate) : null) ?? {
        id: ctx.requestId,
        type: "message",
        role: "assistant",
        content: [],
        model: ctx.model,
        stop_reason: null,
        stop_sequence: null,
    };

    if (base && Array.isArray(base.content)) {
        for (const block of base.content) {
            if (block?.type === "text" && !("citations" in block)) {
                block.citations = null;
            }
            if (block?.type === "thinking" && !("signature" in block)) {
                block.signature = "";
            }
        }
    }

    base.id = base.id ?? ctx.requestId;
    base.model = base.model ?? ir?.model ?? ctx.model;
    base.stop_sequence = base.stop_sequence ?? null;

    const usage = base.usage ?? (ir?.usage ? encodeAnthropicMessagesResponse(ir).usage : undefined);
    base.usage = normalizeAnthropicUsage(usage, ir?.usage);

    delete base.nativeResponseId;
    delete base.provider;
    delete base.requestId;
    delete base.upstreamRequestId;
    delete base.upstream_request_id;
    if (!opts.includeMeta) {
        delete base.meta;
    }

    return base;
}

export function normalizeAnthropicUsage(raw: any, irUsage?: IRUsage) {
    const hasAnthropicCacheFields =
        typeof raw?.cache_read_input_tokens === "number" ||
        typeof raw?.cache_creation_input_tokens === "number";
    const details = raw?.input_tokens_details ?? raw?.prompt_tokens_details;
    const openAIRead = typeof details?.cached_tokens === "number" ? details.cached_tokens : undefined;
    const openAIWrite = typeof details?.cache_write_tokens === "number" ? details.cache_write_tokens : undefined;
    if (!hasAnthropicCacheFields && (openAIRead !== undefined || openAIWrite !== undefined)) {
        // Gateway usage follows OpenAI semantics (input includes the cache); the Messages
        // surface reports input_tokens without cache reads and writes, as Anthropic does.
        const totalInput = Number(raw?.input_tokens ?? 0);
        // Client usage shaping drops the TTL split, so fall back to the response's IR for it.
        const pickCount = (...values: unknown[]) =>
            values.find((value): value is number => typeof value === "number" && Number.isFinite(value));
        const write5m = openAIWrite === undefined ? undefined : pickCount(
            raw?.cached_write_text_tokens_5m,
            raw?.cache_creation?.ephemeral_5m_input_tokens,
            irUsage?._ext?.cachedWriteTokens5m,
        );
        const write1h = openAIWrite === undefined ? undefined : pickCount(
            raw?.cached_write_text_tokens_1h,
            raw?.cache_creation?.ephemeral_1h_input_tokens,
            irUsage?._ext?.cachedWriteTokens1h,
        );
        const uncachedInput = Math.max(0, totalInput - (openAIRead ?? 0) - (openAIWrite ?? 0));
        // The OpenAI-style details restate the same cache counts; Messages reports them once.
        // Input no longer contains the cache, so OpenAI-style subset hints would be wrong here.
        const {
            input_tokens_details: _inputDetails,
            prompt_tokens_details: _promptDetails,
            cached_read_tokens_are_subset_of_input: _readSubset,
            cached_write_tokens_are_subset_of_input: _writeSubset,
            ...anthropicRaw
        } = raw ?? {};
        return normalizeAnthropicUsage({
            ...anthropicRaw,
            input_tokens: uncachedInput,
            ...(typeof raw?.total_tokens === "number"
                ? { total_tokens: uncachedInput + Number(raw?.output_tokens ?? 0) }
                : {}),
            cache_read_input_tokens: openAIRead ?? 0,
            cache_creation_input_tokens: openAIWrite ?? 0,
            ...(write5m !== undefined || write1h !== undefined
                ? { cache_creation: { ephemeral_5m_input_tokens: write5m ?? 0, ephemeral_1h_input_tokens: write1h ?? 0 } }
                : {}),
        }, irUsage);
    }
    const inputTokens = raw?.input_tokens ?? irUsage?.inputTokens ?? 0;
    const outputTokens = raw?.output_tokens ?? irUsage?.outputTokens ?? 0;
    const serviceTier = raw?.service_tier ?? (irUsage as any)?.serviceTier ?? null;
    const resolvedTier =
        serviceTier === "fast"
            ? "priority"
            : serviceTier === "standard" || serviceTier === "priority" || serviceTier === "batch"
                ? serviceTier
                : null;
    const extras = raw && typeof raw === "object" ? { ...raw } : {};
    delete extras.cache_creation;
    delete extras.cache_creation_input_tokens;
    delete extras.cache_read_input_tokens;
    // Internal meters for OpenAI write lifetimes: Messages usage has no such fields.
    delete extras.cached_write_text_tokens_30m;
    delete extras.cached_write_text_tokens_12h;
    delete extras.input_tokens;
    delete extras.output_tokens;
    delete extras.server_tool_use;
    delete extras.service_tier;
    return {
        ...extras,
        cache_creation: raw?.cache_creation ?? null,
        cache_creation_input_tokens: raw?.cache_creation_input_tokens ?? null,
        cache_read_input_tokens: raw?.cache_read_input_tokens ?? null,
        input_tokens: inputTokens,
        output_tokens: outputTokens,
        server_tool_use: raw?.server_tool_use ?? null,
        service_tier: resolvedTier,
    };
}

function encodeChatUsage(usage: IRUsage) {
    // OpenAI semantics: input_tokens includes cache reads and writes.
    const cache = irUsageToOpenAIStyle(usage);
    const inputTextTokens = Math.max(0, cache.inputTokens - (cache.readTokens ?? 0) - (cache.writeTokens ?? 0));
    return {
        input_tokens: cache.inputTokens,
        output_tokens: usage.outputTokens,
        total_tokens: cache.totalTokens,
        ...(typeof (usage as any).serviceTier === "string"
            ? { service_tier: (usage as any).serviceTier }
            : {}),
        input_details: cache.readTokens || cache.writeTokens
            ? {
                cached_tokens: cache.readTokens,
                cache_write_tokens: cache.writeTokens,
                input_images: usage._ext?.inputImageTokens,
                input_audio: usage._ext?.inputAudioTokens,
                input_videos: usage._ext?.inputVideoTokens,
            }
            : undefined,
        output_tokens_details:
            usage.reasoningTokens || usage._ext?.outputImageTokens || usage._ext?.outputAudioTokens
                ? {
                    reasoning_tokens: usage.reasoningTokens,
                    output_images: usage._ext?.outputImageTokens,
                    output_audio: usage._ext?.outputAudioTokens,
                    output_videos: usage._ext?.outputVideoTokens,
                }
                : undefined,
        input_text_tokens: inputTextTokens,
        output_text_tokens: usage.outputTokens,
        cached_read_text_tokens: cache.readTokens,
        cached_read_tokens_are_subset_of_input: typeof cache.readTokens === "number" ? true : undefined,
        cached_write_tokens_are_subset_of_input: typeof cache.writeTokens === "number" ? true : undefined,
        reasoning_tokens: usage.reasoningTokens,
        cached_write_text_tokens: cache.writeTokens,
        cached_write_text_tokens_5m: cache.write5mTokens,
        cached_write_text_tokens_1h: cache.write1hTokens,
        cached_write_text_tokens_30m: cache.write30mTokens,
        cached_write_text_tokens_12h: cache.write12hTokens,
		"x-spent-credits": usage._ext?.spentCredits,
        server_tool_use: buildServerToolUsePayload(usage._ext?.serverToolUse),
    };
}

export function formatClientPayload(args: {
    ctx: PipelineContext;
    result: RequestResult;
    payload: any;
    includeMeta: boolean;
}) {
    const { ctx, result, payload, includeMeta } = args;
    const meta = (() => {
        if (!includeMeta || !payload?.meta) return undefined;
        const clean = { ...payload.meta };
        delete (clean as any).provider;
        delete (clean as any).endpoint;
        delete (clean as any).model;
        delete (clean as any).requestId;
        delete (clean as any).finish_reason;
        delete (clean as any).timing;
        return clean;
    })();

    const usage = presentUsageForClient(payload?.usage, { endpoint: ctx.endpoint, body: ctx.body });

    if (ctx.endpoint === "messages" || ctx.protocol === "anthropic.messages") {
        const response = buildAnthropicMessagesPayload(ctx, result, payload, {
            includeMeta,
            meta,
        });
        if (usage) {
            response.usage = normalizeAnthropicUsage(usage, asChatResponse(result.ir)?.usage);
        }
        return attachTopLevelPricing(response, usage);
    }

    if (ctx.endpoint === "chat.completions" || ctx.endpoint === "completions") {
        if (ctx.protocol === "anthropic.messages") {
            return buildAnthropicMessagesPayload(ctx, result, payload, {
                includeMeta,
                meta,
            });
        }
        const body = buildChatCompletionsPayload(ctx, result, payload);
        if (ctx.meta?.echoUpstreamRequest && payload?.upstream_request) {
            body.upstream_request = payload.upstream_request;
        }
        if (meta) body.meta = meta;
        if (usage) body.usage = usage;
        return attachTopLevelPricing(body, usage);
    }

    if (ctx.endpoint === "responses") {
        // Use buildResponsesPayload to ensure all required OpenAI Responses API fields are present
        // This is critical for both streaming and non-streaming responses
        const body = buildResponsesPayload(ctx, result);

        // Override with streamed payload fields if they exist (for streaming responses)
        // The streamed payload may have accumulated data from SSE chunks
        if (payload) {
            Object.assign(body, payload);
            // Re-apply id resolution to ensure consistency
            body.id = payload.id ?? body.id;
            body.nativeResponseId = payload.nativeResponseId ?? body.nativeResponseId;
        }

        // Handle usage visibility flag
        if (usage) {
            body.usage = usage;
        }

        // Clean up nativeResponseId if null
        if (body.nativeResponseId == null) {
            delete body.nativeResponseId;
        }

        // Add meta and upstream_request if needed
        if (ctx.meta?.echoUpstreamRequest && payload?.upstream_request) {
            body.upstream_request = payload.upstream_request;
        }
        if (meta) body.meta = meta;

        return attachTopLevelPricing(body, usage);
    }

	if (ctx.endpoint === "decisions" || ctx.endpoint === "extractions") {
		const {
			provider,
			provider_id: _providerId,
			requestId,
			meta: _m,
			usage: _u,
			model,
			answers,
			...rest
		} = payload ?? {};
		const body: any = {
			model: model ?? ctx.model,
			answers: answers && typeof answers === "object" ? answers : {},
			...(requestId ? { request_id: requestId } : {}),
			...rest,
			...(usage ? { usage } : {}),
		};
		if (meta) body.meta = meta;
		return attachTopLevelPricing(body, usage);
	}

	if (ctx.endpoint === "moderations") {
		const {
			provider,
            requestId,
            meta: _m,
            usage: _u,
            id: payloadId,
            nativeResponseId: payloadNativeResponseId,
            nativeId: payloadNativeId,
            ...rest
        } = payload ?? {};
        const resolvedId = payloadId ?? requestId ?? ctx.requestId ?? null;
        const nativeResponseId = payloadNativeResponseId ?? payloadNativeId ?? null;
        const body: any = {
            object: "moderation",
            id: resolvedId,
            ...rest,
            ...(usage ? { usage } : {}),
        };
        if (nativeResponseId != null) {
            body.nativeResponseId = nativeResponseId;
        }
		if (meta) body.meta = meta;
		return attachTopLevelPricing(body, usage);
	}

	if (ctx.endpoint === "rerank") {
		const {
			provider,
			requestId,
			meta: _m,
			usage: _u,
			id: payloadId,
			nativeResponseId: payloadNativeResponseId,
			nativeId: payloadNativeId,
			results,
			object,
			model,
			...rest
		} = payload ?? {};
		const resolvedId = payloadId ?? requestId ?? ctx.requestId ?? null;
		const nativeResponseId = payloadNativeResponseId ?? payloadNativeId ?? null;
		const body: any = {
			object: object ?? "list",
			id: resolvedId,
			model: model ?? ctx.model,
			results: Array.isArray(results) ? results : [],
			...rest,
			...(usage ? { usage } : {}),
		};
		if (nativeResponseId != null) {
			body.nativeResponseId = nativeResponseId;
		}
		if (meta) body.meta = meta;
		return attachTopLevelPricing(body, usage);
	}

	// Fallback: keep payload structure
	const fallback: any = {
        requestId: ctx.requestId,
        ...payload,
        ...(usage ? { usage } : {}),
    };
    if (meta) fallback.meta = meta;
    return attachTopLevelPricing(fallback, usage);
}
