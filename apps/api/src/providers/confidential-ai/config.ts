import type { OpenAICompatConfig } from "../openai-compatible/types";

export const CONFIDENTIAL_AI_CONFIG = {
	providerId: "confidential-ai",
	baseUrl: "https://api.confidential.ai",
	pathPrefix: "/v1",
	apiKeyEnv: "CONFIDENTIAL_AI_API_KEY",
	supportsResponses: false,
} satisfies OpenAICompatConfig;
