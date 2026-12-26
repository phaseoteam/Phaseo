import { afterEach, expect, it, vi } from "vitest";
import { resolveScenario } from "../src/index";

const argv = process.argv;
afterEach(() => {
	process.argv = argv;
	vi.unstubAllGlobals();
	vi.restoreAllMocks();
	vi.resetModules();
});

it.each([
	["--test-id=perf:frames=2;truncate=1"],
	["--test-id", "perf:frames=2;truncate=1"],
])("preserves the last scenario control in %s", async (...args) => {
	const ids = [];
	vi.stubGlobal("fetch", async (url, init) => {
		ids.push(new Request(url, init).headers.get("x-test-id"));
		return new Response("data: [DONE]\n\n", { headers: { "Content-Type": "text/event-stream" } });
	});
	vi.spyOn(console, "log").mockImplementation(() => {});
	process.argv = ["node", "benchmark.mjs", "--url", "https://perf.invalid/v1/chat/completions",
		"--key", "fixture", "--model", "synthetic", "--warmup", "1", "--requests", "2", ...args];
	await import("../scripts/benchmark.mjs");

	expect(new Set(ids.slice(1)).size).toBe(2);
	for (const id of ids) {
		const request = new Request("https://perf.invalid/v1/chat/completions", { headers: { "x-test-id": id } });
		expect(resolveScenario(request, {})).toMatchObject({ frames: 2, truncate: true });
	}
});
