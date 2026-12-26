import { afterEach, expect, it, vi } from "vitest";

const argv = process.argv;
const exitCode = process.exitCode;
afterEach(() => {
	process.argv = argv;
	process.exitCode = exitCode;
	vi.unstubAllGlobals();
	vi.restoreAllMocks();
	vi.resetModules();
});

const chunk = 'data: {"choices":[{"delta":{"content":"hello"}}]}\n\n';
const done = "data: [DONE]\n\n";

it.each([
	["truncated", [chunk], 200, false],
	["empty", [], 200, false],
	["unterminated marker", [chunk, "data: [DONE]"], 200, false],
	["error before completion", ['data: {"error":{"message":"failed"}}\n\n', done], 200, false],
	["HTTP failure", [done], 503, false],
	["non-SSE response", [done], 200, false, "text/plain"],
	["disconnected", null, 200, false],
	["invalid JSON", ["data: {\n\n", done], 200, false],
	["split CRLF completion", [chunk, "data: [DO", "NE]\r\n\r", "\n"], 200, true],
])("reports %s streams separately from HTTP status", async (_, parts, status, success, type = "text/event-stream; charset=utf-8") => {
	const log = vi.spyOn(console, "log").mockImplementation(() => {});
	vi.stubGlobal("fetch", async () => new Response(new ReadableStream({
		start(controller) {
			if (!parts) return controller.error(new Error("disconnected"));
			for (const part of parts) controller.enqueue(new TextEncoder().encode(part));
			controller.close();
		},
	}), { status, headers: { "Content-Type": type } }));
	process.argv = ["node", "benchmark.mjs", "--url", "https://perf.invalid/v1/chat/completions",
		"--key", "fixture", "--model", "synthetic", "--warmup", "1", "--requests", "1"];
	await import("../scripts/benchmark.mjs");

	const report = JSON.parse(log.mock.calls[0][0]);
	expect(report.statuses).toEqual({ [status]: 1 });
	expect(report.successes).toBe(success ? 1 : 0);
	expect(report.failures).toBe(success ? 0 : 1);
	expect(report.clientMs.streamComplete).toEqual(success ? expect.any(Object) : null);
	expect(process.exitCode).toBe(success ? exitCode : 1);
});
