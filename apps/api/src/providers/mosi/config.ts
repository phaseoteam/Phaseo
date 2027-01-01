import type { OpenAICompatConfig } from "../openai-compatible/types";

export const MOSI_OPENAI_COMPAT_CONFIGS = {
	mosi: {
		providerId: "mosi",
		baseUrl: "https://api.mosi.cn",
		pathPrefix: "/v1",
		apiKeyEnv: "MOSS_API_KEY",
	},
} satisfies Record<string, OpenAICompatConfig>;
