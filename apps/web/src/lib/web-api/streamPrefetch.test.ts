import { afterEach, describe, expect, it, vi } from "vitest";
import { prefetchFromStream, takeStreamPrefetch } from "./streamPrefetch";

const PATH = "/api/_web/models?limit=2000&offset=0" as const;

function routerCollecting(sources: string[]) {
	return { serverSsr: { hydrationScripts: { pushSource: (source: string) => (sources.push(source), true) } } };
}

afterEach(() => {
	vi.unstubAllGlobals();
});

describe("stream prefetch", () => {
	it("adds one script per path to a server render's stream", () => {
		const sources: string[] = [];
		const router = routerCollecting(sources);
		prefetchFromStream(router, PATH);
		prefetchFromStream(router, PATH);
		expect(sources).toHaveLength(1);
		expect(sources[0]).not.toContain("</");
		expect(sources[0]).not.toContain("<!--");
		expect(sources[0]).not.toContain("&");
		expect(() => new Function(sources[0])).not.toThrow();
		prefetchFromStream(undefined, PATH);
	});

	it("hands the browser's first fetch of the path the stream's response, once", async () => {
		const sources: string[] = [];
		prefetchFromStream(routerCollecting(sources), PATH);
		const requests: Array<{ url: string; init: RequestInit }> = [];
		const scope: Record<string, unknown> = {};
		scope.self = scope;
		const fakeFetch = async (url: string, init: RequestInit) => {
			requests.push({ url, init });
			return { ok: true, json: async () => ({ models: 3 }) };
		};
		new Function("self", "fetch", sources[0])(scope, fakeFetch);
		expect(requests).toEqual([{ url: PATH, init: { credentials: "omit", headers: { Accept: "application/json" } } }]);

		vi.stubGlobal("window", {});
		vi.stubGlobal("__phaseoPrefetch", scope.__phaseoPrefetch);
		await expect(takeStreamPrefetch(PATH)).resolves.toEqual({ models: 3 });
		expect(takeStreamPrefetch(PATH)).toBeUndefined();
		expect(takeStreamPrefetch("/api/_web/other")).toBeUndefined();
	});
});
