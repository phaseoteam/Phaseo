// Purpose: OpenAI legacy Completions route for base models.
// Why: Base models such as River-1-Base accept raw prompts on /v1/completions, not chat messages.
// How: Translates the legacy request into the chat pipeline's internal request, then shapes the
// response back into `text_completion` JSON or SSE frames.

import { Hono } from "hono";
import type { Env } from "@/runtime/types";
import { makeEndpointHandler } from "@pipeline/index";
import { CompletionsSchema, type CompletionsRequest } from "@core/schemas";
import { SseParser } from "@core/sse-parser";
import { withRuntime } from "../../utils";

const completionsPipeline = makeEndpointHandler({
	endpoint: "completions",
	schema: CompletionsSchema.transform(completionsToChatBody),
});

export const completionsRoutes = new Hono<Env>();

function promptAsMessageText(prompt: CompletionsRequest["prompt"]): string {
	if (typeof prompt === "string") return prompt;
	if (Array.isArray(prompt) && prompt.length === 1) {
		const first = prompt[0];
		if (typeof first === "string") return first;
	}
	return "";
}

export function completionsToChatBody(input: CompletionsRequest): Record<string, unknown> {
	const body: Record<string, unknown> = {
		model: input.model,
		messages: [{ role: "user", content: promptAsMessageText(input.prompt) }],
		prompt: input.prompt,
		phaseo_completions: {
			prompt: input.prompt,
			...(input.echo !== undefined ? { echo: input.echo } : {}),
			...(input.ignore_eos !== undefined ? { ignore_eos: input.ignore_eos } : {}),
			...(input.logprobs !== undefined ? { logprobs: input.logprobs } : {}),
		},
	};
	const copied = [
		"max_tokens",
		"temperature",
		"top_p",
		"top_k",
		"stop",
		"seed",
		"stream",
		"stream_options",
		"n",
		"presence_penalty",
		"frequency_penalty",
		"echo",
		"ignore_eos",
		"user",
		"metadata",
		"service_tier",
		"provider",
		"routing",
		"meta",
		"debug",
		"echo_upstream_request",
		"provider_options",
		"prompt_cache_key",
		"prompt_cache_options",
		"session_id",
	] as const;
	for (const key of copied) {
		const value = (input as Record<string, unknown>)[key];
		if (value !== undefined) body[key] = value;
	}
	if (input.logprobs !== undefined) body.logprobs = true;
	return body;
}

function extractMessageText(content: unknown): string {
	if (typeof content === "string") return content;
	if (!Array.isArray(content)) return "";
	return content
		.map((part: any) => (part && typeof part.text === "string" ? part.text : ""))
		.join("");
}

export function chatResponseToCompletionsResponse(payload: any): any {
	if (!payload || typeof payload !== "object") return payload;
	if (payload.object !== "chat.completion" || !Array.isArray(payload.choices)) return payload;
	return {
		...payload,
		object: "text_completion",
		choices: payload.choices.map((choice: any) => ({
			index: choice?.index ?? 0,
			text: extractMessageText(choice?.message?.content),
			logprobs: choice?.logprobs ?? null,
			finish_reason: choice?.finish_reason ?? null,
		})),
	};
}

export function chatChunkToCompletionsChunk(payload: any): any {
	if (!payload || typeof payload !== "object") return payload;
	if (payload.error) return payload;
	if (payload.object !== "chat.completion.chunk" && !Array.isArray(payload.choices)) return payload;
	return {
		...payload,
		object: "text_completion",
		choices: Array.isArray(payload.choices)
			? payload.choices.map((choice: any) => ({
				index: choice?.index ?? 0,
				text: typeof choice?.delta?.content === "string" ? choice.delta.content : "",
				logprobs: choice?.logprobs ?? null,
				finish_reason: choice?.finish_reason ?? null,
			}))
			: [],
	};
}

export function transformChatStreamToCompletionsStream(
	stream: ReadableStream<Uint8Array>,
): ReadableStream<Uint8Array> {
	const reader = stream.getReader();
	const parser = new SseParser();
	const encoder = new TextEncoder();
	const emit = (
		controller: ReadableStreamDefaultController<Uint8Array>,
		event: string | null | undefined,
		data: string,
	) => {
		const prefix = event ? `event: ${event}\n` : "";
		controller.enqueue(encoder.encode(`${prefix}data: ${data}\n\n`));
	};
	const emitFrame = (
		controller: ReadableStreamDefaultController<Uint8Array>,
		frame: { event?: string | null; data?: string | null },
	) => {
		const data = frame.data;
		if (!data) return;
		if (data === "[DONE]") {
			emit(controller, frame.event, "[DONE]");
			return;
		}
		let payload: any;
		try {
			payload = JSON.parse(data);
		} catch {
			emit(controller, frame.event, data);
			return;
		}
		emit(controller, frame.event, JSON.stringify(chatChunkToCompletionsChunk(payload)));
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

export async function transformCompletionsResponse(response: Response): Promise<Response> {
	if (!response.ok) return response;
	const contentType = response.headers.get("content-type")?.toLowerCase() ?? "";
	if (contentType.includes("text/event-stream") && response.body) {
		const headers = new Headers(response.headers);
		headers.delete("content-length");
		return new Response(transformChatStreamToCompletionsStream(response.body), {
			status: response.status,
			statusText: response.statusText,
			headers,
		});
	}
	const text = await response.text();
	let payload: any;
	try {
		payload = JSON.parse(text);
	} catch {
		return new Response(text, {
			status: response.status,
			statusText: response.statusText,
			headers: response.headers,
		});
	}
	const headers = new Headers(response.headers);
	headers.delete("content-length");
	return new Response(JSON.stringify(chatResponseToCompletionsResponse(payload)), {
		status: response.status,
		statusText: response.statusText,
		headers,
	});
}

completionsRoutes.post(
	"/",
	withRuntime(async (req) => {
		const response = await completionsPipeline(req);
		return transformCompletionsResponse(response);
	}),
);
