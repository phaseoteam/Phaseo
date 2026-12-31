import type { IRChatRequest } from "@core/ir";
import { executeOpenAIWire } from "@executors/_shared/text-generate/openai-compat";
import type { ProviderExecutor } from "@executors/types";

// https://docs.celeris.ai/making-requests.md
export const executor: ProviderExecutor = async args => {
	const ir = args.ir as IRChatRequest;
	const forcedTool = ir.toolChoice === "required" || typeof ir.toolChoice === "object";
	const jsonMode = ir.responseFormat?.type === "json_object" || ir.responseFormat?.type === "json_schema";
	if (!forcedTool && !jsonMode) return executeOpenAIWire(args);
	if (ir.stream) return {
		kind: "completed", localClientError: true, bill: { cost_cents: 0, currency: "USD" },
		upstream: Response.json({ error: {
			message: "Celeris requires stream=false for required or named tools and JSON output.",
		} }, { status: 400 }),
	};
	return executeOpenAIWire({
		...args, ir: { ...ir, stream: false, streamOptions: undefined },
	}, { useClientStreamingMode: true });
};
