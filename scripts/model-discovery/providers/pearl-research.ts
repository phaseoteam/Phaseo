import { defineOpenAICompatibleProvider } from "./_openai-compatible-provider";

export default defineOpenAICompatibleProvider({
    providerId: "pearl-research",
    name: "Pearl Research",
    apiKeyEnv: "PEARL_RESEARCH_API_KEY",
    baseUrl: "https://inference.pearlresearch.ai",
    pathPrefix: "/v1",
});
