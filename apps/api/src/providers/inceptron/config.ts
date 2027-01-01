import type { OpenAICompatConfig } from "../openai-compatible/types";

// Inceptron (https://inceptron.io): OpenAI-compatible chat completions, bearer auth, base https://api.inceptron.io/v1.
// Its /v1/models list is public.
export const INCEPTRON_OPENAI_COMPAT_CONFIGS = {
	inceptron: {
		providerId: "inceptron",
		baseUrl: "https://api.inceptron.io",
		pathPrefix: "/v1",
		apiKeyEnv: "INCEPTRON_API_KEY",
		supportsResponses: false,
	},
} satisfies Record<string, OpenAICompatConfig>;
