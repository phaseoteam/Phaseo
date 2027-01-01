import type { ReactNode } from "react";
import { createWebQueryClient } from "@/lib/query/queryClient";
import { QueryClientProvider } from "@tanstack/react-query";
import { renderToReadableStream, renderToStaticMarkup } from "react-dom/server";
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
vi.mock("@/lib/flags", () => ({
	enterpriseSelfServePreviewEnabled: () => fetchEnterprise(),
}));
vi.mock("@/lib/fetchers/frontend/fetchFrontendGatewayModels", () => ({
	fetchFrontendGatewayModels: () => fetchPrices(),
}));

const fetchPrices = vi.fn();
const fetchEnterprise = vi.fn();

function home(client: ReturnType<typeof createWebQueryClient>) {
	return (
		<QueryClientProvider client={client}>
			<main>
				<HomePage />
			</main>
		</QueryClientProvider>
	);
}

async function renderHome(client: ReturnType<typeof createWebQueryClient>) {
	const stream = await renderToReadableStream(home(client), { signal: AbortSignal.timeout(5000) });
	const reader = stream.pipeThrough(new TextDecoderStream()).getReader();
	let shell = "";
	while (!shell.includes("</main>")) {
		const { value, done } = await reader.read();
		if (done) break;
		shell += value;
	}
	return { shell, reader };
}

async function readRest(reader: ReadableStreamDefaultReader<string>) {
	let rest = "";
	while (true) {
		const { value, done } = await reader.read();
		if (done) break;
		rest += value;
	}
	return rest;
}

it("streams the hero and metadata while the model price is pending", async () => {
	const client = createWebQueryClient();
	const prices = Promise.withResolvers<unknown[]>();
	fetchPrices.mockReset().mockReturnValue(prices.promise);
	fetchEnterprise.mockReset().mockResolvedValue(false);
	const { shell, reader } = await renderHome(client);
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

	const rest = await readRest(reader);
	expect(rest).toContain("12.34");
	expect(rest).toContain("56.78");
	expect(fetchPrices).toHaveBeenCalledTimes(1);
	client.clear();
});

it.each([true, false])("streams the shell before enterprise visibility resolves (%s)", async (enabled) => {
	const client = createWebQueryClient();
	const visibility = Promise.withResolvers<boolean>();
	fetchEnterprise.mockReset().mockReturnValue(visibility.promise);
	fetchPrices.mockReset().mockResolvedValue([]);

	const { shell, reader } = await renderHome(client);
	visibility.resolve(enabled);
	expect(shell).toContain("heroTitle");
	expect(shell).toContain("viewGithub");
	expect(shell).toContain("homepage-software-application-schema");
	expect(shell).toContain("homepage-website-schema");
	expect(shell).toContain("homepage-organization-schema");
	expect(shell).toContain("pricingPoints.payAsYouGo");
	expect(shell).toContain("pricingPoints.creditFee");
	expect(shell).toContain("pricingPoints.managedCredits");
	expect(shell).not.toContain("pricingPoints.selfServeEnterprise");
	const rest = await readRest(reader);
	expect(rest.includes("pricingPoints.selfServeEnterprise")).toBe(enabled);

	// Stream chunks can arrive out of order. Check card order with the warm cache.
	const html = renderToStaticMarkup(home(client));
	expect(html.match(/pricingPoints\.\w+(?=<\/h3>)/g)).toEqual([
		"pricingPoints.payAsYouGo",
		...(enabled ? ["pricingPoints.selfServeEnterprise"] : []),
		"pricingPoints.creditFee",
		"pricingPoints.managedCredits",
	]);
	expect(fetchEnterprise).toHaveBeenCalledTimes(1);
	expect(fetchPrices).toHaveBeenCalledTimes(1);
	client.clear();
});
