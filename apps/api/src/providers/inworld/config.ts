import type { OpenAICompatConfig } from "../openai-compatible/types";

export const INWORLD_OPENAI_COMPAT_CONFIGS = {
	inworld: {
		providerId: "inworld",
		baseUrl: "https://api.inworld.ai",
		pathPrefix: "/v1",
		apiKeyEnv: "INWORLD_API_KEY",
		apiKeyPrefix: "Basic ",
		supportsResponses: false,
	},
} satisfies Record<string, OpenAICompatConfig>;
