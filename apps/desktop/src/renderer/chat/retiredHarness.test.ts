import { describe, expect, it } from "vitest";
import { harnesses, retiredHarnesses, runnableHarnesses, validateCommand, type Account } from "../../shared/workspace";
import { harnessNames } from "../../shared/harnessNames";
import { connectedHarnesses, isModelSelection } from "../../shared/rememberedModels";
import { grokBuildAccountId, grokBuildContinuation, isRetiredChat } from "./retiredHarness";

const account = (id: string, harness: Account["harness"], extra: Partial<Account> = {}): Account => ({ id, name: id, harness, kind: "api", configured: true, ...extra });

describe("Grok CLI retirement", () => {
	it("keeps the grok id for old chats but offers it nowhere new", () => {
		expect(harnesses).toContain("grok");
		expect(retiredHarnesses).toEqual(["grok"]);
		expect(runnableHarnesses).not.toContain("grok");
		expect(runnableHarnesses).toContain("cursor");
		expect(isModelSelection({ harness: "grok", model: "grok-5-code" })).toBe(false);
		expect(isModelSelection({ harness: "cursor", model: "grok-5" })).toBe(true);
		expect(() => validateCommand({ type: "add-account", name: "Grok", harness: "grok", kind: "native" })).toThrow("Grok CLI is no longer supported");
	});
	it("names the cursor harness Grok Build and the old one Grok CLI", () => {
		expect(harnessNames.cursor).toBe("Grok Build");
		expect(harnessNames.grok).toBe("Grok CLI");
	});
	it("marks only Grok CLI chats as retired", () => {
		expect(isRetiredChat({ harness: "grok" })).toBe(true);
		expect(isRetiredChat({ harness: "cursor" })).toBe(false);
		expect(isRetiredChat({ harness: "codex" })).toBe(false);
	});
	it("offers to continue on the first usable Grok Build account", () => {
		const now = Date.parse("2026-12-07T12:00:00Z");
		expect(grokBuildContinuation([account("grok-profile", "grok", { kind: "native" }), account("phaseo", "phaseo")], now)).toBeUndefined();
		expect(grokBuildContinuation([account("off", "cursor", { configured: false }), account("old", "cursor", { archived: true }), account("expired", "cursor", { oauthExpiresAt: "2026-12-01T00:00:00Z" }), account("work", "cursor")], now))
			.toEqual({ harness: "cursor", accountId: "work", model: "default" });
		// A project that turns Grok Build off is not offered it.
		expect(grokBuildContinuation([account("work", "cursor")], now, ["cursor"])).toBeUndefined();
	});
	it("lists Grok Build models on the chosen account, else the first usable one", () => {
		const now = Date.parse("2026-12-07T12:00:00Z");
		const accounts = [account("old", "cursor", { archived: true }), account("work", "cursor"), account("personal", "cursor")];
		expect(grokBuildAccountId(accounts, "personal", now)).toBe("personal");
		expect(grokBuildAccountId(accounts, "old", now)).toBe("work");
		expect(grokBuildAccountId(accounts, undefined, now)).toBe("work");
		expect(grokBuildAccountId([account("p", "phaseo")], undefined, now)).toBeUndefined();
	});
	it("never counts a Grok CLI login or account as connected, while Grok Build counts", () => {
		const connected = connectedHarnesses(["grok", "codex"], { accounts: [account("grok-profile", "grok", { kind: "native" }), account("work", "cursor")], agents: [] });
		expect([...connected].toSorted()).toEqual(["codex", "cursor"]);
	});
});
