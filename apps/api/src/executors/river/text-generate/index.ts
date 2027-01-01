// Purpose: Executor for river / text-generate.
// Why: Keeps the river OpenAI-compatible gateway route provider-local.
// How: Uses the shared OpenAI wire executor and standard IR parameter handling;
// responses and streams pass through unchanged.

import type { IRChatRequest } from "@core/ir";
import type { ExecutorExecuteArgs, ExecutorResult } from "@executors/types";
import { executeOpenAIWire } from "@executors/_shared/text-generate/openai-compat";
import { buildTextExecutor, cherryPickIRParams } from "@executors/_shared/text-generate/shared";
import { executeRiverCompletions } from "./completions";
import type { ProviderExecutor } from "../../types";

export function preprocess(ir: IRChatRequest, args: ExecutorExecuteArgs): IRChatRequest {
	return cherryPickIRParams(ir, args.capabilityParams);
}

function usesRiverCompletions(args: ExecutorExecuteArgs): boolean {
	if (args.capabilityParams?.legacy_completions) return true;
	const model = String(args.providerModelSlug ?? args.ir?.model ?? "").trim().toLowerCase();
	return model.includes("river-1-base");
}

export async function execute(args: ExecutorExecuteArgs): Promise<ExecutorResult> {
	if (usesRiverCompletions(args)) return executeRiverCompletions(args);
	return executeOpenAIWire(args);
}

export const executor: ProviderExecutor = buildTextExecutor({
	preprocess,
	execute,
	postprocess: <T>(ir: T): T => ir,
	transformStream: (stream: ReadableStream<Uint8Array>) => stream,
});
