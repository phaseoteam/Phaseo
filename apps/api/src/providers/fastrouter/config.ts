import type { OpenAICompatConfig } from "../openai-compatible/types";

// BYOK only. Deliberately omit a managed key binding.
export const FASTROUTER_OPENAI_COMPAT_CONFIGS = {
	fastrouter: {
		providerId: "fastrouter",
		baseUrl: "https://api.fastrouter.ai/api/v1",
		supportsResponses: false,
	},
} satisfies Record<string, OpenAICompatConfig>;
