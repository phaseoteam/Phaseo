import { PassThrough } from "node:stream";
import type * as fs from "node:fs";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, expect, it, vi } from "vitest";

// A compressed transcript whose bytes never arrive: the read stays pending until something stops it.
const pending = vi.hoisted(() => ({ streams: [] as PassThrough[] }));
vi.mock("node:fs", async importOriginal => {
	const actual = await importOriginal<typeof fs>();
	return { ...actual, createReadStream: (file: string, options?: Parameters<typeof actual.createReadStream>[1]) => {
		if (!String(file).endsWith("pending.jsonl.zst")) return actual.createReadStream(file, options);
		const stream = new PassThrough(); pending.streams.push(stream); return stream;
	} };
});
const { readTranscript } = await import("./usageTranscripts");
const { usageAccessRevoked } = await import("./usageAccess");

afterEach(() => { pending.streams.length = 0; });

it("turning access off rejects a compressed read still waiting for data, and closes the file", async () => {
	const controller = new AbortController(), onUsage = vi.fn();
	const read = readTranscript(path.join(tmpdir(), "pending.jsonl.zst"), "codex", undefined, 10, 0, onUsage, undefined, undefined, controller.signal);
	await new Promise(resolve => setImmediate(resolve));
	expect(pending.streams).toHaveLength(1);
	controller.abort(new Error(usageAccessRevoked));
	await expect(read).rejects.toThrow(usageAccessRevoked);
	expect(pending.streams[0]!.destroyed).toBe(true);
	expect(onUsage).not.toHaveBeenCalled();
});

it("a compressed transcript that disappeared before it was opened rejects cleanly", async () => {
	const directory = mkdtempSync(path.join(tmpdir(), "phaseo-transcripts-"));
	try {
		const controller = new AbortController();
		await expect(readTranscript(path.join(directory, "gone.jsonl.zst"), "codex", undefined, 10, 0, () => {}, undefined, undefined, controller.signal)).rejects.toMatchObject({ code: "ENOENT" });
		await expect(readTranscript(path.join(directory, "gone.jsonl.zst"), "codex", undefined, 10, 0, () => {})).rejects.toMatchObject({ code: "ENOENT" });
	} finally { rmSync(directory, { recursive: true, force: true }); }
});
