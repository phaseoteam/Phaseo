import type { OpenAICompatConfig } from "../openai-compatible/types";

// Tenstorrent Cloud (console.tenstorrent.com): OpenAI-compatible chat completions, bearer sk-tt-... keys,
// base https://console.tenstorrent.com/v1. It also publishes a public model feed with prices.
export const TENSTORRENT_OPENAI_COMPAT_CONFIGS = {
	tenstorrent: {
		providerId: "tenstorrent",
		baseUrl: "https://console.tenstorrent.com",
		pathPrefix: "/v1",
		apiKeyEnv: "TENSTORRENT_API_KEY",
		supportsResponses: false,
	},
} satisfies Record<string, OpenAICompatConfig>;
