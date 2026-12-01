import type { OpenAICompatConfig } from "../openai-compatible/types";

// Ant Digital Technologies MaaS (Ling models): OpenAI-compatible chat completions, bearer auth,
// base https://maas-api.antdigital.com/v1. /v1/models needs a key.
export const ANT_DIGITAL_OPENAI_COMPAT_CONFIGS = {
	"ant-digital": {
		providerId: "ant-digital",
		baseUrl: "https://maas-api.antdigital.com",
		pathPrefix: "/v1",
		apiKeyEnv: "ANT_DIGITAL_API_KEY",
		supportsResponses: false,
	},
} satisfies Record<string, OpenAICompatConfig>;
