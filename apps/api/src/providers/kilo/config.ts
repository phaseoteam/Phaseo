import type { OpenAICompatConfig } from "../openai-compatible/types";

// BYOK only. Deliberately omit a managed key binding.
export const KILO_OPENAI_COMPAT_CONFIGS = {
	kilo: {
		providerId: "kilo",
		baseUrl: "https://ai-gateway.kilo.ai/api/v1",
		supportsResponses: false,
	},
} satisfies Record<string, OpenAICompatConfig>;
