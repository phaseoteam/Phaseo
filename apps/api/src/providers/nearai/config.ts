import type { OpenAICompatConfig } from "../openai-compatible/types";

// NEAR AI Cloud (https://docs.near.ai/cloud): OpenAI-compatible chat completions, bearer auth,
// base https://cloud-api.near.ai/v1. Its /v1/models list is public.
export const NEARAI_OPENAI_COMPAT_CONFIGS = {
	nearai: {
		providerId: "nearai",
		baseUrl: "https://cloud-api.near.ai",
		pathPrefix: "/v1",
		apiKeyEnv: "NEAR_AI_API_KEY",
		supportsResponses: false,
	},
} satisfies Record<string, OpenAICompatConfig>;
