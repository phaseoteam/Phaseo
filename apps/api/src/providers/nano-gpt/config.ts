import type { OpenAICompatConfig } from "../openai-compatible/types";

// BYOK only. Deliberately omit a managed key binding.
export const NANO_GPT_OPENAI_COMPAT_CONFIGS = {
	"nano-gpt": {
		providerId: "nano-gpt",
		baseUrl: "https://api.nano-gpt.com/api/v1",
		supportsResponses: false,
	},
} satisfies Record<string, OpenAICompatConfig>;
