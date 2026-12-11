import { afterEach, describe, expect, it, vi } from "vitest";
import { createEgressMeter, egressTarget } from "@/data/egressMeter";

afterEach(() => vi.unstubAllGlobals());

describe("egress meter", () => {
	it("names REST reads by table and select, RPCs by name", () => {
		expect(egressTarget("https://x.supabase.co/rest/v1/v2_models?select=model_slug%2Cname&hidden=eq.false")).toBe("v2_models?select=model_slug,name");
		expect(egressTarget("https://x.supabase.co/rest/v1/rpc/get_v2_model_pricing")).toBe("rpc/get_v2_model_pricing");
		expect(egressTarget(new URL("https://x.supabase.co/rest/v1/v2_labs"))).toBe("v2_labs");
		expect(egressTarget("https://x.supabase.co/auth/v1/admin/users/0b5a2f4e-1c2d-4e5f-8a9b-0c1d2e3f4a5b")).toBe("/auth/v1/admin/users/:id");
	});

	it("counts each body as it is read, without changing it, and totals per route, target and method", async () => {
		vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => new Response(String(input).includes("pricing") ? "x".repeat(1000) : "[]")));
		let clock = 0;
		let route = "GET /api/_web/models/:modelId/pricing";
		const meter = createEgressMeter(() => route, () => clock);

		const first = await meter.fetch("https://x.supabase.co/rest/v1/rpc/get_v2_model_pricing", { method: "POST" });
		expect(await first.text()).toBe("x".repeat(1000));
		await (await meter.fetch("https://x.supabase.co/rest/v1/rpc/get_v2_model_pricing", { method: "POST" })).text();
		route = "GET /api/_web/benchmarks/:benchmarkId";
		await (await meter.fetch("https://x.supabase.co/rest/v1/v2_benchmarks?select=name")).json();

		expect(meter.takeIfDue()).toBeNull();
		clock = 60_000;
		expect(meter.takeIfDue()).toEqual([
			{ route: "GET /api/_web/models/:modelId/pricing", target: "rpc/get_v2_model_pricing", method: "POST", calls: 2, bytes: 2000 },
			{ route: "GET /api/_web/benchmarks/:benchmarkId", target: "v2_benchmarks?select=name", method: "GET", calls: 1, bytes: 2 },
		]);
		expect(meter.takeIfDue(true)).toBeNull();
	});
});
