// Exercise the Worker, authentication, context cache, routing, real executor,
// response formatting and charge logic. Only storage and the upstream are fixtures.
import { createHmac } from "node:crypto";
import { expect, it, vi } from "vitest";
import worker from "@/index";
import { textCard } from "@pipeline/after/__tests__/cache-billing-harness";

const state = vi.hoisted(() => ({
	background: [] as Promise<unknown>[],
	charge: vi.fn(), audit: vi.fn(), failure: vi.fn(),
	db: { from: vi.fn(), rpc: vi.fn() },
}));
vi.mock("cloudflare:workers", () => ({ DurableObject: class {} }));
vi.mock("@/runtime/env", async importOriginal => ({
	...await importOriginal<typeof import("@/runtime/env")>(),
	getSupabaseAdmin: () => state.db,
	dispatchBackground: (task: Promise<unknown>) => state.background.push(task),
	ensureRuntimeForBackground: () => () => {},
}));
vi.mock("@pipeline/pricing/persist", () => ({ recordUsageAndCharge: state.charge }));
vi.mock("@pipeline/audit", () => ({ auditSuccess: state.audit, auditFailure: state.failure }));
vi.mock("@observability/otlp-export", () => ({ enqueueGatewayOtlpExport: async () => undefined }));
vi.mock("@observability/events", () => ({ emitGatewayRequestEvent: async () => undefined }));

const provider = "together";
const model = "together/example";
const pepper = "fixture";
const secret = "secret_perf_auth";
const workspaces = ["workspace-a", "workspace-b"];
const kids = ["KIDPERFAUTH123", "KIDPERFAUTH124"];
const card = textCard(provider, model, { input: "1", output: "2" });
const store = new Map<string, string>();
const kv = {
	async get(key: string | string[], type?: string | { type: string }) {
		if (Array.isArray(key)) return new Map(key.map(k => [k, store.get(k) ?? null]));
		const value = store.get(key) ?? null;
		return value && (typeof type === "string" ? type : type?.type) === "json" ? JSON.parse(value) : value;
	},
	async put(key: string, value: string) { store.set(key, value); },
	async delete(key: string) { store.delete(key); },
};

function storage() {
	state.db.from.mockImplementation((table: string) => {
		const filters: Record<string, string> = {};
		const single = async () => {
			const index = kids.indexOf(filters.kid);
			if (table === "keys" && filters.kid === "KIDPERFAUTH125") return { status: 521, error: { message: "offline" }, data: null };
			if (table === "keys" && index >= 0) return { error: null, data: {
				id: "key-" + index, workspace_id: workspaces[index], status: "active",
				hash: createHmac("sha256", pepper).update(secret).digest("hex"),
			} };
			return { error: null, data: table === "wallets" ? { balance_nanos: 9e9, reserved_nanos: 0 } : null };
		};
		const query: any = {
			select: () => query, update: () => query, limit: () => query, range: () => query,
			in: () => query, not: () => query, order: () => query, maybeSingle: single, single,
			eq: (key: string, value: string) => { filters[key] = value; return query; },
			then: (resolve: (result: unknown) => void) => resolve({ data: [], error: null }),
		};
		return query;
	});
	state.db.rpc.mockImplementation((name, params) => {
		if (name === "resolve_key_guardrails") {
			const plan = { order: () => plan, range: async () => ({ data: [], error: null }) };
			return plan;
		}
		return fixtureRpc(name, params);
	});
	async function fixtureRpc(name: string, params: Record<string, any>) {
		if (name === "gateway_fetch_public_catalog_at") {
			const at = Date.parse(params.p_at);
			return { error: null, data: {
				version: 1, model, resolvedModel: model, endpoints: params.p_endpoints,
				checkedAt: at, expiresAt: at + 300000, revision: "r1", boundaryAt: null,
				variants: params.p_endpoints.map((endpoint: string) => ({
					endpoint, pricing: { [provider]: { ...card, endpoint } },
					providers: [{ provider_id: provider, api_model_id: model, provider_model_slug: model,
						pricing_key: provider, model_status: "active", capability_status: "active",
						input_modalities: ["text"], output_modalities: ["text"], supports_endpoint: true,
						capability_params: {}, base_weight: 1, byok_meta: [] }],
				})),
				providerRows: [{ provider_slug: provider, status: "active", routing_enabled: true }],
				routeModes: [{ provider_slug: provider, credential_mode: "managed_and_byok" }],
			} };
		}
		if (name === "gateway_fetch_request_context_bundle") return { error: null, data: {
			context: { workspace_id: params.workspace_id, resolved_model: model, key_ok: { ok: true },
				key_limit_ok: { ok: true, buckets: null }, credit_ok: { ok: true, balance_nanos: 9e9 },
				team_enrichment: null, key_enrichment: null, providers: [], pricing: {} },
			byok: {}, settings: { routing_mode: "price" }, billingMode: "wallet", catalog: null,
		} };
		throw Error("Unexpected RPC " + name);
	}
}

