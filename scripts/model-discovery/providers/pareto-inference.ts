import { defineOpenAICompatibleProvider } from "./_openai-compatible-provider";

export default defineOpenAICompatibleProvider({
    providerId: "pareto-inference",
    name: "Pareto Inference",
    apiKeyEnv: "PARETO_INFERENCE_API_KEY",
    baseUrl: "https://api.paretoinference.com",
    pathPrefix: "/v1",
});
