// Purpose: Executor for River's OpenAI-compatible legacy completions endpoint.
// Why: River-1-Base is a base model served only on POST /v1/completions with a raw prompt.
// How: Builds a raw prompt from the IR, sends it upstream, and converts text_completion SSE
// into the client protocol stream (Chat Completions, Responses, or Anthropic Messages).

import type { IRChatRequest, IRChatResponse, IRMessage } from "@core/ir";
import type { ExecutorExecuteArgs, ExecutorResult } from "@executors/types";
import { fetchUpstream } from "@executors/_shared/timing/upstream";
import { normalizeTextUsageForPricing } from "@executors/_shared/usage/text";
import { openAICompletionsToIR } from "@executors/_shared/text-generate/openai-compat/transform-legacy";
import { resolveStreamForProtocol } from "@executors/_shared/text-generate/openai-compat";
import { upstreamTestHeaders } from "@providers/shared/testing";
import {
	openAICompatHeaders,
	openAICompatUrl,
	resolveOpenAICompatKey,
	resolveOpenAICompatModel,
} from "@providers/openai-compatible/config";
import { SseParser } from "@core/sse-parser";

function messageText(message: IRMessage): string {
	if (message.role === "tool") {
		return message.toolResults
			.map((result) => result.content)
			.filter(Boolean)
			.join("\n");
	}
	return message.content
		.filter((part): part is Extract<typeof part, { type: "text" }> => part.type === "text")
		.map((part) => part.text)
		.join("");
}

export function buildCompletionsPrompt(ir: IRChatRequest): string {
	const messages = Array.isArray(ir.messages) ? ir.messages : [];
	if (messages.length === 1 && messages[0].role === "user") {
		return messageText(messages[0]);
	}
	const lines = messages.map((message) => `${message.role}: ${messageText(message)}`);
	const lastRole = messages.length ? messages[messages.length - 1].role : null;
	if (lastRole !== "assistant") lines.push("assistant:");
	return lines.join("\n");
}

function unsupportedFeature(ir: IRChatRequest): string | null {
	if (ir.tools?.length) return "tools";
	if (ir.toolChoice) return "tool_choice";
	if (ir.responseFormat && ir.responseFormat.type !== "text") return "response_format";
	if (ir.reasoning) return "reasoning";
	if (ir.audioConfig) return "audio";
	if (ir.modalities?.some((modality) => modality !== "text")) return "modalities";
	if (typeof ir.frequencyPenalty === "number" && ir.frequencyPenalty !== 0) return "frequency_penalty";
	return null;
}

function buildCompletionsPayload(args: ExecutorExecuteArgs, model: string): Record<string, any> {
	const ir = args.ir as IRChatRequest;
	const payload: Record<string, any> = {
		model,
		prompt: buildCompletionsPrompt(ir),
		stream: true,
		stream_options: { include_usage: true },
	};
	if (ir.maxTokens !== undefined) payload.max_tokens = ir.maxTokens;
	if (ir.temperature !== undefined) payload.temperature = ir.temperature;
	if (ir.topP !== undefined) payload.top_p = ir.topP;
	if (ir.topK !== undefined) payload.top_k = ir.topK;
	if (ir.stop !== undefined) payload.stop = ir.stop;
	if (ir.seed !== undefined) payload.seed = ir.seed;
	if (ir.presencePenalty !== undefined) payload.presence_penalty = ir.presencePenalty;
	if (ir.logprobs === true) {
		payload.logprobs = Math.min(5, Math.max(0, ir.topLogprobs ?? 0));
	}
	return payload;
}

export function textCompletionChunkToChatChunk(payload: any, fallback: { requestId: string; model: string }): any {
	if (!payload || typeof payload !== "object") return payload;
	if (payload.error) return payload;
	if (!Array.isArray(payload.choices) && !payload.usage) return payload;
	return {
		id: payload.id ?? fallback.requestId,
		object: "chat.completion.chunk",
		created: payload.created ?? Math.floor(Date.now() / 1000),
		model: payload.model ?? fallback.model,
		choices: Array.isArray(payload.choices)
			? payload.choices.map((choice: any) => {
				const text = typeof choice?.text === "string" ? choice.text : "";
				const finishReason = choice?.finish_reason ?? null;
				return {
					index: choice?.index ?? 0,
					delta: text.length > 0 || finishReason === null ? { content: text } : {},
					logprobs: choice?.logprobs ?? null,
					finish_reason: finishReason,
				};
			})
			: [],
		...(payload.usage ? { usage: payload.usage } : {}),
	};
}

