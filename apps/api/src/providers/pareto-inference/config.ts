import type { OpenAICompatConfig } from "../openai-compatible/types";

// Pareto Inference (https://paretoinference.com): OpenAI-compatible chat completions, bearer auth,
// base https://api.paretoinference.com/v1. It also serves /responses and Anthropic /messages; Phaseo uses chat.
// Its /v1/models list is public and carries per-token prices.
export const PARETO_INFERENCE_OPENAI_COMPAT_CONFIGS = {
	"pareto-inference": {
		providerId: "pareto-inference",
		baseUrl: "https://api.paretoinference.com",
		pathPrefix: "/v1",
		apiKeyEnv: "PARETO_INFERENCE_API_KEY",
		supportsResponses: false,
	},
} satisfies Record<string, OpenAICompatConfig>;
