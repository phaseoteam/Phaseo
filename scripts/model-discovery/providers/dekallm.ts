import { defineOpenAICompatibleProvider } from "./_openai-compatible-provider";

export default defineOpenAICompatibleProvider({
    providerId: "dekallm",
    name: "DekaLLM",
    apiKeyEnv: "DEKALLM_API_KEY",
    baseUrl: "https://dekallm.cloudeka.ai",
    pathPrefix: "/v1",
});