export function transformTextCompletionStreamToChat(
	stream: ReadableStream<Uint8Array>,
	fallback: { requestId: string; model: string },
): ReadableStream<Uint8Array> {
	const reader = stream.getReader();
	const parser = new SseParser();
	const encoder = new TextEncoder();
	let sawDone = false;
	const emit = (controller: ReadableStreamDefaultController<Uint8Array>, data: string) => {
		controller.enqueue(encoder.encode(`data: ${data}\n\n`));
	};
	const emitFrame = (
		controller: ReadableStreamDefaultController<Uint8Array>,
		frame: { data?: string | null },
	) => {
		const data = frame.data;
		if (!data) return;
		if (data === "[DONE]") {
			sawDone = true;
			emit(controller, "[DONE]");
			return;
		}
		let payload: any;
		try {
			payload = JSON.parse(data);
		} catch {
			emit(controller, data);
			return;
		}
		emit(controller, JSON.stringify(textCompletionChunkToChatChunk(payload, fallback)));
	};
	return new ReadableStream<Uint8Array>({
		async start(controller) {
			try {
				while (true) {
					const { value, done } = await reader.read();
					if (done) break;
					if (!value) continue;
					for (const frame of parser.pushBytes(value)) emitFrame(controller, frame);
				}
				for (const frame of parser.flush()) emitFrame(controller, frame);
				if (!sawDone) emit(controller, "[DONE]");
				controller.close();
			} catch (error) {
				controller.error(error);
			}
		},
		async cancel(reason) {
			await reader.cancel(reason).catch(() => undefined);
		},
	});
}

function localClientError(message: string): ExecutorResult {
	return {
		kind: "completed",
		terminal: true,
		localClientError: true,
		upstream: Response.json({
			error: {
				type: "invalid_request_error",
				code: "unsupported_feature",
				message,
			},
		}, { status: 400 }),
		bill: { cost_cents: 0, currency: "USD" },
	};
}

export async function executeRiverCompletions(args: ExecutorExecuteArgs): Promise<ExecutorResult> {
	const unsupported = unsupportedFeature(args.ir as IRChatRequest);
	if (unsupported) {
		return localClientError(`River-1-Base is a base text model and does not support ${unsupported}.`);
	}
	const keyInfo = resolveOpenAICompatKey({
		providerId: "river",
		byokMeta: args.byokMeta,
	});
	const modelForRouting = resolveOpenAICompatModel(
		"river",
		args.providerModelSlug?.trim() || args.ir.model,
	);
	const requestBuildStartMs = Date.now();
	const payload = buildCompletionsPayload(args, modelForRouting);
	try {
		(args.ir as any).rawRequest = payload;
	} catch {
		// ignore if readonly
	}
	const requestBody = JSON.stringify(payload);
	const captureRequest = Boolean(
		args.meta.returnUpstreamRequest ||
		args.meta.echoUpstreamRequest ||
		args.meta.debug?.return_upstream_request ||
		args.meta.debug?.trace,
	);
	const mappedRequest = captureRequest ? requestBody : undefined;
	const requestBuildMs = Math.max(0, Date.now() - requestBuildStartMs);
	const fetchStartMs = Date.now();
	const response = await fetchUpstream(
		args,
		openAICompatUrl("river", "/completions", modelForRouting),
		{
			method: "POST",
			headers: openAICompatHeaders("river", keyInfo.key, upstreamTestHeaders(args.meta)),
			body: requestBody,
		},
	);
	const upstreamHeadersMs = Math.max(0, Date.now() - fetchStartMs);
	const bill = {
		cost_cents: 0,
		currency: "USD",
		usage: undefined as Record<string, any> | undefined,
		upstream_id:
			response.headers.get("x-river-request-id") ||
			response.headers.get("x-request-id") ||
			undefined,
		finish_reason: null as string | null,
	};
	const timing = {
		requestBuildMs,
		upstreamFetchStartMs: fetchStartMs,
		upstreamHeadersMs,
	};
	if (!response.ok) {
		console.error(
			`Upstream error for provider river: ${response.status} ${response.statusText} (model ${modelForRouting}, route completions)`,
		);
		return {
			kind: "completed",
			ir: undefined,
			bill,
			upstream: response,
			keySource: keyInfo.source,
			byokKeyId: keyInfo.byokId,
			mappedRequest,
			timing,
		};
	}
	const contentType = response.headers.get("content-type")?.toLowerCase() ?? "";
	if (contentType.includes("text/event-stream") && response.body) {
		const chatStream = transformTextCompletionStreamToChat(response.body, {
			requestId: args.requestId,
			model: args.ir.model,
		});
		const stream = resolveStreamForProtocol(
			new Response(chatStream, {
				status: 200,
				headers: { "Content-Type": "text/event-stream" },
			}),
			args,
			"chat",
		);
		return {
			kind: "stream",
			stream,
			usageFinalizer: async () => null,
			bill,
			upstream: response,
			keySource: keyInfo.source,
			byokKeyId: keyInfo.byokId,
			mappedRequest,
			timing,
		};
	}
	const json = await response.json();
	const ir: IRChatResponse = openAICompletionsToIR(
		json,
		args.requestId,
		args.ir.model,
		"river",
	);
	const usageMeters = normalizeTextUsageForPricing(json?.usage ?? ir.usage);
	if (usageMeters) bill.usage = usageMeters;
	return {
		kind: "completed",
		ir,
		bill,
		upstream: response,
		keySource: keyInfo.source,
		byokKeyId: keyInfo.byokId,
		mappedRequest,
		rawResponse: json,
		timing,
	};
}
