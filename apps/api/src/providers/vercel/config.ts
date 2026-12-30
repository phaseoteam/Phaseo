import type { OpenAICompatConfig } from "../openai-compatible/types";

// BYOK only. Deliberately omit a managed key binding.
export const VERCEL_OPENAI_COMPAT_CONFIGS = {
	vercel: {
		providerId: "vercel",
		baseUrl: "https://ai-gateway.vercel.sh/v1",
		supportsResponses: false,
	},
} satisfies Record<string, OpenAICompatConfig>;
