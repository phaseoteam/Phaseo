import { defineOpenAICompatibleProvider } from "./_openai-compatible-provider";

export default defineOpenAICompatibleProvider({
    providerId: "ant-digital",
    name: "Ant Digital",
    apiKeyEnv: "ANT_DIGITAL_API_KEY",
    baseUrl: "https://maas-api.antdigital.com",
    pathPrefix: "/v1",
});
