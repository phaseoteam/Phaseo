import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { renderToReadableStream } from "react-dom/server";
import { expect, it, vi } from "vitest";
import ApiProviderPage from "./ApiProviderPage";

vi.mock("@tanstack/react-router", () => ({ useParams: () => ({ apiProvider: "example" }) }));
vi.mock("@/i18n/react", () => ({ useTranslations: () => (key: string) => key }));
vi.mock("@/i18n/server", () => ({}));
vi.mock("@/lib/auth/localized-metadata", () => ({}));
vi.mock("@/lib/fetchers/frontend/fetchPublicCatalog", () => ({}));
vi.mock("@/lib/fetchers/internal/fetchServerProviderCatalogPreviews", () => ({}));
vi.mock("@/lib/navigation", () => ({}));
vi.mock("@/lib/seo", () => ({ absoluteUrl: (path: string) => path }));
vi.mock("@/components/seo/JsonLdScript", () => ({ JsonLdScript: () => null }));
vi.mock("@/components/(data)/api-providers/APIProviderDetailShell", () => ({
	default: ({ children }: { children: React.ReactNode }) => <main>{children}</main>,
}));
vi.mock("@/components/(data)/api-providers/Gateway/PerformanceCards", () => ({ default: () => "performance cards" }));
vi.mock("@/components/(data)/api-providers/Gateway/ProviderTokenUsageChart", () => ({ default: () => "usage chart" }));
vi.mock("@/components/ui/callout", () => ({ Callout: () => "preview notice" }));
vi.mock("./models/ProviderModelsClient", () => ({ default: () => "model list" }));
vi.mock("./page.functions", () => ({
	apiProviderPageDataQuery: () => ({ queryKey: ["page"], queryFn: vi.fn() }),
	apiProviderModelsQuery: () => ({ queryKey: ["models"], queryFn: () => models.promise }),
}));

let models: ReturnType<typeof Promise.withResolvers<string[]>>;
function renderProvider(publicHeader: { api_provider_name: string } | null) {
	models = Promise.withResolvers<string[]>();
	const client = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity } } });
	client.setQueryData(["page"], { publicHeader, initialProviderPreviews: [{ provider_name: "Example" }] });
	return renderToReadableStream(<QueryClientProvider client={client}><ApiProviderPage /></QueryClientProvider>);
}

it("streams public performance before the model list resolves", async () => {
	const stream = await renderProvider({ api_provider_name: "Example" });
	const [first, full] = stream.tee();
	const reader = first.getReader();
	const shell = new TextDecoder().decode((await reader.read()).value);
	expect(shell).toContain("performance cards");
	expect(shell).toContain("loadingModels");
	models.resolve(["model"]);
	void reader.cancel();
	expect(await new Response(full).text()).toContain("model list");
});

it.each([
	{ available: [], expected: "preview notice", hidden: "performance cards" },
	{ available: ["model"], expected: "performance cards", hidden: "preview notice" },
])("shows $expected when only a preview header is available", async ({ available, expected, hidden }) => {
	const stream = renderProvider(null);
	models.resolve(available);
	const html = await new Response(await stream).text();
	expect(html).toContain(expected);
	expect(html).not.toContain(hidden);
});
