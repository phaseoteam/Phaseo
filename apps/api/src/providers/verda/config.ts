import type { OpenAICompatConfig } from "../openai-compatible/types";

export const VERDA_OPENAI_COMPAT_CONFIGS = {
	verda: {
		providerId: "verda",
		baseUrl: "https://inference.verda.com",
		pathPrefix: "/v1",
		apiKeyEnv: "VERDA_API_KEY",
		supportsResponses: false,
	},
} satisfies Record<string, OpenAICompatConfig>;
