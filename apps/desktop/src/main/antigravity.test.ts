import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
import { RequestError } from "@agentclientprotocol/sdk";
import type { Account } from "../shared/workspace";
import { usageLimitError } from "../shared/usageLimitRecovery";
import { antigravityArgs, antigravityEnvironment, assertAntigravityVersion, parseAntigravityVersion, prepareAntigravityProfile } from "./antigravityLaunch";
import { antigravityFailure, goDurationMs, watchAntigravityTurn } from "./antigravityOutcome";
import { antigravityLoginResponse, antigravityLoginUrl } from "./antigravitySignIn";
import { AntigravityAdapter, antigravityRateModel, antigravitySignInRequired, antigravityUsage } from "./antigravityAdapter";

const account = (configDirectory = "/profiles/a"): Account => ({ id: "a", name: "Personal", harness: "antigravity", kind: "native", configDirectory, configured: true });
const loginUrl = "https://accounts.google.com/o/oauth2/auth?client_id=x&response_type=code&redirect_uri=https%3A%2F%2Fantigravity.google%2Foauth-callback&state=abc123&scope=openid";

describe("Antigravity launch", () => {
	it("runs agy acp in the account's own profile", () => {
		expect(antigravityArgs("/profiles/a")).toEqual(["acp", "--gemini-dir", "/profiles/a", "--app-data-dir", "antigravity-acp"]);
	});
	it("drops inherited Google credentials (any case) and pins the profile, file storage and the update switch", () => {
		const environment = antigravityEnvironment(account(), { GEMINI_API_KEY: "secret", google_api_key: "secret", GOOGLE_CLOUD_PROJECT: "p", AGY_CLI_FORCE_FILE_TOKEN_STORAGE: "0", BROWSER: "x", PATH: "/bin" });
		expect(environment).toMatchObject({ GEMINI_API_KEY: undefined, google_api_key: undefined, GOOGLE_CLOUD_PROJECT: undefined, BROWSER: undefined, GEMINI_HOME: "/profiles/a", AGY_ACP_FORCE_FILE_STORAGE: "1", AGY_CLI_FORCE_FILE_TOKEN_STORAGE: "1", AGY_CLI_DISABLE_AUTO_UPDATE: "true", SSH_CONNECTION: "127.0.0.1 0 127.0.0.1 0" });
		expect(environment).not.toHaveProperty("PATH");
		expect(Object.values(environment)).not.toContain("secret");
	});
	it("refuses accounts that aren't native Antigravity profiles", () => {
		expect(() => antigravityEnvironment({ ...account(), harness: "grok" })).toThrow("native Antigravity profile");
		expect(() => antigravityEnvironment({ ...account(), configDirectory: undefined })).toThrow("native Antigravity profile");
	});
	it("writes the sign-in method, never a credential", () => {
		const profile = mkdtempSync(path.join(tmpdir(), "agy-profile-"));
		try {
			prepareAntigravityProfile(profile);
			expect(JSON.parse(readFileSync(path.join(profile, "antigravity-acp", "settings.json"), "utf8"))).toEqual({ auth: { type: "oauth-personal" } });
		} finally { rmSync(profile, { recursive: true, force: true }); }
	});
	it("reads agy's version forms and refuses releases before 1.5.1", () => {
		expect(parseAntigravityVersion("agy_acp_server_1.5.12")).toBe("1.5.12");
		expect(parseAntigravityVersion("v1.6.0")).toBe("1.6.0");
		expect(parseAntigravityVersion("antigravity 1.5.3 (abc)")).toBe("1.5.3");
		expect(parseAntigravityVersion("nonsense")).toBeUndefined();
		expect(() => assertAntigravityVersion("1.5.0")).toThrow("too old");
		expect(() => assertAntigravityVersion("1.4.9")).toThrow("too old");
		for (const ok of ["1.5.1", "1.5.12", "2.0.0", undefined]) expect(() => assertAntigravityVersion(ok)).not.toThrow();
	});
});

