// Opt-in open-loop load test. No live targets, environment credentials or network fallthrough.
import { it, vi, expect } from "vitest";
import { setTimeout as sleep } from "node:timers/promises";
import worker from "@/index";
import { resolveProviderExecutor } from "@executors/index";
import type { PipelineContext } from "@pipeline/before/types";
import type { IRChatRequest } from "@core/ir";

vi.mock("cloudflare:workers", () => ({ DurableObject: class {} }));
vi.mock("@pipeline/before", () => ({
	beforeRequest: async (req: Request, endpoint: string, _timer: unknown, schema: { parse(input: unknown): IRChatRequest }) => {
		const rawBody = await req.json();
		const body = schema.parse(rawBody);
		return { ok: true, ctx: {
			requestId: crypto.randomUUID(), endpoint, capability: "text.generate", protocol: "openai.chat.completions",
			body, rawBody, model: body.model, workspaceId: "fixture", stream: false,
			providers: [], pricing: {}, meta: { returnMeta: false }, routingMode: "balanced",
			teamSettings: { routingMode: "balanced", billingMode: "wallet" },
		} };
	},
}));
vi.mock("@pipeline/execute", () => ({
	doRequestWithIR: async (ctx: PipelineContext, ir: IRChatRequest) => {
		const executor = resolveProviderExecutor("together", "text.generate")!;
		const result = await executor({
			ir, requestId: ctx.requestId, workspaceId: ctx.workspaceId, providerId: "together",
			endpoint: ctx.endpoint, protocol: ctx.protocol, capability: "text.generate", providerModelSlug: ctx.model,
			capabilityParams: null, maxInputTokens: null, maxOutputTokens: null, byokMeta: [],
			pricingCard: { provider: "together", model: ctx.model, endpoint: ctx.endpoint, currency: "USD",
				effective_from: null, effective_to: null, version: null, rules: [] },
			meta: { returnMeta: false, trace: null },
		});
		return { ok: true, result };
	},
}));
vi.mock("@pipeline/after", () => ({
	finalizeRequest: async ({ exec }: { exec: { result: { normalized: unknown } } }) => Response.json(exec.result.normalized),
	settleNonBillableFailure: async () => {},
}));
vi.mock("@pipeline/audit", () => ({ auditFailure: async () => {} }));

it("routes local chat traffic without inference", async () => {
	const token = crypto.randomUUID();
	const env = {
		GATEWAY_INTERNAL_TEST_TOKEN: token, SUPABASE_URL: "https://database.invalid",
		SUPABASE_SERVICE_ROLE_KEY: "fixture", TOGETHER_BASE_URL: "http://127.0.0.1:9090", TOGETHER_API_KEY: token,
	} as never;
	const execution = { waitUntil() {}, passThroughOnException() {} } as ExecutionContext;
	let simulated = 0;
	let blocked = 0;
	vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
		const req = new Request(input, init);
		if (req.url !== "http://127.0.0.1:9090/v1/chat/completions" || req.method !== "POST") {
			blocked++;
			throw Error("Unexpected outbound request");
		}
		const response = await worker.fetch(new Request("http://localhost/internal/fake-provider/chat/completions", req), env, execution);
		if (response.ok) simulated++;
		return response;
	});
	const body = JSON.stringify({ model: "lab/example", max_tokens: 2, messages: [{ role: "user", content: "load fixture" }] });
	async function request() {
		const res = await worker.fetch(new Request("http://localhost/v1/chat/completions", {
			method: "POST", headers: { "content-type": "application/json", authorization: "Bearer fixture" }, body,
		}), env, execution);
		const payload = await res.json() as { choices?: { message: { content: string } }[] };
		if (res.status !== 200 || !payload.choices?.[0]?.message.content.startsWith("Fake")) {
			throw Error("Invalid synthetic response: " + res.status + " " + JSON.stringify(payload).slice(0,200));
		}
	}
	try {
		await request();
		expect(simulated).toBe(1);
		expect(blocked).toBe(0);
		if (process.env.PHASEO_LOCAL_LOAD !== "1") return;
		for (const [rate, seconds] of [[100, 2], [500, 4], [1000, 30]]) {
			const pending = new Set<Promise<void>>();
			const latency: number[] = [];
			let failed = 0, peak = 0, peakRss = 0, issued = 0;
			const start = performance.now();
			const total = rate * seconds;
			while (issued < total) {
				const elapsed = performance.now() - start;
				peakRss = Math.max(peakRss, process.memoryUsage.rss() / 1048576);
				if (failed || blocked || peakRss > 1536 || pending.size >= 1000 || elapsed - issued * 1000 / rate > 1000) break;
				const due = Math.min(total, Math.floor(elapsed * rate / 1000) + 1);
				while (issued < due && pending.size < 1000) {
					const scheduled = start + issued++ * 1000 / rate;
					const p = request().then(() => { latency.push(performance.now() - scheduled); }, () => { failed++; })
						.finally(() => pending.delete(p));
					pending.add(p);
				}
				peak = Math.max(peak, pending.size);
				await sleep(2);
			}
			await Promise.all(pending);
			latency.sort((a,b) => a-b);
			const percentile = (n: number) => Math.round(latency[Math.ceil(n * latency.length) - 1]);
			const rps = Math.round(latency.length * 1000 / (performance.now() - start));
			console.log({ rate, seconds, issued, failed, blocked, simulated, rps, peak, peakRss, p50: percentile(.5), p95: percentile(.95), p99: percentile(.99) });
			expect(peakRss).toBeLessThan(1536);
			expect(issued).toBe(total);
			expect(failed + blocked).toBe(0);
			expect(percentile(.99)).toBeLessThan(1000);
			expect(rps).toBeGreaterThan(rate * (rate === 1000 ? .95 : .85));
		}
		expect(simulated).toBe(32201);
	} finally {
		vi.unstubAllGlobals();
	}
}, 90000);
