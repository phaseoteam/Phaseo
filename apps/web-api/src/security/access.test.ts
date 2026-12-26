import { afterEach, describe, expect, it, vi } from "vitest";
import type { Env } from "@/env";
import type { AuthenticatedUser } from "@/auth/requireUser";
import { platformAdminAccess } from "./adminAccess";
import { SecurityAlert, queueAlert } from "./alerts";
import { githubSecurityRouter } from "./github";

function setup() {
	const objects = new Map<string, SecurityAlert>();
	const alarms = new Map<string, number>();
	const env = {
		ENV: "staging",
		SECURITY_DISCORD_WEBHOOK: "https://discord.com/api/webhooks/123/test-only",
		SECURITY_SLACK_WEBHOOK: "https://hooks.slack.com/services/test-only",
		SECURITY_ALERT_EMAIL: "owner@example.invalid",
		RESEND_API_KEY: "test-only",
		SECURITY_GITHUB_WEBHOOK_SECRET: "test-only",
		SECURITY_ALERTS: {
			idFromName: (id: string) => id,
			get(id: string) {
				if (!objects.has(id)) {
					const data = new Map();
					const storage = {
						transaction: (callback: (tx: unknown) => Promise<void>) => callback(storage),
						get: (key: string) => data.get(key),
						put: (key: string, value: unknown) => data.set(key, value),
						delete: (key: string) => data.delete(key),
						setAlarm: (time: number) => alarms.set(id, time),
					};
					objects.set(id, new SecurityAlert({ storage } as unknown as DurableObjectState, env));
				}
				return { fetch: (url: string, init: RequestInit) => objects.get(id)!.fetch(new Request(url, init)) };
			},
		},
	} as unknown as Env;
	const send = vi.fn(async (_url: URL, _options: RequestInit) => new Response(null, { status: 204 }));
	vi.stubGlobal("fetch", send);
	return { env, send, objects, alarms, deliver: () => Promise.all([...objects.values()].map(obj => obj.alarm())) };
}

const user = { id: "private-user-id", email: "private@example.invalid", factors: [], sessionId: "session-secret", assuranceLevel: "aal1" } as unknown as AuthenticatedUser;
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

describe("staff access", () => {
	it("requires both a verified factor and an elevated session when enabled", async () => {
		const { env } = setup();
		expect(await platformAdminAccess(env, user, "admin")).toBe(true);
		env.PLATFORM_ADMIN_REQUIRE_MFA = "true";
		const enrolled = { ...user, factors: [{ id: "otp", factor_type: "totp", status: "verified" }] };
		expect(await platformAdminAccess(env, enrolled, "admin")).toBe(false);
		expect(await platformAdminAccess(env, { ...user, assuranceLevel: "aal2" }, "admin")).toBe(false);
		const verified = { ...enrolled, assuranceLevel: "aal2" };
		expect(await platformAdminAccess(env, verified, "admin")).toBe(true);
		expect(await platformAdminAccess(env, verified, "member")).toBe(false);
	});

	it("deduplicates a session across layout and staff checks, without disclosing credentials", async () => {
		const { env, objects, deliver, send } = setup();
		await platformAdminAccess(env, user, "member", "layout");
		expect(objects.size).toBe(0);
		await platformAdminAccess(env, user, "admin", "layout");
		await platformAdminAccess(env, user, "admin");
		expect(objects.size).toBe(1);
		await deliver();
		expect(send.mock.calls.map(([url]) => url.hostname)).toEqual(["discord.com", "hooks.slack.com", "api.resend.com"]);
		for (const [, options] of send.mock.calls) {
			expect(options.body).toContain("without MFA");
			expect(options.body).not.toMatch(/private-user|session-secret|private@|test-only/);
			expect(options.redirect).toBe("manual");
		}
		await platformAdminAccess(env, { ...user, sessionId: "second" }, "admin");
		expect(objects.size).toBe(2);
	});

	it("cannot turn a delivery outage into an authorisation bypass", async () => {
		const { env } = setup();
		vi.spyOn(console, "error").mockImplementation(() => {});
		env.SECURITY_ALERTS = { idFromName() { throw new Error("offline"); } } as unknown as DurableObjectNamespace;
		env.PLATFORM_ADMIN_REQUIRE_MFA = "true";
		expect(await platformAdminAccess(env, user, "admin")).toBe(false);
		expect(await platformAdminAccess(env, user, "member")).toBe(false);
	});
});

