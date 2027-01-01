// Purpose: Executor for River's OpenAI-compatible legacy completions endpoint.
// Why: River-1-Base is a base model served only on POST /v1/completions with a raw prompt.
// How: Sends the legacy request upstream and converts its text_completion SSE frames into
// chat completion chunks so the shared text pipeline can account for and re-encode them.

import type { IRChatResponse } from "@core/ir";
import type { ExecutorExecuteArgs, ExecutorResult } from "@executors/types";
import { fetchUpstream } from "@executors/_shared/timing/upstream";
import { normalizeTextUsageForPricing } from "@executors/_shared/usage/text";
import { openAICompletionsToIR } from "@executors/_shared/text-generate/openai-compat/transform-legacy";
import { upstreamTestHeaders } from "@providers/shared/testing";
import {
	openAICompatHeaders,
	openAICompatUrl,
	resolveOpenAICompatKey,
	resolveOpenAICompatModel,
} from "@providers/openai-compatible/config";
import { SseParser } from "@core/sse-parser";

function buildCompletionsPayload(args: ExecutorExecuteArgs, model: string): Record<string, any> {
	const ir = args.ir;
	const legacy = ir.legacyCompletions;
	const payload: Record<string, any> = {
		model,
		prompt: legacy.prompt,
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
	if (ir.frequencyPenalty !== undefined) payload.frequency_penalty = ir.frequencyPenalty;
	if (legacy.echo === true) payload.echo = true;
	if (legacy.ignoreEos === true) payload.ignore_eos = true;
	if (typeof legacy.logprobs === "number") payload.logprobs = legacy.logprobs;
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

export async function executeRiverCompletions(args: ExecutorExecuteArgs): Promise<ExecutorResult> {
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
		return {
			kind: "stream",
			stream: transformTextCompletionStreamToChat(response.body, {
				requestId: args.requestId,
				model: args.ir.model,
			}),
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
