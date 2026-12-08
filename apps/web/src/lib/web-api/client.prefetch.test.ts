import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fetchPublicWebApi } from "./client";

const PATH = "/api/_web/models?limit=2000" as const;

function stubPrefetch(response: Promise<unknown>) {
	vi.stubGlobal("__phaseoPrefetch", { [PATH]: response });
}

beforeEach(() => {
	vi.stubGlobal("window", {});
});

afterEach(() => {
	vi.useRealTimers();
	vi.unstubAllGlobals();
	vi.restoreAllMocks();
});

describe("public fetches started by the page's HTML", () => {
	it("use the prefetched response instead of fetching again", async () => {
		const fetchMock = vi.spyOn(global, "fetch");
		stubPrefetch(Promise.resolve({ models: 3 }));
		await expect(fetchPublicWebApi(PATH)).resolves.toEqual({ models: 3 });
		expect(fetchMock).not.toHaveBeenCalled();
	});

	it("fetch again when the prefetched response fails", async () => {
		const fetchMock = vi.spyOn(global, "fetch").mockResolvedValue(Response.json({ models: 4 }));
		stubPrefetch(Promise.reject(new Error("Prefetch 503")));
		await expect(fetchPublicWebApi(PATH)).resolves.toEqual({ models: 4 });
		expect(fetchMock).toHaveBeenCalledTimes(1);
	});

	it("give up on a stalled prefetch after the usual deadline and fetch again", async () => {
		vi.useFakeTimers();
		const fetchMock = vi.spyOn(global, "fetch").mockResolvedValue(Response.json({ models: 5 }));
		stubPrefetch(new Promise(() => {}));
		const result = fetchPublicWebApi(PATH);
		await vi.advanceTimersByTimeAsync(15_000);
		await expect(result).resolves.toEqual({ models: 5 });
		expect(fetchMock).toHaveBeenCalledTimes(1);
	});

	it("stop waiting on a stalled prefetch when the caller aborts", async () => {
		const fetchMock = vi.spyOn(global, "fetch");
		stubPrefetch(new Promise(() => {}));
		const controller = new AbortController();
		const result = fetchPublicWebApi(PATH, { signal: controller.signal });
		controller.abort(new Error("navigated away"));
		await expect(result).rejects.toThrow("navigated away");
		expect(fetchMock).not.toHaveBeenCalled();
	});
});
