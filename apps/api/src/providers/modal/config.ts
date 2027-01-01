import type { OpenAICompatConfig } from "../openai-compatible/types";

// Modal Model APIs (https://modal.com/docs/guide/endpoint-integrations): OpenAI-compatible chat completions on the
// shared US West endpoint https://inference.us-west.modal.direct/v1. The key is a proxy token: the token ID and
// secret joined with a period (wk-<id>.ws-<secret>), sent as one bearer token. The token must have access to the
// Model API environment; /v1/models lists only what that token can call.
export const MODAL_OPENAI_COMPAT_CONFIGS = {
	modal: {
		providerId: "modal",
		baseUrl: "https://inference.us-west.modal.direct",
		pathPrefix: "/v1",
		apiKeyEnv: "MODAL_API_KEY",
		supportsResponses: false,
	},
} satisfies Record<string, OpenAICompatConfig>;
