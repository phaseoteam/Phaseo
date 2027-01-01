import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/fetchers/frontend/fetchPublicCatalog", () => ({
	fetchFrontendAPIProviders: vi.fn(async () => []),
	fetchFrontendBenchmarkDirectory: vi.fn(async () => []),
	fetchFrontendBenchmarks: vi.fn(async () => []),
	fetchFrontendCountrySummaries: vi.fn(async () => []),
	fetchFrontendMarketplacePresets: vi.fn(async () => []),
	fetchFrontendModels: vi.fn(async () => []),
	fetchFrontendOrganisations: vi.fn(async () => []),
	fetchFrontendSubscriptionPlans: vi.fn(async () => []),
}));
vi.mock("@/lib/content/helpCenter", () => ({
	getHelpArticleParams: vi.fn(async () => []),
	getHelpCategoryParams: vi.fn(async () => []),
}));
vi.mock("@/lib/content/announcements", () => ({ getAnnouncementPosts: vi.fn(async () => []) }));
vi.mock("@/lib/content/migrations", () => ({ getMigrationPosts: vi.fn(() => []) }));

import { SITE_URL } from "@/lib/seo";
import { buildSitemap } from "./sitemap";

describe("buildSitemap static routes", () => {
	it("lists the canonical speech room instead of the legacy audio redirect", async () => {
		const { entries } = await buildSitemap();
		const urls = entries.map((entry) => entry.url);
		expect(urls).toContain(`${SITE_URL}/chat/speech`);
		expect(urls).not.toContain(`${SITE_URL}/chat/audio`);
	});
});
