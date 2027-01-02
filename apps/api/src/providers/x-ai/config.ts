import type { OpenAICompatConfig } from "../openai-compatible/types";

const common = {
	baseUrl: "https://api.x.ai",
	pathPrefix: "/v1",
	apiKeyEnv: "X_AI_API_KEY",
	baseUrlEnv: "XAI_BASE_URL",
	supportsResponses: true,
} as const;

export const X_AI_OPENAI_COMPAT_CONFIGS = {
	"spacex-ai": {
		providerId: "spacex-ai",
		...common,
		// https://docs.grok.com/developers/grok-5-beta serves the beta on its own host.
		modelEndpoints: { "grok-5-beta": { baseUrl: "https://api.grok.com" } },
	},
	"x-ai": {
		providerId: "x-ai",
		...common,
		modelEndpoints: { "grok-5-beta": { baseUrl: "https://api.grok.com" } },
	},
	xai: {
		providerId: "xai",
		...common,
		modelEndpoints: { "grok-5-beta": { baseUrl: "https://api.grok.com" } },
	},
} satisfies Record<string, OpenAICompatConfig>;
