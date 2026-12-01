import { defineOpenAICompatibleProvider } from "./_openai-compatible-provider";

export default defineOpenAICompatibleProvider({
    providerId: "inceptron",
    name: "Inceptron",
    apiKeyEnv: "INCEPTRON_API_KEY",
    baseUrl: "https://api.inceptron.io",
    pathPrefix: "/v1",
});
