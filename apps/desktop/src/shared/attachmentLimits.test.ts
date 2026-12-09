import { describe, expect, it } from "vitest";
import { attachmentLimitBytes, fileMentionLabel, oversizedFile, readsLocalFiles, sortDroppedFiles } from "./attachmentLimits";

describe("files over the attachment limit", () => {
	const big = { name: "dump.sql", size: attachmentLimitBytes + 1 };
	it("goes in as its path where the agent can read files from disk", () => {
		expect(readsLocalFiles({ mode: "code" })).toBe(true);
		expect(readsLocalFiles({ mode: "plan" })).toBe(true);
		expect(readsLocalFiles({ mode: "chat" })).toBe(false);
		expect(oversizedFile({ ...big, path: "C:\\data\\dump.sql" }, true)).toEqual({ path: "C:\\data\\dump.sql" });
	});
	it("says what to do where a path can't help", () => {
		expect(oversizedFile({ ...big, path: "/data/dump.sql" }, false)).toEqual({ error: "dump.sql is larger than 10 MB. Attach a smaller file, or use a Code chat, where the agent can read it from disk." });
		// Pasted bytes have no file on disk to point at.
		expect(oversizedFile(big, true)).toEqual({ error: "dump.sql is larger than 10 MB. Save it as a file and drop it in, or mention it with @, and the agent reads it from disk." });
		expect(oversizedFile({ name: "", size: big.size }, false).error).toMatch(/^This file is larger than 10 MB\./);
	});
	it("keeps dropped files that fit, and turns the rest into paths or errors", () => {
		const small = { name: "a.png", size: 10 }, large = { name: "b.mov", size: attachmentLimitBytes + 5 }, pasted = { name: "c.png", size: attachmentLimitBytes + 5 };
		const where = new Map([[large, "/clips/b.mov"]]);
		expect(sortDroppedFiles([small, large, pasted], true, file => where.get(file) ?? "")).toEqual({ files: [small], paths: ["/clips/b.mov"], errors: [oversizedFile(pasted, true).error] });
		expect(sortDroppedFiles([small, large], false, file => where.get(file) ?? "")).toEqual({ files: [small], paths: [], errors: [oversizedFile(large, false).error] });
	});
	it("labels a path chip with the file name on any platform", () => {
		expect(fileMentionLabel("C:\\clips\\b.mov")).toBe("b.mov");
		expect(fileMentionLabel("/clips/b.mov")).toBe("b.mov");
	});
});
