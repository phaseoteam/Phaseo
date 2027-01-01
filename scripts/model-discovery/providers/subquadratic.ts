import { defineOpenAICompatibleProvider } from "./_openai-compatible-provider";

export default defineOpenAICompatibleProvider({
    providerId: "subquadratic",
    name: "Subquadratic",
    apiKeyEnv: "SUBQ_API_KEY",
    baseUrl: "https://api.subq.ai",
    pathPrefix: "/v1",
});
