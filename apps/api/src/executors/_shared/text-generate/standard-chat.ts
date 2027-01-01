import { executeOpenAIWire } from "./openai-compat";
import { buildTextExecutor, cherryPickIRParams } from "./shared";

export const standardChat = buildTextExecutor({
	preprocess: (ir, args) => cherryPickIRParams(ir, args.capabilityParams),
	execute: executeOpenAIWire,
	postprocess: (ir) => ir,
	transformStream: (stream) => stream,
});
