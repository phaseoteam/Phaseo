// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createRoot, type Root } from "react-dom/client";
import { type QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createWebQueryClient } from "@/lib/query/queryClient";
import { fetchPublicWebApi } from "@/lib/web-api/client";
import { webQueryKeys } from "@/lib/query/queryKeys";
import ChatPage from "./ChatPage";

const { account, playground } = vi.hoisted(() => ({
	account: vi.fn(),
	playground: vi.fn(({ models }: { models: { modelId: string }[] }) => <div>{models.map(m => m.modelId).join(",")}</div>),
}));
vi.mock("@/i18n/react", () => ({ useTranslations: () => (key: string) => key }));
vi.mock("@/i18n/server", () => ({}));
vi.mock("@/lib/seo", () => ({}));
vi.mock("@tanstack/react-router", () => ({ useSearch: () => ({}), isRedirect: () => false, isNotFound: () => false }));
vi.mock("@/components/(chat)/ChatPlayground", () => ({ default: playground }));
vi.mock("@/components/(chat)/ChatPlaygroundShell", () => ({ default: () => <div>loading</div> }));
vi.mock("@/lib/web-api/client", () => ({ fetchPublicWebApi: vi.fn(), WebApiError: class extends Error {} }));
vi.mock("./chat.functions", () => ({
	chatPlaygroundAccountDataQuery: () => ({ queryKey: ["account"], queryFn: account }),
}));

const rules = {
	effectivePolicy: null, providerPreviews: [], internalModels: [],
	modelAccess: { restricted: true, hiddenModels: [{ id: "hidden" }], limitedModels: {} },
};
const response = { models: ["allowed", "hidden"].map(modelId => ({ modelId, providerId: "test" })) };
let client: QueryClient;
let root: Root;
let container: HTMLDivElement;
const onUncaughtError = vi.fn();

beforeEach(() => {
	vi.clearAllMocks();
	client = createWebQueryClient();
	container = document.createElement("div");
	root = createRoot(container, { onUncaughtError });
	account.mockResolvedValue(rules);
	vi.mocked(fetchPublicWebApi).mockResolvedValue(response);
});
afterEach(() => {
	root.unmount();
	client.clear();
});

function openChat() {
	root.render(<QueryClientProvider client={client}><ChatPage /></QueryClientProvider>);
}

it("loads the catalogue once while account rules are pending and never renders hidden models", async () => {
	let resolveAccount!: (value: typeof rules) => void;
	account.mockReturnValue(new Promise<typeof rules>(resolve => { resolveAccount = resolve; }));
	openChat();
	await vi.waitFor(() => {
		expect(account).toHaveBeenCalledOnce();
		expect(client.getQueryState(webQueryKeys.public.chatGatewayModels())?.status).toBe("success");
	});
	expect(container.textContent).toContain("loading");
	expect(playground).not.toHaveBeenCalled();
	resolveAccount(rules);
	await vi.waitFor(() => expect(container.textContent).toContain("allowed"));
	for (const [props] of playground.mock.calls) {
		expect(props.models.map(model => model.modelId)).toEqual(["allowed"]);
	}
	expect(fetchPublicWebApi).toHaveBeenCalledOnce();
});

it("keeps the catalogue error and explicit retry after the account resolves", async () => {
	client.setQueryDefaults(webQueryKeys.public.chatGatewayModels(), { retry: false });
	vi.mocked(fetchPublicWebApi).mockRejectedValueOnce(new Error("offline"));
	openChat();
	await vi.waitFor(() => expect(container.querySelector('[role="alert"]')).toBeTruthy());
	expect(playground).not.toHaveBeenCalled();
	expect(fetchPublicWebApi).toHaveBeenCalledOnce();
	container.querySelector("button")!.click();
	await vi.waitFor(() => expect(container.textContent).toContain("allowed"));
	expect(fetchPublicWebApi).toHaveBeenCalledTimes(2);
});

it("propagates account errors without showing the public catalogue", async () => {
	const error = new Error("account unavailable");
	client.setQueryDefaults(["account"], { retry: false });
	account.mockRejectedValue(error);
	openChat();
	await vi.waitFor(() => expect(onUncaughtError).toHaveBeenCalledWith(error, expect.anything()));
	expect(playground).not.toHaveBeenCalled();
});

it("aborts the same-origin request when leaving chat before account resolution", async () => {
	account.mockReturnValue(new Promise(() => {}));
	vi.mocked(fetchPublicWebApi).mockReturnValue(new Promise(() => {}));
	openChat();
	await vi.waitFor(() => expect(fetchPublicWebApi).toHaveBeenCalledOnce());
	const options = vi.mocked(fetchPublicWebApi).mock.calls[0][1];
	expect(options?.credentials).toBe("same-origin");
	expect(options?.signal?.aborted).toBe(false);
	root.render(null);
	await vi.waitFor(() => expect(options?.signal?.aborted).toBe(true));
});

it("reuses a fresh catalogue", async () => {
	client.setQueryData(webQueryKeys.public.chatGatewayModels(), response.models);
	openChat();
	await vi.waitFor(() => expect(container.textContent).toContain("allowed"));
	expect(fetchPublicWebApi).not.toHaveBeenCalled();
});
