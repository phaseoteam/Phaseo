import type { ReactNode } from "react";
import { createWebQueryClient } from "@/lib/query/queryClient";
import { QueryClientProvider } from "@tanstack/react-query";
import { renderToReadableStream } from "react-dom/server";
import { expect, it, vi } from "vitest";
import { HomePage } from "./HomePage";
import { BETA_OPEN_MODEL_INTEL } from "@/components/landingPage/Home/homeModelIntel";

vi.mock("@/i18n/react", () => ({
	useLocale: () => "en",
	useTranslations: () => Object.assign((key: string) => key, {
		raw: () => new Proxy({}, { get: () => ({}) }),
	}),
}));
vi.mock("@/i18n/server", () => ({}));
vi.mock("@/lib/auth/localized-metadata", () => ({}));
vi.mock("@/lib/seo", () => ({ absoluteUrl: String, SITE_NAME: "Phaseo", PREFERRED_SITE_NAME: "Phaseo", SITE_ALTERNATE_NAME: "Phaseo" }));
vi.mock("@/components/navigation/IntentLink", () => ({ IntentLink: "a" }));
vi.mock("@/components/ui/button", () => ({ Button: ({ children }: { children: ReactNode }) => children }));
vi.mock("@/components/Logo", () => ({ Logo: () => null }));
vi.mock("@/components/script", () => ({ default: "script" }));
vi.mock("@/components/agents/HomepageModelContext", () => ({ HomepageModelContext: () => null }));
vi.mock("@/components/providers/DisplayPreferencesProvider", () => ({
	useDisplayPreferences: () => ({ preferences: {} }),
	useDisplayFormatters: () => ({ number: String }),
}));
vi.mock("@/components/landingPage/DatabaseStatistics", () => ({ default: () => null }));
vi.mock("@/components/landingPage/PartnerLogos/PartnerLogos", () => ({ default: () => null }));
vi.mock("@/components/landingPage/Home/HomeAnnouncementsSection", () => ({ default: () => null, HomeAnnouncementsSectionFallback: () => null }));
vi.mock("@/components/landingPage/Home/HomeModelUpdatesSection", () => ({ default: () => null, HomeModelUpdatesSectionFallback: () => null }));
vi.mock("@/components/landingPage/Home/HomeReliabilitySection", () => ({ default: () => null }));
vi.mock("@/components/landingPage/Home/HomeOpenSourceSection", () => ({ default: () => null }));
vi.mock("@/components/landingPage/Home/ExploreModelsProviderTicker", () => ({ default: () => null }));
vi.mock("./page.functions", () => ({
	homePageFlagsQuery: () => ({ queryKey: ["flags"], queryFn: async () => ({ heroVariant: "experimental" }) }),
}));
vi.mock("@/lib/fetchers/frontend/fetchFrontendGatewayModels", () => ({
	fetchFrontendGatewayModels: () => fetchPrices(),
}));

const fetchPrices = vi.fn();

it("streams the hero and metadata while the model price is pending", async () => {
	const client = createWebQueryClient();
	const prices = Promise.withResolvers<unknown[]>();
	fetchPrices.mockReturnValue(prices.promise);

	const stream = await renderToReadableStream(
		<QueryClientProvider client={client}>
			<main>
				<HomePage />
			</main>
		</QueryClientProvider>,
		{ signal: AbortSignal.timeout(5000) },
	);
	const reader = stream.pipeThrough(new TextDecoderStream()).getReader();
	let shell = "";
	while (!shell.includes("</main>")) {
		const { value, done } = await reader.read();
		if (done) break;
		shell += value;
	}
	prices.resolve([{
		modelId: BETA_OPEN_MODEL_INTEL[0].model,
		isAvailable: true,
		inputPricePerMillion: 12.34,
		outputPricePerMillion: 56.78,
	}]);
	expect(shell).toContain("heroTitle");
	expect(shell).toContain("homepage-website-schema");
	expect(shell).toContain("pricingPerMillionTokens");
	expect(shell).not.toContain("12.34");

	let rest = "";
	while (true) {
		const { value, done } = await reader.read();
		if (done) break;
		rest += value;
	}
	expect(rest).toContain("12.34");
	expect(rest).toContain("56.78");
	expect(fetchPrices).toHaveBeenCalledTimes(1);
});
