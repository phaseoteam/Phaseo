import type { OpenAICompatConfig } from "./types";

// These external chat endpoints accept workspace keys only. No managed key bindings.
export const EXTERNAL_BYOK_CHAT_CONFIGS = {
	"decart": {
		providerId: "decart",
		baseUrl: "https://api.cogito.decart.ai/v1",
		supportsResponses: false,
	},
	"confidential-ai": {
		providerId: "confidential-ai",
		baseUrl: "https://api.confidential.ai/v1",
		supportsResponses: false,
	},
	"openinference": {
		providerId: "openinference",
		baseUrl: "https://api.openinference.ai/v1",
		supportsResponses: false,
	},
	"nextbit": {
		providerId: "nextbit",
		baseUrl: "https://api.nextbit256.com/v1",
		supportsResponses: false,
	},
	"celeris": {
		providerId: "celeris",
		baseUrl: "https://inference.celeris.ai/celeris-1/v1",
		supportsResponses: false,
	},
	"modelrun": {
		providerId: "modelrun",
		baseUrl: "https://api.modular.com/v1",
		supportsResponses: false,
	},
	"perceptron": {
		providerId: "perceptron",
		baseUrl: "https://api.perceptron.inc/v1",
		supportsResponses: false,
	},
	"nscale": {
		providerId: "nscale",
		baseUrl: "https://inference.api.nscale.com/v1",
		supportsResponses: false,
	},
	"requesty": {
		providerId: "requesty",
		baseUrl: "https://router.requesty.ai/v1",
		supportsResponses: false,
	},
	"nano-gpt": {
		providerId: "nano-gpt",
		baseUrl: "https://api.nano-gpt.com/api/v1",
		supportsResponses: false,
	},
	"fastrouter": {
		providerId: "fastrouter",
		baseUrl: "https://api.fastrouter.ai/api/v1",
		supportsResponses: false,
	},
	"kilo": {
		providerId: "kilo",
		baseUrl: "https://ai-gateway.kilo.ai/api/v1",
		supportsResponses: false,
	},
	"vercel": {
		providerId: "vercel",
		baseUrl: "https://ai-gateway.vercel.sh/v1",
		supportsResponses: false,
	},
} satisfies Record<string, OpenAICompatConfig>;
