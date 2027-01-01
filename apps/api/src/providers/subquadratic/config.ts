import type { OpenAICompatConfig } from "../openai-compatible/types";

// Subquadratic (SubQ): Savant on OpenAI-compatible Chat Completions and Snap on the System One
// decisions endpoint, both under https://api.subq.ai/v1 with one bearer key
// (https://docs.subq.ai/endpoints/chat-completions-api/). The key comes from the
// GATEWAY_PROVIDER_KEYS bundle, so there is no base URL binding. The Responses API is a
// preview upstream and is not used.
export const SUBQUADRATIC_OPENAI_COMPAT_CONFIGS = {
	subquadratic: {
		providerId: "subquadratic",
		baseUrl: "https://api.subq.ai",
		pathPrefix: "/v1",
		apiKeyEnv: "SUBQ_API_KEY",
		supportsResponses: false,
	},
} satisfies Record<string, OpenAICompatConfig>;
