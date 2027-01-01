import type { OpenAICompatConfig } from "../openai-compatible/types";

// DigitalOcean serverless inference (https://docs.digitalocean.com/products/gradient-ai-platform/how-to/use-serverless-inference/):
// OpenAI-compatible chat completions at https://inference.do-ai.run/v1, bearer model access key.
export const DIGITALOCEAN_OPENAI_COMPAT_CONFIGS = {
	digitalocean: {
		providerId: "digitalocean",
		baseUrl: "https://inference.do-ai.run",
		pathPrefix: "/v1",
		apiKeyEnv: "DIGITALOCEAN_INFERENCE_API_KEY",
		supportsResponses: false,
	},
} satisfies Record<string, OpenAICompatConfig>;
