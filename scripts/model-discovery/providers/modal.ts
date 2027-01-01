import { defineOpenAICompatibleProvider } from "./_openai-compatible-provider";

export default defineOpenAICompatibleProvider({
    providerId: "modal",
    name: "Modal",
    apiKeyEnv: "MODAL_API_KEY",
    baseUrl: "https://inference.us-west.modal.direct",
    pathPrefix: "/v1",
});
