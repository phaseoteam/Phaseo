// Purpose: SubQ Savant over SubQ's OpenAI-compatible Chat Completions.
// Why: Savant always reasons, fixes temperature at 1 and takes reasoning_effort low, high or max;
// other values, remote image URLs, audio, video, logprobs, logit_bias, web search and tool_choice
// other than auto or none are 400s upstream (https://docs.subq.ai/endpoints/chat-completions-api/).
// How: Rejects those requests locally with a clear message, then uses the shared OpenAI wire
// executor; reasoning effort is mapped in the shared reasoning params (reasoning.ts).

import type { IRChatRequest } from "@core/ir";
import type { ExecutorExecuteArgs, ExecutorResult } from "@executors/types";
import { executeOpenAIWire } from "@executors/_shared/text-generate/openai-compat";
import { buildTextExecutor, cherryPickIRParams } from "@executors/_shared/text-generate/shared";
import type { ProviderExecutor } from "../../types";

function invalid(args: ExecutorExecuteArgs, message: string): ExecutorResult {
	return {
		kind: "completed", terminal: true, localClientError: true,
		upstream: Response.json({ error: "unsupported_provider_feature", message, request_id: args.requestId }, { status: 400 }),
		bill: { cost_cents: 0, currency: "USD" },
	};
}

function rejection(ir: IRChatRequest): string | null {
	if (ir.temperature !== undefined && ir.temperature !== 1) {
		return "SubQ Savant fixes temperature at 1; omit temperature or send 1.";
	}
	if (ir.reasoning?.enabled === false || ir.reasoning?.effort === "none") {
		return "SubQ Savant always reasons and cannot turn reasoning off; choose reasoning effort low, high or max instead.";
	}
	if (ir.logprobs === true || (ir.topLogprobs ?? 0) > 0) return "SubQ Savant does not support logprobs or top_logprobs.";
	if (ir.logitBias && Object.keys(ir.logitBias).length > 0) return "SubQ Savant does not support logit_bias.";
	if (ir.webSearchOptions) return "SubQ Savant does not support web_search_options on Chat Completions.";
	if (ir.modalities?.includes("audio") || ir.audioConfig) return "SubQ Savant does not return audio.";
	if (ir.toolChoice !== undefined && ir.toolChoice !== "auto" && ir.toolChoice !== "none") {
		return "SubQ Savant supports tool_choice auto or none only.";
	}
	for (const message of ir.messages) {
		for (const part of "content" in message && Array.isArray(message.content) ? message.content : []) {
			if (part.type === "audio" || part.type === "video") return "SubQ Savant accepts text, images and PDFs; audio and video are not supported.";
			if (part.type === "image" && !(part.source === "data" || (part.source === "url" && part.data.startsWith("data:")))) {
				return "SubQ Savant images must be base64 data URLs; remote image URLs and file ids are not accepted.";
			}
		}
	}
	return null;
}

export function preprocess(ir: IRChatRequest, args: ExecutorExecuteArgs): IRChatRequest {
	return cherryPickIRParams(ir, args.capabilityParams);
}

export async function execute(args: ExecutorExecuteArgs): Promise<ExecutorResult> {
	return executeOpenAIWire(args);
}

const textExecutor = buildTextExecutor({
	preprocess,
	execute,
	postprocess: ir => ir,
	transformStream: stream => stream,
});

export const executor: ProviderExecutor = async args => {
	const message = rejection(args.ir as IRChatRequest);
	return message ? invalid(args, message) : textExecutor(args);
};
