import type { OpenAICompatConfig } from "../openai-compatible/types";

// Standard and EU use the logged account. The legacy Worker binding is an
// Infisical reference to that same account. Never fall back across policies.
export const MISTRAL_API_KEY_ENVS = ["MISTRAL_NON_ZDR_API_KEY", "MISTRAL_AI_API_KEY"] as const;

export const MISTRAL_OPENAI_COMPAT_CONFIGS = {
	mistral: {
		providerId: "mistral",
		baseUrl: "https://api.mistral.ai",
		pathPrefix: "/v1",
		apiKeyEnv: MISTRAL_API_KEY_ENVS[0],
		baseUrlEnv: "MISTRAL_BASE_URL",
		supportsResponses: false,
	},
	"mistral-eu": {
		providerId: "mistral-eu",
		baseUrl: "https://api.eu.mistral.ai",
		pathPrefix: "/v1",
		apiKeyEnv: MISTRAL_API_KEY_ENVS[0],
		baseUrlEnv: "MISTRAL_EU_BASE_URL",
		supportsResponses: false,
	},
	"mistral-zdr": {
		providerId: "mistral-zdr",
		baseUrl: "https://api.mistral.ai",
		pathPrefix: "/v1",
		apiKeyEnv: "MISTRAL_ZDR_API_KEY",
		supportsResponses: false,
	},
} satisfies Record<string, OpenAICompatConfig>;
