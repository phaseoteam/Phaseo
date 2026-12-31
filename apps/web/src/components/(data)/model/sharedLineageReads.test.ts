import { QueryClient } from "@tanstack/react-query";
import { expect, it, vi } from "vitest";
import { modelPageFaqRelatedModelsQuery } from "@/features/models/organisationId/modelId/page.queries";
import { modelHeaderQuery, modelTimelineQuery } from "./modelData.queries";

const { timeline, header, hidden } = vi.hoisted(() => ({
	timeline: vi.fn(), header: vi.fn(), hidden: vi.fn(),
}));
vi.mock("@/lib/fetchers/frontend/fetchPublicCatalog", () => ({
	fetchFrontendModelTimeline: timeline,
	fetchFrontendModelHeader: header,
}));
vi.mock("./modelData.functions", () => ({ getHiddenModelHeader: hidden }));
vi.mock("@/features/models/organisationId/modelId/page.functions", () => ({}));

it("shares concurrent public reads while keeping hidden headers separate", async () => {
	const client = new QueryClient();
	const pending = Promise.withResolvers<{ name: string }>();
	timeline.mockResolvedValue({ events: [] });
	header.mockReturnValue(pending.promise);
	hidden.mockResolvedValue({ name: "Hidden" });
	const faq = client.fetchQuery(modelPageFaqRelatedModelsQuery("current", "past"));
	const previous = client.fetchQuery(modelHeaderQuery("past"));
	await client.fetchQuery(modelTimelineQuery("current"));
	expect((await client.fetchQuery(modelHeaderQuery("past", true)))?.name).toBe("Hidden");
	pending.resolve({ name: "Past" });
	expect((await faq).previous?.modelName).toBe("Past");
	expect((await previous)?.name).toBe("Past");
	expect(timeline).toHaveBeenCalledTimes(1);
	expect(header).toHaveBeenCalledTimes(1);
});

it("isolates clients and releases failed and successful attempts", async () => {
	const client = new QueryClient();
	const query = modelTimelineQuery("current");
	timeline.mockReset().mockResolvedValue({ events: [] }).mockRejectedValueOnce(new Error("offline"));
	const faq = client.fetchQuery(modelPageFaqRelatedModelsQuery("current", null));
	await Promise.all([
		expect(client.fetchQuery(query)).rejects.toThrow("offline"),
		expect(new QueryClient().fetchQuery(query)).resolves.toEqual({ events: [] }),
	]);
	expect((await faq).next).toBeNull();
	expect(timeline).toHaveBeenCalledTimes(2);
	await client.fetchQuery(query);
	await client.fetchQuery(query);
	expect(timeline).toHaveBeenCalledTimes(4);
});
