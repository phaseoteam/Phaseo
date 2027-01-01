// Purpose: ScaleDown Summarize, Extract and Toolcall over OpenAI-compatible Chat Completions,
// and Compress over its own API (see ./compress.ts).
// Why: Summarize and Extract are task models with fixed sampling and no tools; the result
// is a JSON string in choices[0].message.content. Toolcall needs tools and returns exactly
// one tool call with null content (https://docs.scaledown.ai/api-reference/toolcall).
// ScaleDown does not stream ("Streaming is not supported; the full result is returned in
// one response", https://docs.scaledown.ai/api-reference/summarize), but the text
// pipeline always asks executors for a stream, so the one complete result is replayed as
// a stream.

import type { IRChatRequest, IRChatResponse } from "@core/ir";
import type { ExecutorExecuteArgs, ExecutorResult } from "@executors/types";
import { executeOpenAIWire, resolveStreamForProtocol } from "@executors/_shared/text-generate/openai-compat";
import { createSyntheticResponsesStreamFromIR } from "@executors/_shared/text-generate/synthetic-responses-stream";
import { buildTextExecutor, cherryPickIRParams } from "@executors/_shared/text-generate/shared";
import { encodeOpenAIChatResponse } from "@protocols/openai-chat/encode";
import { buildSyntheticServerToolStream } from "@pipeline/surfaces/server-tools.stream";
import type { ProviderExecutor } from "../../types";
import { compressInput, executeCompress } from "./compress";

const SUPPORTED_PARAMS = ["max_tokens", "response_format"];

function invalid(args: ExecutorExecuteArgs, message: string): ExecutorResult {
	return { kind: "completed", terminal: true, localClientError: true,
		upstream: Response.json({ error: "unsupported_provider_feature", message, request_id: args.requestId }, { status: 400 }),
		bill: { cost_cents: 0, currency: "USD" } };
}

function scaledownTask(model: string): "summarize" | "extract" | "toolcall" | "compress" | null {
	const name = model.trim().toLowerCase().split("/").pop() ?? "";
	if (/^summarize(?:-\d+)?$/.test(name)) return "summarize";
	if (/^extract(?:-\d+)?$/.test(name)) return "extract";
	if (/^toolcall(?:-fast)?(?:-\d+)?$/.test(name)) return "toolcall";
	if (/^compress(?:-\d+)?$/.test(name)) return "compress";
	return null;
}

const SAMPLING_PARAMS = [
	"temperature", "topP", "topK", "minP", "seed", "stop",
	"frequencyPenalty", "presencePenalty", "repetitionPenalty", "logitBias",
] as const;

// Toolcall accepts sampling params but ignores them, so they pass through unchanged.
function toolcallRejection(args: ExecutorExecuteArgs, ir: IRChatRequest): ExecutorResult | null {
	if (!ir.tools?.length) return invalid(args, "ScaleDown Toolcall requires a non-empty tools array; it only returns a tool call.");
	if (ir.tools.length > 64) return invalid(args, "ScaleDown Toolcall accepts at most 64 tools.");
	if (ir.tools.some(tool => tool.type && tool.type !== "function")) return invalid(args, "ScaleDown Toolcall supports only function tools.");
	if (new Set(ir.tools.map(tool => tool.name)).size !== ir.tools.length) return invalid(args, "ScaleDown Toolcall needs a unique name for each tool.");
	if (ir.toolChoice === "none") return invalid(args, "ScaleDown Toolcall does not support tool_choice none; it always returns a tool call.");
	if (ir.parallelToolCalls === true) return invalid(args, "ScaleDown Toolcall returns exactly one tool call; parallel tool calls are not supported.");
	if (ir.responseFormat && ir.responseFormat.type !== "text") return invalid(args, "ScaleDown Toolcall only returns tool calls; response_format is not supported.");
	const unsupported = (["logprobs", "topLogprobs", "maxToolCalls"] as const).filter(key => ir[key] !== undefined);
	if (unsupported.length) return invalid(args, `ScaleDown Toolcall does not support: ${unsupported.join(", ")}.`);
	return null;
}

export function preprocess(ir: IRChatRequest, args?: ExecutorExecuteArgs): IRChatRequest {
	const next = cherryPickIRParams(ir, { params: SUPPORTED_PARAMS });
	if (scaledownTask(args?.providerModelSlug?.trim() || ir.model) === "toolcall") {
		// One call per response is the only mode, so an explicit false adds nothing upstream.
		const { parallelToolCalls: _parallel, responseFormat: _format, ...rest } = next;
		return rest;
	}
	if (next.responseFormat?.type === "json_schema") {
		next.responseFormat = { ...next.responseFormat, strict: false };
	}
	return next;
}

