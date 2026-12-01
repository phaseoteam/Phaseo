import { defineOpenAICompatibleProvider } from "./_openai-compatible-provider";

export default defineOpenAICompatibleProvider({
    providerId: "nearai",
    name: "NEAR AI",
    apiKeyEnv: "NEAR_AI_API_KEY",
    baseUrl: "https://cloud-api.near.ai",
    pathPrefix: "/v1",
});
