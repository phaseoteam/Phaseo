// Purpose: ScaleDown Compress on the chat surfaces (Chat Completions, Responses, Messages).
// Why: Compress has its own /compress/raw/ API (https://docs.scaledown.ai/api-reference/compress)
// that shortens a `context` for a given `prompt`. On the chat surfaces the last user message is
// the prompt, everything before it is the context, and the shortened context comes back as the
// assistant's text, ready to pass to another model.

import type { IRChatRequest, IRChatResponse, IRMessage } from "@core/ir";
import { extractText } from "@core/ir";
import type { ExecutorExecuteArgs, ExecutorResult } from "@executors/types";
import { fetchUpstream } from "@executors/_shared/timing/upstream";
import { normalizeTextUsageForPricing } from "@executors/_shared/usage/text";
import { openAICompatHeaders, resolveOpenAICompatConfig, resolveOpenAICompatKey } from "@providers/openai-compatible/config";
import { upstreamTestHeaders } from "@providers/shared/testing";

export type CompressRate = "auto" | number;

type CompressInput = { context: string; prompt: string; rate: CompressRate };

function roleLabel(message: IRMessage): string {
	if (message.role === "system" || message.role === "developer") return "";
	return message.role === "assistant" ? "Assistant: " : message.role === "tool" ? "Tool: " : "User: ";
}

/** Splits a chat request into ScaleDown's context and prompt, or returns why it can't. */
export function compressInput(ir: IRChatRequest): CompressInput | string {
	if (ir.maxTokens !== undefined && ir.maxTokens !== null) return "ScaleDown Compress does not support output-token limits. Omit max_tokens, max_completion_tokens, or max_output_tokens. The Messages API requires a limit and is not supported.";
	if (ir.tools?.length) return "ScaleDown Compress does not support tools.";
	if (ir.responseFormat && ir.responseFormat.type !== "text") {
		return "ScaleDown Compress returns plain text; response_format is not supported.";
	}
	const nonText = ir.messages.some(message => message.role !== "tool"
		&& message.content.some(part => part.type !== "text" && part.type !== "reasoning_text"));
	if (nonText) return "ScaleDown Compress accepts text only.";

	const rawRate = (ir.vendor?.scaledown as { rate?: unknown } | undefined)?.rate;
	const rate = rawRate === undefined ? "auto" : rawRate;
	if (rate !== "auto" && !(typeof rate === "number" && rate > 0 && rate < 1)) {
		return "provider_options.scaledown.rate must be \"auto\" or a number between 0 and 1 (the fraction of tokens to remove).";
	}

	const lastUser = ir.messages.map(message => message.role).lastIndexOf("user");
	const prompt = lastUser >= 0 ? extractText(ir.messages[lastUser]).trim() : "";
	if (!prompt) return "ScaleDown Compress needs a user message to use as the prompt.";
	const earlier = ir.messages.slice(0, lastUser);
	// System text is unlabelled; conversation turns keep their speaker so the context reads in order.
	const context = earlier
		.map(message => {
			const text = extractText(message).trim();
			return text ? `${roleLabel(message)}${text}` : "";
		})
		.filter(Boolean)
		.join("\n\n");
	if (!context) {
		return "ScaleDown Compress needs context to shorten: put it in a system message (instructions on Responses, system on Messages) or in earlier messages, and the question in the last user message.";
	}
	return { context, prompt, rate };
}

export function compressUrl(): string {
	const base = (resolveOpenAICompatConfig("scaledown").baseUrl ?? "https://api.scaledown.ai").replace(/\/+$/, "");
	return `${base}/compress/raw/`;
}

function failed(args: ExecutorExecuteArgs, status: number, message: string, keyInfo?: { source: any; byokId?: any }): ExecutorResult {
	return { kind: "completed", ir: undefined,
		upstream: Response.json({ error: { message, type: "upstream_error" }, request_id: args.requestId }, { status }),
		bill: { cost_cents: 0, currency: "USD" }, keySource: keyInfo?.source, byokKeyId: keyInfo?.byokId };
}

export async function executeCompress(args: ExecutorExecuteArgs, input: CompressInput): Promise<ExecutorResult> {
	const body = { context: input.context, prompt: input.prompt, scaledown: { rate: input.rate } };
	const mappedRequest = JSON.stringify(body);
	const keyInfo = resolveOpenAICompatKey({ ...args, forceGatewayKey: args.meta.forceGatewayKey });
	const upstream = await fetchUpstream(args, compressUrl(), {
		method: "POST",
		headers: openAICompatHeaders("scaledown", keyInfo.key, upstreamTestHeaders(args.meta)),
		body: mappedRequest,
	});
	if (!upstream.ok) {
		return { kind: "completed", ir: undefined, upstream, bill: { cost_cents: 0, currency: "USD" },
			keySource: keyInfo.source, byokKeyId: keyInfo.byokId, mappedRequest };
	}
	const raw = await upstream.json().catch(() => null) as Record<string, any> | null;
	const results = raw?.results;
	if (!results || results.success === false || typeof results.compressed_prompt !== "string") {
		return failed(args, 502, "ScaleDown Compress did not return a compressed context.", keyInfo);
	}
	const inputTokens = Number(raw?.input_tokens ?? results.original_prompt_tokens ?? raw?.total_original_tokens) || 0;
	const outputTokens = Number(results.compressed_prompt_tokens ?? raw?.total_compressed_tokens) || 0;
	const ir: IRChatResponse = {
		id: args.requestId,
		created: Math.floor(Date.now() / 1000),
		model: args.providerModelSlug?.trim() || "compress",
		provider: "scaledown",
		choices: [{ index: 0, finishReason: "stop",
			message: { role: "assistant", content: [{ type: "text", text: results.compressed_prompt }] } }],
		usage: { inputTokens, outputTokens, totalTokens: inputTokens + outputTokens },
	};
	const bill: ExecutorResult["bill"] = { cost_cents: 0, currency: "USD" };
	const usage = normalizeTextUsageForPricing(ir.usage);
	if (usage) bill.usage = usage;
	return {
		kind: "completed", ir,
		upstream: Response.json(raw, { status: upstream.status }),
		bill, keySource: keyInfo.source, byokKeyId: keyInfo.byokId, mappedRequest, rawResponse: raw,
	};
}
