import type { OpenAICompatConfig } from "../openai-compatible/types";

export const META_API_KEY_ENVS = ["MODEL_API_KEY", "META_MODEL_API_KEY"] as const;

export const META_OPENAI_COMPAT_CONFIGS = {
	meta: {
		providerId: "meta",
		baseUrl: "https://api.meta.ai",
		pathPrefix: "/v1",
		apiKeyEnv: "MODEL_API_KEY",
		baseUrlEnv: "META_MODEL_BASE_URL",
		supportsResponses: true,
	},
} satisfies Record<string, OpenAICompatConfig>;
