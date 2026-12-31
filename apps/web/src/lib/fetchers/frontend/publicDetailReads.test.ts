import { beforeEach, expect, it, vi } from "vitest";
import { getCurrentRequest } from "@/lib/start/request-context";
import { fetchAdminModelSource } from "@/lib/fetchers/internal/fetchAdminModelSource";
import { fetchOptionalPublicWebApi, fetchPublicWebApi } from "@/lib/web-api/client";
import { fetchFrontendAPIProviderHeader, fetchFrontendModelPricing } from "./fetchPublicCatalog";

vi.mock("@/lib/start/request-context", () => ({ getCurrentRequest: vi.fn() }));
vi.mock("@/lib/fetchers/internal/fetchAdminModelSource", () => ({ fetchAdminModelSource: vi.fn() }));
vi.mock("@/lib/web-api/client", () => ({
	fetchOptionalPublicWebApi: vi.fn(),
	fetchPublicWebApi: vi.fn(),
}));

beforeEach(() => {
	vi.resetAllMocks();
	vi.mocked(getCurrentRequest).mockReturnValue(new Request("https://phaseo.app/"));
	vi.mocked(fetchOptionalPublicWebApi).mockResolvedValue({
		provider: { api_provider_id: "openai", api_provider_name: "OpenAI" },
	});
	vi.mocked(fetchPublicWebApi).mockResolvedValue({ providers: [{ id: "openai" }] });
});

it("shares the concurrent metadata and page header read", async () => {
	const headers = await Promise.all([fetchFrontendAPIProviderHeader("openai"), fetchFrontendAPIProviderHeader("openai")]);
	expect(headers.map(header => header?.api_provider_name)).toEqual(["OpenAI", "OpenAI"]);
	expect(fetchOptionalPublicWebApi).toHaveBeenCalledTimes(1);
});

it("shares standard pricing across metadata and the later FAQ read", async () => {
	const pricing = await fetchFrontendModelPricing("org/model");
	expect(await fetchFrontendModelPricing("org/model", undefined)).toEqual(pricing);
	expect(fetchPublicWebApi).toHaveBeenCalledTimes(1);
});

it("isolates ids, requests and reads without a server request", async () => {
	await fetchFrontendModelPricing("a");
	await fetchFrontendModelPricing("b");
	vi.mocked(getCurrentRequest).mockReturnValue(new Request("https://phaseo.app/"));
	await fetchFrontendModelPricing("a");
	vi.mocked(getCurrentRequest).mockReturnValue(undefined);
	await fetchFrontendModelPricing("a");
	await fetchFrontendModelPricing("a");
	expect(fetchPublicWebApi).toHaveBeenCalledTimes(5);
});

it("keeps external listings and cancellable visibility reads independent", async () => {
	const { signal } = new AbortController();
	await fetchFrontendModelPricing("a");
	await fetchFrontendModelPricing("a", signal);
	await fetchFrontendModelPricing("a", undefined, false, true);
	expect(fetchPublicWebApi).toHaveBeenCalledTimes(3);
	expect(fetchPublicWebApi).toHaveBeenCalledWith("/api/_web/models/a/pricing", { signal });
	expect(fetchPublicWebApi).toHaveBeenCalledWith("/api/_web/models/a/pricing?include_external=true", { signal: undefined });
});

it("never substitutes public pricing for a hidden-model read", async () => {
	vi.mocked(fetchAdminModelSource).mockRejectedValue(new Error("Authentication required"));
	await fetchFrontendModelPricing("a");
	await expect(fetchFrontendModelPricing("a", undefined, true)).rejects.toThrow("Authentication required");
	expect(fetchAdminModelSource).toHaveBeenCalledWith("a");
});

it("propagates failures and permits a later retry", async () => {
	vi.mocked(fetchOptionalPublicWebApi).mockRejectedValueOnce(new Error("offline")).mockResolvedValueOnce(null);
	await expect(fetchFrontendAPIProviderHeader("a")).rejects.toThrow("offline");
	await expect(fetchFrontendAPIProviderHeader("a")).resolves.toBeNull();
	vi.mocked(fetchPublicWebApi).mockRejectedValueOnce(new Error("timeout"));
	await expect(fetchFrontendModelPricing("a")).rejects.toThrow("timeout");
	await expect(fetchFrontendModelPricing("a")).resolves.toEqual([{ id: "openai" }]);
});
