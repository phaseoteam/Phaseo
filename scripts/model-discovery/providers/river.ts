import { defineOpenAICompatibleProvider } from "./_openai-compatible-provider";

export default defineOpenAICompatibleProvider({
    providerId: "river",
    name: "River",
    apiKeyEnv: "RIVER_API_KEY",
    baseUrl: "https://api.river.ai",
    pathPrefix: "/v1",
});
