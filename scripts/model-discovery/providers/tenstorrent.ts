import { defineOpenAICompatibleProvider } from "./_openai-compatible-provider";

export default defineOpenAICompatibleProvider({
    providerId: "tenstorrent",
    name: "Tenstorrent",
    apiKeyEnv: "TENSTORRENT_API_KEY",
    baseUrl: "https://console.tenstorrent.com",
    pathPrefix: "/v1",
});