// Runs on the caller's request, before preprocess drops unsupported params.
function rejection(args: ExecutorExecuteArgs): ExecutorResult | null {
	const ir = args.ir as IRChatRequest;
	const task = scaledownTask(args.providerModelSlug?.trim() || ir.model);
	if (!task) return invalid(args, "ScaleDown Chat Completions supports summarize, extract, toolcall and compress.");
	if (task === "toolcall") return toolcallRejection(args, ir);
	if (task === "compress") {
		const input = compressInput(ir);
		return typeof input === "string" ? invalid(args, input) : null;
	}
	if (ir.tools?.length) return invalid(args, "ScaleDown Summarize and Extract do not support tools.");
	const unsupported = ([
		...SAMPLING_PARAMS,
		"logprobs", "topLogprobs", "toolChoice", "parallelToolCalls", "maxToolCalls",
	] as const).filter(key => ir[key] !== undefined);
	if (unsupported.length) return invalid(args, `ScaleDown models do not support: ${unsupported.join(", ")}.`);
	if (task === "extract" && ir.responseFormat?.type !== "json_schema") {
		return invalid(args, "ScaleDown Extract requires response_format with type json_schema describing the fields to extract.");
	}
	// Messages' output_config schema is always strict and has no non-strict form, so only
	// an explicit strict request on the OpenAI surfaces is refused.
	if (ir.responseFormat?.type === "json_schema" && ir.responseFormat.strict === true && args.protocol !== "anthropic.messages") {
		return invalid(args, "ScaleDown models do not support strict JSON schemas.");
	}
	return null;
}

/** Replay one complete ScaleDown result as the stream the caller asked for. */
function replayAsStream(args: ExecutorExecuteArgs, result: ExecutorResult): ExecutorResult {
	if (result.kind !== "completed" || !result.ir || !result.upstream.ok) return result;
	const ir = result.ir as IRChatResponse;
	const payload = encodeOpenAIChatResponse(ir, args.requestId);
	const protocol = args.protocol ?? (args.endpoint === "responses" ? "openai.responses" : "openai.chat.completions");
	const synthetic = protocol === "openai.chat.completions"
		? buildSyntheticServerToolStream({ protocol, payload, requestId: args.requestId, model: payload.model, created: payload.created })
		: createSyntheticResponsesStreamFromIR(ir, args.requestId);
	// Messages clients need Messages events, not the Responses events the replay is written in.
	const stream = synthetic && protocol === "anthropic.messages"
		? resolveStreamForProtocol(new Response(synthetic), args, "responses", { canonicalResponsesEvents: true })
		: synthetic;
	if (!stream) throw new Error("scaledown_synthetic_stream_failed");
	return {
		kind: "stream",
		stream,
		streamAlreadyTransformed: true,
		upstream: result.upstream,
		bill: result.bill,
		keySource: result.keySource,
		byokKeyId: result.byokKeyId,
		mappedRequest: result.mappedRequest,
		usageFinalizer: async () => result.bill,
		timing: { ...result.timing, latencyMs: undefined },
	};
}

export async function execute(args: ExecutorExecuteArgs): Promise<ExecutorResult> {
	// Always one non-streaming upstream call; ScaleDown has no streaming mode.
	const result = await executeOpenAIWire(
		{ ...args, ir: { ...(args.ir as IRChatRequest), stream: false } },
		{ forceChat: true, useClientStreamingMode: true },
	);
	return (args.ir as IRChatRequest).stream ? replayAsStream(args, result) : result;
}

const textExecutor = buildTextExecutor({
	preprocess,
	execute,
	postprocess: (ir) => ir,
	transformStream: (stream) => stream,
});

export const executor: ProviderExecutor = async args => {
	const rejected = rejection(args);
	if (rejected) return rejected;
	const ir = args.ir as IRChatRequest;
	if (scaledownTask(args.providerModelSlug?.trim() || ir.model) === "compress") {
		const input = compressInput(ir);
		if (typeof input === "string") return invalid(args, input);
		const result = await executeCompress(args, input);
		return ir.stream ? replayAsStream(args, result) : result;
	}
	return textExecutor(args);
};
