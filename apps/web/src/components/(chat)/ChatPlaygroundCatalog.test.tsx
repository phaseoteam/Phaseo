import { describe, it, expect, beforeEach, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import Catalog, { useChatPlaygroundCatalog } from "./ChatPlaygroundCatalog";
import ChatPlayground from "./ChatPlayground";
import { webQueryKeys } from "@/lib/query/queryKeys";
import type { GatewaySupportedModel } from "@/lib/fetchers/gateway/getGatewaySupportedModelIds";
import { fetchFrontendGatewayModels } from "@/lib/fetchers/frontend/fetchFrontendGatewayModels";

vi.mock("@/i18n/react", () => ({ useTranslations: () => (key: string) => key }));
vi.mock("./ChatPlayground", () => ({ default: vi.fn(() => <div>playground</div>) }));
vi.mock("./ChatPlaygroundShell", () => ({ default: () => <div>loading catalogue</div> }));
vi.mock("@/lib/fetchers/frontend/fetchFrontendGatewayModels", () => ({ fetchFrontendGatewayModels: vi.fn() }));

function ChatPlaygroundCatalog(props: Omit<Parameters<typeof Catalog>[0], "catalogue">) {
	return <Catalog {...props} catalogue={useChatPlaygroundCatalog()} />;
}

const model = (modelId: string, providerId = "public"): GatewaySupportedModel => ({
	modelId, selectorModelId: modelId, internalModelId: modelId, providerId, capabilities: ["text.generate"],
	effectiveFrom: null, effectiveTo: null, providerName: providerId, providerFamilyId: null, providerOfferLabel: null,
	providerOfferScope: null, providerPromptTrainingPolicy: null, modelName: modelId, modelStatus: "active",
	organisationId: "test", organisationName: "Test", previousModelId: null, releaseDate: null, announcementDate: null, isAvailable: true,
});

describe("browser-loaded chat catalogue", () => {
	beforeEach(() => vi.clearAllMocks());
	it("keeps the public catalogue out of the server response", () => {
		const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
		const html = renderToStaticMarkup(<QueryClientProvider client={client}><ChatPlaygroundCatalog previewModels={[]} internalModels={[]} effectivePolicy={null} /></QueryClientProvider>);
		expect(html).toContain("loading catalogue");
		expect(ChatPlayground).not.toHaveBeenCalled();
		expect(fetchFrontendGatewayModels).not.toHaveBeenCalled();
		client.clear();
	});
	it("preserves public routes, private previews, internal models, URL inputs and workspace blocks after loading", () => {
		const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
		client.setQueryData(webQueryKeys.public.chatGatewayModels(), [model("test/public")]);
		renderToStaticMarkup(<QueryClientProvider client={client}><ChatPlaygroundCatalog
			previewModels={[model("test/public", "preview"), model("test/private", "preview")]}
			internalModels={[{ ...model("test/internal", "internal"), isInternal: true }]}
			effectivePolicy={{ workspaceId: "workspace", guardrails: [], workspace: { provider: { mode: "blocklist", ids: ["public"] }, model: { mode: "none", ids: [] } } }}
			modelParam="test/private" promptParam="draft prompt"
		/></QueryClientProvider>);
		const props = vi.mocked(ChatPlayground).mock.calls[0][0];
		expect(props.models.map((entry) => entry.modelId)).toEqual(["test/public", "test/private", "test/internal"]);
		expect(props.models[0].chatBlockedReasons).toEqual([expect.objectContaining({ source: "workspace" })]);
		expect(props.models[1].chatBlockedReasons).toEqual([]);
		expect(props.models[2].isInternal).toBe(true);
		expect(props.modelParam).toBe("test/private");
		expect(props.promptParam).toBe("draft prompt");
		client.clear();
	});
	it("leaves out what the header workspace's rules hide, and keeps everything when the rules aren't known", () => {
		const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
		client.setQueryData(webQueryKeys.public.chatGatewayModels(), [model("test/allowed"), model("test/hidden"), model("test/limited", "blocked-provider"), model("test/limited", "allowed-provider")]);
		const render = (modelAccess: Parameters<typeof ChatPlaygroundCatalog>[0]["modelAccess"]) => {
			vi.mocked(ChatPlayground).mockClear();
			renderToStaticMarkup(<QueryClientProvider client={client}><ChatPlaygroundCatalog previewModels={[]} internalModels={[]} effectivePolicy={null} modelAccess={modelAccess} /></QueryClientProvider>);
			return vi.mocked(ChatPlayground).mock.calls[0][0].models.map((entry) => `${entry.modelId}@${entry.providerId}`);
		};
		expect(render({
			workspaceId: "workspace", workspaceName: "Acme", source: "chat_key", restricted: true, hiddenModelCount: 1, limitedModelCount: 1,
			hiddenModels: [{ id: "test/hidden", name: "Hidden" }], limitedModels: { "test/limited": ["allowed-provider"] },
		})).toEqual(["test/allowed@public", "test/limited@allowed-provider"]);
		expect(render(null)).toHaveLength(4);
		client.clear();
	});
});
