import type { OpenAICompatConfig } from "../openai-compatible/types";

// BYOK only. Deliberately omit a managed key binding.
export const REQUESTY_OPENAI_COMPAT_CONFIGS = {
	requesty: {
		providerId: "requesty",
		baseUrl: "https://router.requesty.ai/v1",
		supportsResponses: false,
	},
} satisfies Record<string, OpenAICompatConfig>;
