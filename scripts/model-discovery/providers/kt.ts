import { defineOpenAICompatibleProvider } from "./_openai-compatible-provider";

export default defineOpenAICompatibleProvider({
    providerId: "kt",
    name: "KT Token Factory",
    apiKeyEnv: "KT_TOKEN_FACTORY_API_KEY",
    baseUrl: "https://api.tokenfactory.kt.com",
    pathPrefix: "/v1",
});
