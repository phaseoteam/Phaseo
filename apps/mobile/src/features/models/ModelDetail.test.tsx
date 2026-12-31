import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act } from "react";
import { createRoot } from "test-renderer";
import { getModelAvailability, getModelEffectivePricing, getModelPricingHistory, getModelSubscriptions } from "@/lib/api/models";
import { ModelDetail } from "./ModelDetail";
import { useProviderStats } from "./detail/ProviderSheet";

jest.mock("react-native", () => Object.create(jest.requireActual("react-native"), {
  View: { value: "View" }, ScrollView: { value: "ScrollView" }, Pressable: { value: "Pressable" },
}));
jest.mock("lucide-react-native", () => ({}));
jest.mock("expo-router", () => ({ useRouter: () => ({}) }));
jest.mock("expo-clipboard", () => ({}));
jest.mock("@/components/Logo", () => ({ Logo: "Logo" }));
jest.mock("@/components/Markdown", () => ({ Markdown: "Markdown" }));
jest.mock("@/components/charts", () => ({}));
jest.mock("@/components/shell/useOpenScreen", () => ({ useOpenScreen: () => null }));
jest.mock("@/components/ui", () => ({
  Screen: "Screen", ReadableWidth: "ReadableWidth", Text: "Text", Icon: "Icon", Button: "Button",
  LoadingState: "LoadingState", OptionSheet: "OptionSheet", useMenu: () => ({}), useToneColor: () => "grey",
}));
jest.mock("@/hooks/useLayout", () => ({ useLayout: () => ({ split: true }) }));
jest.mock("@/lib/catalogue", () => ({}));
jest.mock("@/lib/api/http", () => ({ request: async () => ({}) }));
jest.mock("./state", () => ({ useCatalogueIndex: () => ({ index: new Map() }) }));
jest.mock("./detail/parts", () => ({ PageSection: "PageSection", EmptyBox: "EmptyBox" }));
jest.mock("./detail/faq", () => ({ buildFaq: () => [] }));
jest.mock("./detail/AboutSection", () => ({ AboutSection: "About", SubscriptionsList: "Subscriptions" }));
jest.mock("./detail/ActivitySection", () => ({ ActivitySection: "Activity", AppsSection: "Apps" }));
jest.mock("./detail/BenchmarksSection", () => ({}));
jest.mock("./detail/FaqSection", () => ({ FaqList: "Faq", OtherModels: "Other" }));
jest.mock("./detail/PerformanceSection", () => ({ PerformanceSection: "Performance", UptimeSection: "Uptime" }));
jest.mock("./detail/ProvidersSection", () => ({ ProvidersSection: "Providers" }));
jest.mock("./detail/ProviderSheet", () => ({ useProviderStats: jest.fn(() => ({})) }));
jest.mock("@/lib/api/models", () => ({
  getModelPricing: () => new Promise((resolve) => setTimeout(() => resolve([]), 200)),
  getModelPricingHistory: jest.fn(() => new Promise((resolve) => setTimeout(() => resolve([]), 150))),
  getModelEffectivePricing: jest.fn(() => new Promise((resolve) => setTimeout(() => resolve([]), 120))),
  getModelGatewayMetadata: async () => ({ providers: [], activeProviders: [] }),
  getModelTimeline: async () => null,
  getModelBenchmarks: async () => ({ highlights: [] }),
  getModel: async () => ({ status: "Available" }),
  getModelSubscriptions: jest.fn(async () => []),
  getModelAvailability: jest.fn(async () => ({ isGatewayActive: true, activeProviderCount: 0 })),
}));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const id = "lab/model";
let client: QueryClient;
let root: ReturnType<typeof createRoot>;

beforeEach(() => {
  jest.useFakeTimers();
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  root = createRoot();
});

afterEach(async () => {
  await act(async () => root.unmount());
  client.clear();
  jest.clearAllMocks();
  jest.useRealTimers();
});

async function renderModel() {
  await act(async () => root.render(<QueryClientProvider client={client}><ModelDetail id={id} /></QueryClientProvider>));
  await advance(10);
}

async function advance(ms: number) {
  await act(async () => { await jest.advanceTimersByTimeAsync(ms); });
}

it("loads both pricing series before providers settle without starting provider stats early", async () => {
  await renderModel();
  await advance(160);
  expect(client.getQueryData(["model-page", id, "pricing-history"])).toEqual([]);
  expect(client.getQueryData(["model-page", id, "effective-pricing"])).toEqual([]);
  expect(useProviderStats).not.toHaveBeenCalled();
  await advance(50);
  expect(useProviderStats).toHaveBeenCalled();
  expect(getModelPricingHistory).toHaveBeenCalledTimes(1);
  expect(getModelEffectivePricing).toHaveBeenCalledTimes(1);
});

it("waits for unresolved access and skips both series for subscription-only models", async () => {
  jest.mocked(getModelSubscriptions).mockImplementationOnce(() => new Promise((resolve) =>
    setTimeout(() => resolve([{ name: "Plus", prices: [] }]), 100)));
  await renderModel();
  await advance(100);
  await advance(110);
  expect(getModelPricingHistory).not.toHaveBeenCalled();
  expect(getModelEffectivePricing).not.toHaveBeenCalled();
});

it("does not speculate while gateway availability is unknown", async () => {
  jest.mocked(getModelAvailability).mockImplementationOnce(() => new Promise((resolve) =>
    setTimeout(() => resolve({ isGatewayActive: false, activeProviderCount: 0 }), 100)));
  await renderModel();
  await advance(100);
  await advance(110);
  expect(getModelPricingHistory).not.toHaveBeenCalled();
  expect(getModelEffectivePricing).not.toHaveBeenCalled();
});

it("keeps a failed history query independent of effective prices across provider completion", async () => {
  jest.mocked(getModelPricingHistory).mockRejectedValueOnce(new Error("History unavailable"));
  await renderModel();
  await advance(220);
  expect(client.getQueryState(["model-page", id, "pricing-history"])?.status).toBe("error");
  expect(client.getQueryState(["model-page", id, "effective-pricing"])?.status).toBe("success");
  expect(getModelPricingHistory).toHaveBeenCalledTimes(1);
});

it("reuses fresh pricing series", async () => {
  client.setQueryData(["model-page", id, "pricing-history"], []);
  client.setQueryData(["model-page", id, "effective-pricing"], []);
  await renderModel();
  await advance(220);
  expect(getModelPricingHistory).not.toHaveBeenCalled();
  expect(getModelEffectivePricing).not.toHaveBeenCalled();
});
