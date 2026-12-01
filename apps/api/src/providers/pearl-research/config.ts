import type { OpenAICompatConfig } from "../openai-compatible/types";

// Pearl Research: OpenAI-compatible chat completions, bearer auth, base https://inference.pearlresearch.ai/v1.
// /v1/models needs a key.
export const PEARL_RESEARCH_OPENAI_COMPAT_CONFIGS = {
	"pearl-research": {
		providerId: "pearl-research",
		baseUrl: "https://inference.pearlresearch.ai",
		pathPrefix: "/v1",
		apiKeyEnv: "PEARL_RESEARCH_API_KEY",
		supportsResponses: false,
	},
} satisfies Record<string, OpenAICompatConfig>;
