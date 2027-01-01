import { requestRoute } from "@/requestRoute";
import { sign } from "hono/jwt";
import { infrastructureRouter } from "./infrastructure";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Env } from "@/env";
import type { AuthenticatedUser } from "@/auth/requireUser";
import { getDataClient } from "@/data/supabase";
import { monitorAdmins } from "./roster";
import { recordSignInSignal } from "./signIn";
import { platformAdminAccess } from "./adminAccess";
import { SecurityAlert, fingerprint, queueAlert } from "./alerts";
import { githubSecurityRouter } from "./github";

vi.mock("@/data/supabase", () => ({ getDataClient: vi.fn() }));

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
						list: ({ prefix, limit }: { prefix: string; limit: number }) =>
							new Map([...data].filter(([key]) => key.startsWith(prefix)).slice(0, limit)),
						put: (key: string, value: unknown) => data.set(key, value),
						delete: (key: string) => data.delete(key),
						setAlarm: (time: number) => alarms.set(id, time),
					};
					objects.set(id, new SecurityAlert({ storage, blockConcurrencyWhile: (fn: () => Promise<void>) => fn() } as unknown as DurableObjectState, env));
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

	it("identifies the denied endpoint without including request values or changing the denial window", async () => {
		const { env, send, deliver } = setup();
		for (const route of ["GET /api/account/models/:modelId", "GET /api/account/models/hidden"]) {
			expect(await requestRoute.run(route, () => platformAdminAccess(env, user, "user"))).toBe(false);
		}
		await deliver();
		expect(send).toHaveBeenCalledTimes(3);
		expect(send.mock.calls[0][1].body).toContain("Endpoint GET /api/account/models/:modelId.");
		await requestRoute.run("GET /api/account/models?secret=private", () => platformAdminAccess(env, { ...user, id: "other" }, "user"));
		await deliver();
		expect(send.mock.calls.at(-1)![1].body).not.toContain("secret");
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

	it.each([["team", "created"], ["repository", "created"], ["repository", "renamed"], ["repository", "unarchived"]])("queues signed %s %s events", async (event, action) => {
		const { env, deliver, send } = setup();
		const signed = body.replace("added", action);
		expect((await post(env, signed, signed, event)).status).toBe(202);
		await deliver();
		expect(send.mock.calls[0][1].body).toContain("GitHub " + event + " " + action);
	});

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

describe("sign-in signals", () => {
	it.each(["password", "mfa"] as const)("counts %s failures separately by account, expires and suppresses repeats", async kind => {
		const { env, send, deliver } = setup();
		const now = vi.spyOn(Date, "now").mockReturnValue(1000);
		const fail = (account = "private@example.invalid") => recordSignInSignal(env, { kind, account });
		for (let i = 0; i < 4; i++) await fail();
		await fail("other");
		await deliver();
		expect(send).not.toHaveBeenCalled();
		now.mockReturnValue(601000);
		for (let i = 0; i < 4; i++) await fail();
		await deliver();
		expect(send).not.toHaveBeenCalled();
		await fail();
		await deliver();
		for (let i = 0; i < 6; i++) await fail();
		await deliver();
		expect(send).toHaveBeenCalledTimes(3);
		expect(send.mock.calls[0][1].body).toContain("Five failed");
		expect(JSON.stringify(send.mock.calls)).not.toContain("private@");
	});

	it("only escalates new browsers for platform admins", async () => {
		const { env, send, deliver } = setup();
		for (const role of ["user", "admin"]) {
			const query = { select: () => query, eq: () => query, maybeSingle: () => ({ data: { role } }) };
			vi.mocked(getDataClient).mockReturnValue({ from: () => query } as unknown as ReturnType<typeof getDataClient>);
			await recordSignInSignal(env, { kind: "device", account: user.id });
			await deliver();
			expect(send).toHaveBeenCalledTimes(role === "admin" ? 3 : 0);
		}
		expect(send.mock.calls[0][1].body).toContain("New browser");
	});
});

it("detects changed admins, preserves the last complete roster and compares recent sessions with older countries", async () => {
	const { env, send, deliver } = setup();
	vi.spyOn(console, "error").mockImplementation(() => {});
	const start = Date.UTC(2026, 0, 1);
	const check = async (minutes: number, ids: string[], count = ids.length) => {
		const query = { select: () => query, eq: () => query, limit: () => ({ data: ids.map(user_id => ({ user_id })), count }) };
		const rpc = () => ({ data: [
			{ id: "recent", country: "FR", created_at: new Date(start).toISOString() },
			{ id: "old", country: "GB", created_at: new Date(start - 7200000).toISOString() },
		] });
		vi.mocked(getDataClient).mockReturnValue({ from: () => query, rpc } as unknown as ReturnType<typeof getDataClient>);
		await monitorAdmins({ scheduledTime: start + minutes * 60000 } as ScheduledController, env);
		await deliver();
	};
	await check(1, [user.id]);
	expect(send).not.toHaveBeenCalled();
	await check(5, [user.id]);
	expect(send).toHaveBeenCalledTimes(6);
	expect(JSON.stringify(send.mock.calls)).toContain("country absent");
	await check(10, [user.id]);
	expect(send).toHaveBeenCalledTimes(6);
	await check(15, [], 1);
	expect(send.mock.calls.at(-1)![1].body).toContain("monitoring incomplete");
	await check(20, ["replacement"]);
	expect(send.mock.calls.at(-1)![1].body).toMatch(/Added .*Removed/);
	await check(25, []);
	expect(send.mock.calls.at(-1)![1].body).toContain("No platform admins remain");
	expect(JSON.stringify(send.mock.calls)).not.toMatch(/private-user-id|replacement|recent"|GB|FR/);
});

it("accepts only signed production workflow reports, preserves snapshots and warns on missed reports", async () => {
	const { env, deliver, send, alarms } = setup();
	env.ENV = "production";
	const now = Date.now();
	const clock = vi.spyOn(Date, "now").mockReturnValue(now);
	const keys = await crypto.subtle.generateKey({
		name: "RSASSA-PKCS1-v1_5", hash: "SHA-256", modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]),
	}, true, ["sign", "verify"]);
	const publicKey = { ...await crypto.subtle.exportKey("jwk", keys.publicKey), kid: "test" };
	const privateKey = { ...await crypto.subtle.exportKey("jwk", keys.privateKey), kid: "test", alg: "RS256" as const };
	const path = "/security/infrastructure";
	const workflow = "phaseoteam/Phaseo/.github/workflows/infrastructure-monitor.yml@refs/heads/main";
	const member = { ref: "a".repeat(16), role: "owner", mfa: true };
	const event = { kind: "credentials", ref: "b".repeat(16), at: now };
	const report = { at: now, supabase: [member], cloudflare: { events: [event], overflow: false } };
	const post = async (data: unknown, workflow_ref = workflow, tamper = false) => {
		const body = JSON.stringify(data);
		const token = await sign({
			iss: "https://token.actions.githubusercontent.com", iat: Math.floor(now / 1000), exp: Math.floor(now / 1000) + 300,
			aud: "https://phaseo.app/api/internal/security/infrastructure#" + await fingerprint(body),
			workflow_ref, repository_id: "1000745244", repository_owner_id: "230313513", environment: "production-database",
			event_name: "schedule", ref: "refs/heads/main",
		}, privateKey, "RS256");
		send.mockImplementationOnce(async () => Response.json({ keys: [publicKey] }));
		const res = await infrastructureRouter.request(path, {
			method: "POST", headers: { authorization: "Bearer " + token }, body: tamper ? body + " " : body,
		}, env);
		send.mockClear();
		if (res.status === 202) await deliver();
		return res.status;
	};
	expect(await post(report, workflow, true)).toBe(401);
	expect(await post(report, "different")).toBe(403);
	expect(await post({ ...report, at: now - 400000 })).toBe(400);
	expect(await post(report)).toBe(202);
	await deliver();
	expect(send).toHaveBeenCalledTimes(6);
	expect(JSON.stringify(send.mock.calls)).toContain("credentials 1");
	expect(await post({ ...report, at: now + 1, supabase: null })).toBe(202);
	await deliver();
	expect(send).toHaveBeenCalledTimes(3);
	expect(send.mock.calls[0][1].body).toContain("membership monitoring failed");
	expect(await post({ ...report, at: now + 2 })).toBe(202);
	await deliver();
	expect(send).not.toHaveBeenCalled();
	expect(await post({ ...report, at: now + 3, supabase: [{ ...member, mfa: false }] })).toBe(202);
	await deliver();
	expect(send.mock.calls[0][1].body).toContain("MFA DISABLED");
	expect([...alarms.values()]).toContain(now + 7200000);
	clock.mockReturnValue(now + 7201000);
	await deliver();
	await deliver();
	expect(send.mock.calls.at(-1)![1].body).toContain("stopped reporting");
});

it("retains both observations through a partial enqueue failure and a subsequent reversal", async () => {
	const { env, deliver, send } = setup();
	const ns = env.SECURITY_ALERTS!;
	const monitor = ns.get(ns.idFromName("infrastructure-monitor"));
	const member = { ref: "a".repeat(16), role: "owner" };
	const report = (at: number, mfa: boolean) => monitor.fetch("https://security.internal/infrastructure", {
		method: "POST", body: JSON.stringify({ at, supabase: [{ ...member, mfa }],
			cloudflare: { events: [{ ref: "b".repeat(16), at: 1, kind: "dns" }], overflow: false } }),
	});
	const log = vi.spyOn(console, "error").mockImplementation(() => {});
	await report(1, false);
	vi.spyOn(ns, "get").mockImplementationOnce(() => { throw new Error("offline"); });
	await deliver();
	expect(log).toHaveBeenCalledWith("security_infrastructure_enqueue_failed");
	await report(2, false);
	await report(3, true);
	await deliver();
	await deliver();
	const messages = send.mock.calls.filter(([url]) => url.hostname === "hooks.slack.com").map(([, opts]) => String(opts.body));
	expect(messages).toHaveLength(3);
	expect(messages.filter(m => m.includes("dns 1"))).toHaveLength(1);
	expect(messages.some(m => m.includes("MFA DISABLED"))).toBe(true);
	expect(messages.some(m => m.includes("MFA enabled"))).toBe(true);
});

it("rearms early alarms, warns on separate outages despite clock skew and identifies the uncovered interval", async () => {
	const { env, alarms, deliver, send } = setup();
	const ns = env.SECURITY_ALERTS!;
	const key = ns.idFromName("infrastructure-monitor");
	const monitor = ns.get(key);
	const start = Date.now();
	const clock = vi.spyOn(Date, "now").mockReturnValue(start);
	const report = () => monitor.fetch("https://security.internal/infrastructure", {
		method: "POST", body: JSON.stringify({ at: Date.now() + 240000, supabase: [{ ref: "a".repeat(16), role: "owner", mfa: true }],
			cloudflare: { events: [], overflow: false } }),
	});
	for (const offset of [0, 7500000]) {
		clock.mockReturnValue(start + offset);
		await report();
		await deliver();
		await deliver();
		const deadline = start + offset + 7200000;
		clock.mockReturnValue(deadline - 1);
		await deliver();
		expect(alarms.get(String(key))).toBe(deadline);
		clock.mockReturnValue(deadline);
		await deliver();
		await deliver();
		expect(alarms.get(String(key))).toBe(deadline + 21600000);
	}
	const messages = send.mock.calls.filter(([url]) => url.hostname === "hooks.slack.com").map(([, opts]) => String(opts.body));
	expect(messages.filter(m => m.includes("stopped reporting"))).toHaveLength(2);
	expect(messages.filter(m => m.includes("audit gap"))).toHaveLength(1);
});