describe("Antigravity sign-in", () => {
	it("accepts only Google's code-flow link for the Antigravity callback", () => {
		expect(antigravityLoginUrl(loginUrl)).toEqual({ url: loginUrl, state: "abc123" });
		expect(antigravityLoginUrl(loginUrl.replace("accounts.google.com", "accounts.google.com.evil.test"))).toBeUndefined();
		expect(antigravityLoginUrl(loginUrl.replace("antigravity.google", "evil.test"))).toBeUndefined();
		expect(antigravityLoginUrl(`${loginUrl}&state=again`)).toBeUndefined();
		expect(antigravityLoginUrl(`${loginUrl} extra`)).toBeUndefined();
	});
	it("passes on a pasted code or the callback page for this sign-in only", () => {
		const pending = antigravityLoginUrl(loginUrl)!;
		expect(antigravityLoginResponse(pending, "  4/0AbCd-ef_gh  ")).toBe("4/0AbCd-ef_gh");
		expect(antigravityLoginResponse(pending, "https://antigravity.google/oauth-callback?code=xyz&state=abc123")).toBe("https://antigravity.google/oauth-callback?code=xyz&state=abc123");
		expect(antigravityLoginResponse(pending, "https://antigravity.google/oauth-callback?code=xyz&state=other")).toBeUndefined();
		expect(antigravityLoginResponse(pending, "code\nrm -rf")).toBeUndefined();
	});
});

describe("Antigravity turn outcome", () => {
	const now = Date.parse("2026-12-02T10:00:00Z");
	it("reads Go durations", () => { expect(goDurationMs("4m42s")).toBe(282_000); expect(goDurationMs("1h0m0.5s")).toBe(3_600_500); });
	it("turns a quota refusal into a usage limit the app's recovery can time", () => {
		const failure = antigravityFailure("end_turn", "RESOURCE_EXHAUSTED (code 429): You have exhausted your capacity on this model. Resets in 4m42s.", true, now)!;
		expect(failure).toEqual({ message: "Antigravity usage limit reached. Try again in 4 minutes 42 seconds.", resetsAt: now + 282_000 });
		expect(usageLimitError(failure.message, now)).toEqual({ resetsAt: now + 282_000 });
		expect(antigravityFailure("refusal", undefined, false, now)).toEqual({ message: "Antigravity usage limit reached." });
		expect(antigravityFailure("end_turn", "Error 429, Message: quota, Status: RESOURCE_EXHAUSTED [reason:QUOTA_EXHAUSTED quotaResetTimeStamp:2026-12-02T11:00:00Z]", true, now)?.resetsAt).toBe(Date.parse("2026-12-02T11:00:00Z"));
	});
	it("keeps the reset time of a quota error sent as the HTTP JSON body", () => {
		const body = (metadata: Record<string, string>, compact: boolean) => {
			const response = { error: { code: 429, details: [{ "@type": "type.googleapis.com/google.rpc.ErrorInfo", domain: "cloudcode-pa.googleapis.com", metadata, reason: "QUOTA_EXHAUSTED" }, { "@type": "type.googleapis.com/google.rpc.RetryInfo", retryDelay: "42s" }], message: "Quota exhausted for test model.", status: "RESOURCE_EXHAUSTED" } };
			return `RESOURCE_EXHAUSTED (code 429): Quota exhausted for test model.\u001aHTTP 429 Too Many Requests\n\n${compact ? JSON.stringify(response) : JSON.stringify(response, null, 2)}\n`;
		};
		for (const compact of [false, true]) {
			expect(antigravityFailure("end_turn", body({ quotaResetDelay: "3600s", quotaResetTimeStamp: "2026-12-02T11:05:00Z" }, compact), true, now)?.resetsAt).toBe(Date.parse("2026-12-02T11:05:00Z"));
			// The quota reset delay outranks the plain retry delay.
			expect(antigravityFailure("end_turn", body({ quotaResetDelay: "3600s" }, compact), true, now)?.resetsAt).toBe(now + 3_600_000);
			expect(antigravityFailure("end_turn", body({}, compact), true, now)?.resetsAt).toBe(now + 42_000);
		}
		// A JSON quota reason alone, without a 429 status, is still a usage limit.
		expect(antigravityFailure("end_turn", `Error 400\n{"error":{"details":[{"reason":"QUOTA_EXHAUSTED","metadata":{"quotaResetDelay":"4m42s"}}]}}`, true, now)).toEqual({ message: "Antigravity usage limit reached. Try again in 4 minutes 42 seconds.", resetsAt: now + 282_000 });
	});
	it("links straight to Google account verification", () => {
		const body = JSON.stringify({ error: { code: 403, status: "PERMISSION_DENIED", details: [{ "@type": "type.googleapis.com/google.rpc.ErrorInfo", domain: "cloudcode-pa.googleapis.com", reason: "VALIDATION_REQUIRED", metadata: { validation_url: "https://accounts.google.com/signin/continue?x=1" } }] } });
		expect(antigravityFailure("end_turn", `Error 403\n${body}`, false, now)).toEqual({ message: "Verify your Google account, then retry this turn: https://accounts.google.com/signin/continue?x=1", verificationUrl: "https://accounts.google.com/signin/continue?x=1" });
		expect(antigravityFailure("end_turn", body.replace("accounts.google.com", "evil.test"), false, now)?.verificationUrl).toBeUndefined();
	});
	it("tells an unavailable model from a passing 404, and succeeds without an error step", () => {
		expect(antigravityFailure("end_turn", "Error 404, Message: model not found, Status: NOT_FOUND", false, now)?.message).toContain("Choose another model");
		expect(antigravityFailure("end_turn", "Error 404, Message: not found, Status: NOT_FOUND", true, now)?.message).toContain("Send the message again");
		expect(antigravityFailure("end_turn", undefined, true, now)).toBeUndefined();
	});
	it("reads only the steps this prompt added from the session's own log", async () => {
		const profile = mkdtempSync(path.join(tmpdir(), "agy-log-"));
		try {
			const folder = path.join(profile, "antigravity-acp", "conversations"); mkdirSync(folder, { recursive: true });
			const database = new DatabaseSync(path.join(folder, "s1.db"));
			database.exec("CREATE TABLE steps (idx INTEGER, step_type INTEGER, step_payload BLOB)");
			database.prepare("INSERT INTO steps VALUES (?, ?, ?)").run(0, 17, Buffer.from("old error"));
			const check = await watchAntigravityTurn(profile, "s1");
			expect(check()).toEqual({ reachedModel: false });
			database.prepare("INSERT INTO steps VALUES (?, ?, ?)").run(1, 15, Buffer.from("reply"));
			database.prepare("INSERT INTO steps VALUES (?, ?, ?)").run(2, 17, Buffer.from("Error 503, Message: busy, Status: UNAVAILABLE"));
			database.close();
			expect(check()).toEqual({ reachedModel: true, errorText: "Error 503, Message: busy, Status: UNAVAILABLE" });
			expect((await watchAntigravityTurn(profile, "../s1"))()).toEqual({ reachedModel: false });
		} finally { rmSync(profile, { recursive: true, force: true }); }
	});
	it.skipIf(process.platform === "win32")("ignores a session log that is a link", async () => {
		const profile = mkdtempSync(path.join(tmpdir(), "agy-link-"));
		try {
			const folder = path.join(profile, "antigravity-acp", "conversations"); mkdirSync(folder, { recursive: true });
			const other = new DatabaseSync(path.join(folder, "other.db")); other.exec("CREATE TABLE steps (idx INTEGER, step_type INTEGER, step_payload BLOB)"); other.close();
			symlinkSync(path.join(folder, "other.db"), path.join(folder, "s2.db"));
			expect((await watchAntigravityTurn(profile, "s2"))()).toEqual({ reachedModel: false });
		} finally { rmSync(profile, { recursive: true, force: true }); }
	});
});

