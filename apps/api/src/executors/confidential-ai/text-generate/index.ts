import { executeOpenAIWire } from "@executors/_shared/text-generate/openai-compat";
import { buildTextExecutor, cherryPickIRParams } from "@executors/_shared/text-generate/shared";
import { confidentialFetch } from "@providers/confidential-ai/transport";

export const executor = buildTextExecutor({
	preprocess: (ir, args) => cherryPickIRParams(ir, args.capabilityParams),
	execute: args => executeOpenAIWire(args, {
		forceChat: true,
		useClientStreamingMode: true,
		transport: confidentialFetch,
	}),
	postprocess: ir => ir,
	transformStream: stream => stream,
});
