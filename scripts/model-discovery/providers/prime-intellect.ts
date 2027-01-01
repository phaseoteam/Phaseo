import { defineOpenAICompatibleProvider } from "./_openai-compatible-provider";

export default defineOpenAICompatibleProvider({
    providerId: "prime-intellect",
    name: "Prime Intellect",
    apiKeyEnv: "PRIME_INTELLECT_API_KEY",
    baseUrl: "https://api.pinference.ai",
    pathPrefix: "/api/v1",
});
