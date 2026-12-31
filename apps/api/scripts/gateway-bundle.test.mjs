// Exercise the exact production modules in workerd. No Cloudflare account,
// provider keys, external storage or inference are needed.
import assert from "node:assert/strict";
import { readFile, readdir } from "node:fs/promises";
import { resolve } from "node:path";
import test from "node:test";
import { Miniflare } from "miniflare";

test("packaged gateway boots and loads its lazy routes and relay", async () => {
	const root = resolve("dist/gateway/global");
	const chunks = (await readdir(resolve(root, "chunks"))).map(name => "chunks/" + name);
	const modules = {};
	for (const name of ["index.js", ...chunks]) {
		modules[name] = { type: "esm", contents: await readFile(resolve(root, name), "utf8") };
	}
	// Test-only entry. Exercise actual exports and import every emitted module,
	// including providers that the offline HTTP requests don't select.
	modules["test.js"] = { type: "esm", contents: `
		import worker, * as gateway from "./index.js";
		export default {
			async fetch(req, env, ctx) {
				if (new URL(req.url).pathname !== "/inspect") return worker.fetch(req, env, ctx);
				for (const file of ${JSON.stringify(chunks)}) await import("./" + file);
				const state = { storage: { get: async () => undefined } };
				const relay = new gateway.RealtimeRelayDurableObject(state, env);
				await relay.alarm();
				const response = await relay.fetch(req);
				return Response.json({ exports: Object.keys(gateway).sort(), handlers: Object.keys(worker).sort(), status: response.status });
			}
		};
	` };
	const token = crypto.randomUUID();
	const mf = new Miniflare({ workers: [{ config: {
		name: "gateway-bundle-test",
		manifest: { mainModule: "test.js", modulesRoot: root, modules },
		compatibilityDate: "2025-10-01",
		compatibilityFlags: ["global_fetch_strictly_public", "web_socket_auto_reply_to_close", "nodejs_als"],
		env: {
			ENV: { type: "text", value: "test" },
			SUPABASE_URL: { type: "text", value: "https://fixture.invalid" },
			SUPABASE_SERVICE_ROLE_KEY: { type: "text", value: "fixture" },
			GATEWAY_INTERNAL_TEST_TOKEN: { type: "text", value: token },
		},
	} }] });
	const send = (path, init) => mf.dispatchFetch("https://localhost" + path, { redirect: "manual", ...init });
	try {
		const health = await send("/v1/health");
		assert.deepEqual(await health.json(), { status: "ok" });
		assert.match(health.headers.get("access-control-expose-headers"), /x-phaseo-spend-warning/i);
		for (const [path, method, status] of [
			["/v1/chat/completions", "POST", 401],
			["/v1/embeddings", "POST", 401],
			["/v1/credits", "HEAD", 401],
			["/oauth/authorize", "GET", 400],
			["/internal/gateway-probe", "POST", 404],
		]) {
			const response = await send(path, { method });
			assert.equal(response.status, status, path);
			await response.text();
		}
		for (const stream of [false, true]) {
			const response = await send("/internal/fake-provider/chat/completions", {
				method: "POST",
				headers: { authorization: "Bearer " + token, "content-type": "application/json" },
				body: JSON.stringify({ model: "fixture", messages: [{ role: "user", content: "test" }], stream, max_tokens: 2 }),
			});
			assert.equal(response.status, 200);
			assert.match(await response.text(), stream ? /\[DONE\]/ : /Fake/);
		}
		assert.deepEqual(await (await send("/inspect")).json(), {
			exports: ["CustomerRateLimitDurableObject", "ProviderExperimentDurableObject", "ProviderRateLimitDurableObject",
				"RealtimeRelayDurableObject", "RoutingHealthDurableObject", "SpendLimitDurableObject", "default"],
			handlers: ["fetch", "queue", "scheduled"],
			status: 426,
		});
	} finally {
		await mf.dispose();
	}
});
