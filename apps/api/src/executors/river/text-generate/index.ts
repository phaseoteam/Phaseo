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

function isRiverBaseModel(args: ExecutorExecuteArgs): boolean {
	const model = String(args.providerModelSlug ?? args.ir?.model ?? "").trim().toLowerCase();
	return model.includes("river-1-base");
}

export async function execute(args: ExecutorExecuteArgs): Promise<ExecutorResult> {
	if (args.ir?.legacyCompletions) return executeRiverCompletions(args);
	if (isRiverBaseModel(args)) {
		return {
			kind: "completed",
			terminal: true,
			localClientError: true,
			upstream: Response.json({
				error: {
					type: "invalid_request_error",
					code: "completions_endpoint_required",
					message: "River-1-Base is a base model. Call it on /v1/completions with a prompt.",
				},
			}, { status: 400 }),
			bill: { cost_cents: 0, currency: "USD" },
		};
	}
	return executeOpenAIWire(args);
}

export const executor: ProviderExecutor = buildTextExecutor({
	preprocess,
	execute,
	postprocess: <T>(ir: T): T => ir,
	transformStream: (stream: ReadableStream<Uint8Array>) => stream,
});
