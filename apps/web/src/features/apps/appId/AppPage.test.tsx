import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { renderToReadableStream } from "react-dom/server";
import { expect, it, vi } from "vitest";
import AppPage from "./AppPage";
import { appDetailsQuery } from "./page.queries";

vi.mock("@tanstack/react-router", () => ({ useParams: () => ({ appId: "example" }) }));
vi.mock("@/i18n/react", () => ({ useTranslations: () => (key: string) => key }));
vi.mock("@/i18n/server", () => ({}));
vi.mock("@/lib/seo", () => ({}));
vi.mock("@/lib/navigation", () => ({}));
vi.mock("@/components/link", () => ({ default: "a" }));
vi.mock("@/components/ui/button", () => ({ Button: "button" }));
vi.mock("@/components/ui/card", () => ({}));
vi.mock("@/components/ui/skeleton", () => ({ Skeleton: "div" }));
vi.mock("@/components/(data)/EntityStickyHeader", () => ({ default: () => null }));
vi.mock("@/components/(data)/model/ModelPageToc", () => ({ default: () => null }));
vi.mock("@/components/(data)/apps/AppLogo", () => ({ default: () => null }));
vi.mock("@/components/(data)/apps/AppUsageChart", () => ({
	default: ({ rows }: { rows: { model_id: string }[] }) =>
		rows.map((row) => row.model_id).join(","),
}));
vi.mock("@/components/(rankings)/ModelLeaderboard", () => ({
	ModelLeaderboard: ({ dataByRange }: { dataByRange: { month: { tokens: number }[] } }) =>
		`total=${dataByRange.month[0].tokens}`,
}));

const usage = vi.fn();
vi.mock("@/lib/fetchers/frontend/fetchPublicCatalog", () => ({
	fetchFrontendAppUsage: (...args: unknown[]) => usage(...args),
	fetchFrontendAppProviderModelMappings: async () => [
		{ provider_id: "p", api_model_id: "raw", model_id: "canonical" },
	],
	fetchFrontendModelLeaderboardMetaByIds: async () => ({ canonical: { name: "Model" } }),
}));

it("streams the public header and section anchors before four-week usage resolves", async () => {
	const client = new QueryClient();
	client.setQueryData([...appDetailsQuery("example").queryKey], {
		id: "internal",
		slug: "example",
		title: "Example",
	});
	const pending = Promise.withResolvers<unknown[]>();
	usage.mockReturnValue(pending.promise);
	const stream = await renderToReadableStream(
		<QueryClientProvider client={client}>
			<AppPage />
		</QueryClientProvider>,
	);
	const reader = stream.pipeThrough(new TextDecoderStream()).getReader();
	let shell = "";
	while (!shell.includes('id="model-leaderboard"')) {
		const chunk = await reader.read();
		if (chunk.done) break;
		shell += chunk.value;
	}
	expect(shell).toContain("Example</h1>");
	expect(shell).toContain('id="usage"');
	expect(shell).toContain('id="model-leaderboard"');
	expect(usage).toHaveBeenCalledWith("internal", "4w");

	pending.resolve([
		{ model_id: "raw", provider: "p", usage: { total_tokens: 10 } },
		{ model_id: "canonical", usage: { input_tokens: 3, output_tokens: 2 } },
		{ model_id: "raw", provider: "p", success: false, usage: { total_tokens: 50 } },
	]);
	let content = "";
	for (;;) {
		const chunk = await reader.read();
		if (chunk.done) break;
		content += chunk.value;
	}
	expect(content).toContain("canonical,canonical");
	expect(content).toContain("total=15");
});
