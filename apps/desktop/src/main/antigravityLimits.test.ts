import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import type { Account } from "../shared/workspace";
import { parseAntigravityLimits, readAntigravityLimits } from "./antigravityLimits";
import { prepareAntigravityProfile, resolveAntigravityCommand } from "./antigravityLaunch";

// The quota caller's own lookup is replaced, so the test never searches this machine's PATH for agy.
vi.mock("./antigravityLaunch", async importOriginal => ({ ...await importOriginal<Record<string, unknown>>(), resolveAntigravityCommand: vi.fn() }));

const reset = "2027-01-08T00:00:00Z";
const envelope = (groups: unknown[]) => ({ status: "SUCCESS", command: { name: "usage", data: { groups } } });
const groups = [
	{ name: "Gemini Models", buckets: [
		{ id: "gemini-weekly", window: "weekly", remaining_fraction: 0.75, reset_time: reset },
		{ id: "gemini-5h", window: "5h", remaining_fraction: 0, reset_time: reset },
	] },
	{ name: "Claude and GPT models", buckets: [
		{ id: "3p-weekly", window: "weekly", remaining_fraction: 1, reset_time: "invalid" },
		{ id: "3p-5h", window: "5h", remaining_fraction: 1, disabled: true },
		{ id: "bad-fraction", window: "weekly", remaining_fraction: -1 },
	] },
];

describe("Antigravity quotas", () => {
	it("reads enabled windows by group, with used percentages and reset seconds", () => {
		expect(parseAntigravityLimits(`CLI started\n${JSON.stringify(envelope(groups))}\n`)).toEqual([
			{ id: "gemini-5h", name: "Gemini Models", primary: { usedPercent: 100, windowDurationMins: 300, resetsAt: Date.parse(reset) / 1000 }, secondary: { usedPercent: 25, windowDurationMins: 10080, resetsAt: Date.parse(reset) / 1000 }, spendControlReached: null },
			{ id: "3p-weekly", name: "Claude and GPT models", primary: { usedPercent: 0, windowDurationMins: 10080, resetsAt: null }, secondary: null, spendControlReached: null },
		]);
	});

	it("names a window of unknown length after its group and its own name, without a separator dot", () => {
		const quotas = parseAntigravityLimits(JSON.stringify(envelope([{ name: "Gemini Models", buckets: [{ id: "gemini-daily", window: "daily", name: "Daily requests", remaining_fraction: 0.5 }] }])));
		expect(quotas.map(quota => quota.name)).toEqual(["Gemini Models (Daily requests)"]);
	});

	it("ignores failed, unrelated and malformed output", () => {
		for (const output of ["{}", "invalid", JSON.stringify({ ...envelope(groups), status: "ERROR" }), JSON.stringify({ ...envelope(groups), command: { name: "models", data: { groups } } })]) {
			expect(parseAntigravityLimits(output)).toEqual([]);
		}
	});

	it("reports an expired quota deadline separately from a cancelled account check", async () => {
		const account: Account = { id: "agy", name: "Antigravity", kind: "native", harness: "antigravity", configured: true };
		const expired = AbortSignal.abort(new DOMException("Deadline expired", "TimeoutError"));
		await expect(readAntigravityLimits(account, "1.5.22", new AbortController().signal, expired)).resolves.toEqual({ usageError: "Timed out reading Antigravity limits." });
		await expect(readAntigravityLimits(account, "1.5.22", AbortSignal.abort(), expired)).rejects.toThrow("Account status check cancelled.");
	});

	it("runs the quota command against the selected profile only and cleans up its temporary home", async () => {
		const directory = mkdtempSync(path.join(tmpdir(), "phaseo agy profiles "));
		const script = path.join(directory, "agy fixture.cjs"), homes = path.join(directory, "homes.txt");
		const profile = (id: string): Account => ({ id, name: id, kind: "native", harness: "antigravity", configured: true, configDirectory: path.join(directory, id) });
		const first = profile("first"), second = profile("second");
		const fractionName = "fixture-fraction.txt";
		try {
			for (const [account, fraction] of [[first, "0.25"], [second, "0.75"]] as const) {
				prepareAntigravityProfile(account.configDirectory!);
				writeFileSync(path.join(account.configDirectory!, "antigravity-acp", fractionName), fraction);
			}
			writeFileSync(script, `
				const { appendFileSync, readFileSync } = require("node:fs");
				const assert = require("node:assert/strict");
				const path = require("node:path");
				assert.deepEqual(process.argv.slice(2), ["usage", "--json"]);
				assert.equal(process.env.AGY_CLI_FORCE_FILE_TOKEN_STORAGE, "1");
				assert.equal(process.env.AGY_CLI_DISABLE_AUTO_UPDATE, "true");
				assert.equal(process.env.GOOGLE_API_KEY, undefined);
				assert.equal(process.env.USERPROFILE, process.env.HOME);
				const file = path.join(process.env.HOME, ".gemini", "antigravity-cli", ${JSON.stringify(fractionName)});
				const fraction = Number(readFileSync(file, "utf8"));
				appendFileSync(${JSON.stringify(homes)}, process.env.HOME + "\\n");
				console.log(JSON.stringify({ status: "SUCCESS", command: { name: "usage", data: { groups: [{ name: "Gemini Models", buckets: [{ id: "gemini-weekly", window: "weekly", remaining_fraction: fraction }] }] } } }));
			`);
			vi.mocked(resolveAntigravityCommand).mockResolvedValue({ executable: process.execPath, prefix: [script] });
			const [a, b] = await Promise.all([first, second].map(account => readAntigravityLimits(account, "1.5.22", AbortSignal.timeout(5000))));
			expect(a.usage?.[0].primary?.usedPercent).toBe(75);
			expect(b.usage?.[0].primary?.usedPercent).toBe(25);
			const temporaryHomes = readFileSync(homes, "utf8").trim().split("\n");
			expect(temporaryHomes).toHaveLength(2);
			expect(temporaryHomes.every(home => !existsSync(home))).toBe(true);
			for (const account of [first, second]) expect(existsSync(path.join(account.configDirectory!, "antigravity-acp", fractionName))).toBe(true);
			// A supported ACP login on an older CLI receives an update message without running the quota command.
			expect(await readAntigravityLimits(first, "1.5.21", new AbortController().signal)).toEqual({ usageError: "Update agy to 1.5.22 or later to see Antigravity limits." });
			expect(readFileSync(homes, "utf8").trim().split("\n")).toHaveLength(2);
		} finally { rmSync(directory, { recursive: true, force: true }); }
	});
});
