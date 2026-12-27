import test from "node:test";
import assert from "node:assert/strict";
import { audit, category, members, run } from "./infrastructure-monitor.mjs";

const account = "a".repeat(32);
const event = { id: "sensitive-event", resource: { product: "members" }, action: { time: "2026-12-27T12:00:00Z", type: "create", result: "success" }, actor: { email: "private" } };

test("identifies sensitive changes and excludes routine Worker releases", () => {
	for (const [product, expected] of [["members", "membership"], ["api_tokens", "credentials"], ["dns", "dns"], ["firewall", "protection"], ["workers", null]]) {
		assert.equal(category({ ...event, resource: { product } }), expected);
	}
	assert.equal(category({ ...event, action: { type: "view", result: "failure" } }), "failed");
	assert.equal(category({ ...event, action: { type: "view", result: "success" } }), null);
});

test("follows cursors with the same time bounds and strips raw audit data", async t => {
	const urls = [];
	t.mock.method(globalThis, "fetch", async url => {
		urls.push(url.toString());
		return Response.json({ success: true, result: [event], result_info: urls.length === 1 ? { cursor: "next" } : {} });
	});
	const result = await audit(account, "fake", Date.now());
	assert.equal(urls[1], urls[0] + "&cursor=next");
	assert.equal(result.events.length, 1);
	assert.doesNotMatch(JSON.stringify(result), /private|sensitive-event/);
});

test("reports a provider failure while preserving the other provider and binding the body to the workflow identity", async t => {
	const previous = process.exitCode;
	t.after(() => { process.exitCode = previous; });
	let audience;
	let report;
	t.mock.method(globalThis, "fetch", async (url, init) => {
		const target = new URL(url);
		assert.equal(init.redirect, "error");
		if (target.hostname === "api.cloudflare.com") return new Response(null, { status: 403 });
		if (target.hostname === "api.supabase.com") return Response.json([{ user_id: "private", role_name: "Owner", mfa_enabled: false }]);
		if (target.hostname === "identity.invalid") {
			audience = target.searchParams.get("audience");
			return Response.json({ value: "fake-identity" });
		}
		report = init.body;
		assert.equal(init.headers.Authorization, "Bearer fake-identity");
		return new Response(null, { status: 202 });
	});
	t.mock.method(console, "error", () => {});
	await run({ CF_ACCOUNT_ID: account, CF_AUDIT_TOKEN: "fake", SUPABASE_ACCESS_TOKEN: "fake", ACTIONS_ID_TOKEN_REQUEST_URL: "https://identity.invalid", ACTIONS_ID_TOKEN_REQUEST_TOKEN: "fake" });
	assert.equal(process.exitCode, 1);
	assert.equal(JSON.parse(report).cloudflare, null);
	assert.equal(JSON.parse(report).supabase[0].mfa, false);
	assert.doesNotMatch(report, /private|fake/);
	const digest = Buffer.from(await crypto.subtle.digest("SHA-256", Buffer.from(report))).toString("hex");
	assert.equal(audience, "https://phaseo.app/api/internal/security/infrastructure#" + digest);
});

test("never treats an incomplete response as a removal", async t => {
	t.mock.method(globalThis, "fetch", async () => Response.json([{ user_id: "a" }]));
	await assert.rejects(members("fake"));
});