describe("delivery", () => {
	it.each([["  alert-key  ", "alert-key"], [undefined, "test-only"]])("isolates the alert sender when configured (%s)", async (key, expected) => {
		const { env, send, deliver } = setup();
		env.SECURITY_RESEND_API_KEY = key;
		await queueAlert(env, "email", "test", 900);
		await deliver();
		for (const [url, options] of send.mock.calls) {
			const authorization = new Headers(options.headers).get("authorization");
			expect(authorization).toBe(url.hostname === "api.resend.com" ? "Bearer " + expected : null);
		}
		expect(send).toHaveBeenCalledTimes(3);
	});

	it("retries only a failed channel and expires the deduplication marker", async () => {
		const { env, send, deliver, alarms } = setup();
		const now = vi.spyOn(Date, "now").mockReturnValue(1000);
		const log = vi.spyOn(console, "error").mockImplementation(() => {});
		send.mockImplementationOnce(async () => { throw new Error(env.SECURITY_DISCORD_WEBHOOK); });
		await queueAlert(env, "same", "access denied", 900);
		await deliver();
		expect([...alarms.values()]).toEqual([31_000]);
		expect(JSON.stringify(log.mock.calls)).not.toContain("test-only");
		now.mockReturnValue(31_000);
		await deliver();
		expect(send).toHaveBeenCalledTimes(4);
		expect(send.mock.calls[3][0].hostname).toBe("discord.com");
		await queueAlert(env, "same", "access denied", 900);
		expect([...alarms.values()]).toEqual([901_000]);
		now.mockReturnValue(901_000);
		await deliver();
		await queueAlert(env, "same", "access denied", 900);
		await deliver();
		expect(send).toHaveBeenCalledTimes(7);
	});

	it.each([307, 429])("stops retrying HTTP %i after four attempts", async status => {
		const { env, send, deliver, alarms } = setup();
		vi.spyOn(Date, "now").mockReturnValue(1000);
		const log = vi.spyOn(console, "error").mockImplementation(() => {});
		env.SECURITY_DISCORD_WEBHOOK = env.SECURITY_ALERT_EMAIL = undefined;
		send.mockImplementation(async () => new Response(null, { status, headers: { Location: "https://example.invalid/redirect" } }));
		await queueAlert(env, "rate-limited", "test", 900);
		for (let i = 0; i < 4; i++) await deliver();
		expect(send).toHaveBeenCalledTimes(4);
		expect(log).toHaveBeenLastCalledWith("security_alert_delivery_failed", expect.objectContaining({ retry: false, failed: ["slack"] }));
		expect([...alarms.values()]).toEqual([901_000]);
	});

	it("does not fall back to other channels or send to arbitrary hosts", async () => {
		const { env, send, deliver } = setup();
		vi.spyOn(console, "error").mockImplementation(() => {});
		env.SECURITY_ALERT_EMAIL = env.SECURITY_SLACK_WEBHOOK = env.SECURITY_DISCORD_WEBHOOK = undefined;
		env.DISCORD_SIGNUP_WEBHOOK_URL = "https://discord.com/api/webhooks/123/unrelated";
		expect(await queueAlert(env, "none", "test", 900)).toBe(false);
		env.SECURITY_SLACK_WEBHOOK = "https://hooks.slack.com.example.invalid/services/test";
		await queueAlert(env, "bad", "test", 900);
		await deliver();
		expect(send).not.toHaveBeenCalled();
	});
});

describe("GitHub access webhooks", () => {
	const body = JSON.stringify({ organization: { login: "phaseoteam" }, action: "added", member: { login: "tester" }, extra: "sensitive-data" });
	async function post(env: Env, signed: string, sent = signed, event = "member") {
		const encoder = new TextEncoder();
		const key = await crypto.subtle.importKey("raw", encoder.encode("test-only"), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
		const signature = await crypto.subtle.sign("HMAC", key, encoder.encode(signed));
		return githubSecurityRouter.request("/security/github", {
			method: "POST", body: sent, headers: { "x-hub-signature-256": "sha256=" + Buffer.from(signature).toString("hex"), "x-github-event": event },
		}, env);
	}

	it("authenticates raw bytes, filters events and never forwards the payload", async () => {
		const { env, send, deliver, objects } = setup();
		expect((await post(env, body, body + " ")).status).toBe(401);
		expect((await post(env, body.replace("phaseoteam", "other"))).status).toBe(403);
		expect((await post(env, body, body, "push")).status).toBe(204);
		expect(objects.size).toBe(0);
		expect((await post(env, body)).status).toBe(202);
		expect((await post(env, body)).status).toBe(202);
		await deliver();
		expect(send).toHaveBeenCalledTimes(3);
		expect(send.mock.calls[0][1].body).toContain("Account tester");
		expect(send.mock.calls[0][1].body).not.toContain("sensitive-data");
		env.SECURITY_GITHUB_WEBHOOK_SECRET = undefined;
		expect((await post(env, body)).status).toBe(404);
	});
});