describe("Antigravity adapter", () => {
	it("prices by the base model and counts each turn's tokens once", () => {
		expect(antigravityRateModel("gemini-4-neon-high")).toBe("gemini-4-neon");
		expect(antigravityRateModel("claude-sonnet-4-6-thinking")).toBe("claude-sonnet-4-6");
		expect(antigravityUsage({ stopReason: "end_turn", usage: { totalTokens: 180, inputTokens: 100, cachedReadTokens: 30, outputTokens: 50, thoughtTokens: 20 } }, "antigravity:s:p", "gemini-4-neon-high")).toEqual({ key: "antigravity:s:p", input: 100, cached: 30, cacheWrite: 0, output: 50, reasoning: 20, model: "gemini-4-neon" });
		expect(antigravityUsage({ stopReason: "end_turn" }, "k")).toBeUndefined();
	});
	it("reads agy's signed-out errors", () => {
		expect(antigravitySignInRequired(new RequestError(-32000, "Authentication required"))).toBe(true);
		expect(antigravitySignInRequired(new RequestError(-32603, "No browser is available here to sign in"))).toBe(true);
		expect(antigravitySignInRequired(new RequestError(-32603, "Internal error"))).toBe(false);
	});
	it("needs a signed-in Antigravity profile", async () => {
		const run = (value?: Account) => new AntigravityAdapter().run({ id: "t", title: "T", harness: "antigravity", model: "default", mode: "code", status: "idle", pinned: false, archived: false, messages: [], queue: [], createdAt: "", updatedAt: "" }, tmpdir(), "Hi", { onDelta: () => {}, onSession: () => {}, onApproval: async () => "decline" }, value);
		await expect(run()).rejects.toThrow("Add an Antigravity account");
		await expect(run({ ...account(), kind: "api" })).rejects.toThrow("native Antigravity profile");
	});
});