it("settles buffered and streamed requests exactly once in isolated workspaces", async () => {
	storage();
	const token = crypto.randomUUID();
	const admit = vi.fn(async () => ({ allowed: true, remaining: 500, retryAfterSeconds: 0 }));
	const env = {
		CUSTOMER_RATE_LIMITS: { getByName: () => ({ admit }) },
		KEY_PEPPER_ACTIVE: pepper, GATEWAY_CACHE: kv, CUSTOMER_RATE_LIMITS_ENABLED: "true",
		GATEWAY_CONTEXT_BUNDLE_ENABLED: "true", GATEWAY_INTERNAL_TEST_TOKEN: token,
		SUPABASE_URL: "https://database.invalid", SUPABASE_SERVICE_ROLE_KEY: "fixture",
		TOGETHER_BASE_URL: "http://127.0.0.1:9090", TOGETHER_API_KEY: token,
	} as never;
	const exec = { waitUntil(task: Promise<unknown>) { state.background.push(task); }, passThroughOnException() {} } as ExecutionContext;
	let blocked = 0;
	let simulated = 0;
	vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
		const req = new Request(input, init);
		if (req.url !== "http://127.0.0.1:9090/v1/chat/completions" || req.method !== "POST") {
			blocked++;
			throw Error("Unexpected outbound request");
		}
		simulated++;
		return worker.fetch(new Request("http://localhost/internal/fake-provider/chat/completions", req), env, exec);
	});
	async function run(i: number) {
		const start = performance.now();
		const stream = (i % 4) >= 2;
		const res = await worker.fetch(new Request("http://localhost/v1/chat/completions", {
			method: "POST", headers: { "content-type": "application/json", authorization: "Bearer phaseo_v1_sk_" + kids[i % 2] + "_" + secret },
			body: JSON.stringify({ model, stream, max_tokens: 2, messages: [{ role: "user", content: "load fixture" }] }),
		}), env, exec);
		const headers = performance.now();
		const reader = res.body!.getReader();
		const decoder = new TextDecoder();
		let firstByte = 0;
		let body = "";
		while (true) {
			const chunk = await reader.read();
			if (chunk.done) break;
			firstByte ||= performance.now();
			body += decoder.decode(chunk.value, { stream: true });
		}
		body += decoder.decode();
		expect(res.status, body.slice(0, 250)).toBe(200);
		expect(body).toContain("Fake");
		if (stream) expect(body).toContain("[DONE]");
		return { headers: headers - start, firstByte: firstByte - start, total: performance.now() - start, stream };
	}
	try {
		const count = process.env.PHASEO_LOCAL_LOAD === "1" ? 1000 : 4;
		const started = performance.now();
		const latencies: Awaited<ReturnType<typeof run>>[] = [];
		for (let start = 0; start < count; start += 20) {
			latencies.push(...await Promise.all(Array.from({ length: Math.min(count - start, 20) }, (_, j) => run(start + j))));
			while (state.background.length) await Promise.all(state.background.splice(0));
		}
		const timelines = state.audit.mock.calls.map(([row]) => row.detailMetadata.response_timeline);
		console.log({ completed: latencies.length, perSecondIncludingSettlement: Math.round(count * 1000 / (performance.now() - started)),
			contextMisses: timelines.filter(t => t.context_miss_reason).length, charges: state.charge.mock.calls.length });
		for (const [row] of state.audit.mock.calls) {
			const milestones = row.detailMetadata.response_timeline.milestones;
			expect(milestones.charge_finished_ms).toBeGreaterThanOrEqual(0);
			expect(row.stream ? milestones.first_write_ms : milestones.encoded_ms).toBeGreaterThanOrEqual(0);
		}
		expect(blocked).toBe(0);
		expect(simulated).toBe(count);
		expect(admit).toHaveBeenCalledTimes(count);
		expect(state.audit).toHaveBeenCalledTimes(count);
		expect(state.failure).not.toHaveBeenCalled();
		expect(state.charge).toHaveBeenCalledTimes(count);
		expect(new Set(state.charge.mock.calls.map(([v]) => v.requestId)).size).toBe(count);
		for (const workspace of workspaces) expect(state.charge.mock.calls.filter(([v]) => v.workspaceId === workspace && v.cost_nanos > 0)).toHaveLength(count / 2);
		for (const stream of [false, true]) {
			const rows = latencies.filter(x => x.stream === stream);
			for (const metric of ["headers", "firstByte", "total"] as const) {
				const sorted = rows.map(x => x[metric]).sort((a,b) => a-b);
				const quantile = (p: number) => Math.round(sorted[Math.ceil(p * sorted.length) - 1]);
				console.log({ stream, metric, count: rows.length, p50: quantile(.5), p95: quantile(.95), p99: quantile(.99) });
			}
		}
		const outage = await worker.fetch(new Request("http://localhost/v1/chat/completions", {
			method: "POST", headers: { "content-type": "application/json", authorization: "Bearer phaseo_v1_sk_KIDPERFAUTH125_" + secret },
			body: JSON.stringify({ model, messages: [{ role: "user", content: "outage fixture" }] }),
		}), env, exec);
		while (state.background.length) await Promise.all(state.background.splice(0));
		expect(outage.status).toBe(503);
		expect(outage.headers.get("retry-after")).toBe("2");
		expect(simulated).toBe(count);
		expect(blocked).toBe(0);
		expect(state.charge).toHaveBeenCalledTimes(count);
	} finally {
		vi.unstubAllGlobals();
	}
}, 90000);
