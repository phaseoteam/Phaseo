import { afterEach, describe, expect, it, vi } from "vitest";
import app from "@/index";
import { BACKGROUND_WINDOWS_TIMEOUT_MS, CATALOGUE_CACHE_SCHEMA_VERSION, fetchGatewayMonitorRows, internalProviderFilters, isMissingTierHealthRpcError, publicProviderId } from "@/routes/public/models";

// Every model these route tests ask about is public; models.visibility.test.ts covers the guard.
vi.mock("@/models/public-visibility", () => ({
	FREE_ROUTER_MODEL_ID: "phaseo/free",
	resolvePublicModelId: async (_env: unknown, modelId: string) => modelId,
}));

const env = {
	ENV: "development" as const,
	SUPABASE_URL: "https://example.supabase.co",
	SUPABASE_SERVICE_ROLE_KEY: "service-role-key",
};

afterEach(() => {
	vi.restoreAllMocks();
	vi.unstubAllGlobals();
	vi.useRealTimers();
});

describe("progressive model catalogue", () => {
	it("counts once and reads only the public lab fields across model pages", async () => {
		const pages: Array<{ offset: number; limit: number; exact: boolean }> = [];
		vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
			const query = new URL(String(input)).searchParams;
			expect(query.get("select")).toContain("organisation:v2_labs!v2_models_lab_slug_fkey(name,colour:metadata->colour)");
			expect(query.get("hidden")).toBe("eq.false");
			expect(query.get("status")).toBe("neq.disabled");
			expect(query.get("order")).toBe("name.asc");
			const offset = Number(query.get("offset"));
			const limit = Number(query.get("limit"));
			const exact = new Headers(init?.headers).get("prefer")?.includes("count=exact") ?? false;
			pages.push({ offset, limit, exact });
			return Response.json(Array.from({ length: limit }, (_, i) => ({
				model_slug: `lab/${offset + i}`,
				organisation: i === 1 ? null : { name: "Lab", colour: i ? null : "#123456" },
			})), { headers: { "content-range": `${offset}-${offset + limit - 1}/${exact ? 1200 : "*"}` } });
		});

		const response = await app.request("/api/_web/models?include_gateway_data=false&limit=1001&offset=7", {}, env);
		expect(response.status).toBe(200);
		expect(pages).toEqual([
			{ offset: 7, limit: 1000, exact: true },
			{ offset: 1007, limit: 1, exact: false },
		]);
		const payload = await response.json() as { models: Array<{ model_id: string; organisation: unknown }> };
		expect(payload).toMatchObject({ total: 1200, offset: 7, limit: 1001 });
		expect(payload.models).toHaveLength(1001);
		expect(payload.models[0].organisation).toEqual({ name: "Lab", colour: "#123456" });
		expect(payload.models[1].organisation).toBeNull();
		expect(payload.models[2].organisation).toEqual({ name: "Lab", colour: null });
		expect(payload.models[1000].model_id).toBe("lab/1007");
	});

	it.each(["get_public_read_snapshot"])("bounds a stalled enrichment query: %s", async (stage) => {
		const controller = new AbortController();
		const timeout = vi.spyOn(AbortSignal, "timeout").mockReturnValue(controller.signal);
		let stalled = false;
		vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
			if (String(input).includes(stage)) {
				expect(init?.signal).toBe(controller.signal);
				stalled = true;
				return new Promise<Response>((_resolve, reject) => {
					if (init!.signal!.aborted) reject(init!.signal!.reason);
					else init!.signal!.addEventListener("abort", () => reject(init!.signal!.reason), { once: true });
				});
			}
			if (String(input).includes("get_public_read_snapshot")) return new Response(JSON.stringify([{ model_id: "public/model", provider_api_model_id: "route", provider_id: "provider" }]));
			if (!String(input).includes("v2_models?")) return new Response("[]");
			return new Response(JSON.stringify([{ model_slug: "public/model", name: "Public", status: "active" }]), { headers: { "content-range": "0-0/1" } });
		}));
		const pending = app.request("/api/_web/models?limit=10", {}, env);
		await vi.waitFor(() => expect(stalled).toBe(true));
		controller.abort(new DOMException("Enrichment deadline", "TimeoutError"));
		const response = await pending;
		expect(response.status).toBe(200);
		expect(timeout).toHaveBeenCalledWith(6_000);
		expect(await response.json()).toMatchObject({ gateway_data_complete: false });
	});
	it("returns model metadata with incomplete gateway data when monitor enrichment times out", async () => {
		vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
			if (String(input).includes("get_public_read_snapshot")) return new Response(JSON.stringify({ code: "57014", message: "canceling statement due to statement timeout" }), { status: 500 });
			if (String(input).includes("v2_models?")) return new Response(JSON.stringify([{ model_slug: "public/model", name: "Public", status: "active" }]), { headers: { "content-range": "0-0/1" } });
			// The BYOK-only lookup runs alongside the monitor enrichment.
			if (String(input).includes("v2_providers?") || String(input).includes("v2_model_provider_routes?")) return new Response("[]");
			throw new Error("Unexpected request");
		}));
		const response = await app.request("/api/_web/models?limit=10", {}, env);
		expect(response.status).toBe(200);
		// Cached briefly at the edge, never served stale, so a slow database
		// costs about one miss per minute instead of one per request.
		expect(response.headers.get("cache-control")).toBe("public, max-age=0");
		expect(response.headers.get("cloudflare-cdn-cache-control")).toBe("public, max-age=60");
		expect(response.headers.get("cache-tag")).toContain("web-api-models");
		expect(await response.json()).toMatchObject({ gateway_data_complete: false, total: 1, models: [{ model_id: "public/model", gateway_monitor_rows: [] }] });
	});
	it("keeps the normal catalogue cache policy when gateway enrichment succeeds", async () => {
		vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
			if (String(input).includes("get_public_read_snapshot")) return new Response(JSON.stringify([{ model_id: "public/model", provider_api_model_id: "route", provider_id: "provider" }]));
			if (String(input).includes("v2_models?")) return new Response(JSON.stringify([{ model_slug: "public/model", name: "Public", status: "active" }]), { headers: { "content-range": "0-0/1" } });
			return new Response("[]");
		}));
		const response = await app.request("/api/_web/models?limit=10", {}, env);
		expect(response.status).toBe(200);
		expect(response.headers.get("cloudflare-cdn-cache-control")).toBe("public, max-age=300");
		expect(await response.json()).toMatchObject({ gateway_data_complete: true, models: [{ model_id: "public/model" }] });
	});
	it("flags models that are callable only with the customer's own provider key", async () => {
		vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
			const url = new URL(String(input));
			if (url.pathname.endsWith("/get_public_read_snapshot")) return Response.json([]);
			if (url.pathname.endsWith("/v2_models")) return new Response(JSON.stringify([
				{ model_slug: "anthropic/claude-mythos-5.2", name: "Claude Mythos 5.2", status: "active" },
				{ model_slug: "openai/daybreak-red-latest", name: "Daybreak Red", status: "active" },
			]), { headers: { "content-range": "0-1/2" } });
			if (url.pathname.endsWith("/v2_model_provider_routes")) {
				return Response.json(url.searchParams.get("select") === "model_slug"
					? [{ model_slug: "anthropic/claude-mythos-5.2" }]
					: [{ model_slug: "anthropic/claude-mythos-5.2", provider_slug: "anthropic", credential_mode: "byok_only", status: "active", access_scope: "public" }]);
			}
			return Response.json([]);
		}));
		const response = await app.request("/api/_web/models?limit=10", {}, env);
		const body = await response.json() as { models: Array<{ model_id: string; gateway_byok_only?: boolean }> };
		expect(body.models.find((model) => model.model_id === "anthropic/claude-mythos-5.2")?.gateway_byok_only).toBe(true);
		expect(body.models.find((model) => model.model_id === "openai/daybreak-red-latest")?.gateway_byok_only).toBeUndefined();
	});
	it("returns a usable catalogue and router card without querying usage", async () => {
		const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
			const url = String(input);
			if (url.includes("get_v2_public_model_weekly_metrics") || url.includes("get_free_router_usage_summary")) throw new Error("usage must not block the catalogue");
			if (url.includes("get_public_models_page_payload")) return new Response(JSON.stringify([
				{ model_id: "public/model", name: "Public", popularity_tokens_week: 999 },
				{ model_id: "google/lyria-4", name: "Lyria 4", primary_date: "2026-12-15T00:00:00Z", release_date: "2026-12-15T00:00:00Z", announcement_date: null },
			]));
			if (url.includes("v2_models?")) return new Response(JSON.stringify([
				{ model_slug: "public/model:free", name: "Free", lab_slug: "public" },
			]));
			return new Response(JSON.stringify([
				{ model_slug: "public/model:free", provider_slug: "provider", status: "active", routing_enabled: true },
			]));
		});
		vi.stubGlobal("fetch", fetchMock);
		const response = await app.request("/api/_web/models?shape=page&projection=6&include_metrics=false&limit=2000", {}, env);
		expect(response.status).toBe(200);
		const result = await response.json() as { models: Array<Record<string, unknown>> };
		expect(result.models.find((row) => row.model_id === "public/model")?.popularity_tokens_week).toBeNull();
		expect(result.models.find((row) => row.model_id === "google/lyria-4")).toMatchObject({ release_date: "2026-12-15T00:00:00Z", announcement_date: null });
		expect(result.models.find((row) => row.model_id === "phaseo/free")).toMatchObject({ gateway_status: "active", router_requests_30d: null });
	});

	it("serves weekly metrics without recomputing the catalogue", async () => {
		vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
			const url = String(input);
			if (url.includes("get_public_models_page_payload")) throw new Error("catalogue must not be recomputed");
			return new Response(JSON.stringify(url.includes("get_v2_public_model_weekly_metrics")
				? [{ model_slug: "public/model", weekly_usage_quantity: 42 }]
				: [{ model_slug: "public/model" }]));
		}));
		const response = await app.request("/api/_web/models/weekly-metrics", {}, env);
		expect(response.status).toBe(200);
		expect(await response.json()).toEqual({ metrics: [{ model_slug: "public/model", weekly_usage_quantity: 42 }] });
	});
});

describe("provider health RPC fallback", () => {
	it("falls back only when PostgREST reports the tiered RPC itself as missing", () => {
		expect(isMissingTierHealthRpcError({
			code: "PGRST202",
			message: "Could not find the function public.get_v2_model_provider_tier_health_metrics",
		})).toBe(true);
		expect(isMissingTierHealthRpcError({
			code: "42703",
			message: "column v2_request_facts.service_tier_slug does not exist",
		})).toBe(false);
		expect(isMissingTierHealthRpcError({
			code: "PGRST202",
			message: "Could not find the function public.some_other_function",
		})).toBe(false);
	});

	it("publishes a one-request stealth aggregate only under the stealth identity", async () => {
		vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
			const url = String(input);
			if (url.includes("v2_model_provider_routes")) {
				return new Response(JSON.stringify([{ provider_slug: "private-provider", is_stealth: true }]));
			}
			if (url.includes("get_v2_model_provider_tier_health_metrics")) {
				return new Response(JSON.stringify([{
					provider_id: "private-provider",
					provider_name: "Private Provider",
					health_requests: 1,
					uptime_pct: 100,
					percentile_latency_ms: 240,
					percentile_throughput: 18.5,
					last_request_at: "2026-09-11T10:12:13.456Z",
					error_code_counts: { "429": 1 },
				}]));
			}
			return new Response(JSON.stringify([]));
		}));

		const response = await app.request(
			"https://phaseo.app/api/_web/models/test%2Flow-volume/provider-health?provider_ids=stealth",
			{},
			env,
		);
		const payload = await response.json() as any;

		// Provider health has no location, stream or context filter, so it
		// publishes at any volume; the stealth route keeps its masked identity.
		expect(response.status).toBe(200);
		expect(payload.rows).toEqual([
			expect.objectContaining({
				provider_id: "stealth",
				provider_name: "Stealth",
				health_requests: 1,
				uptime_pct: 100,
				error_category_counts: {},
			}),
		]);
		expect(JSON.stringify(payload)).not.toMatch(/private[- ]provider|last_request_at/i);
	});

	it("reports per-attempt health beside the rows, including providers that only failed over", async () => {
		vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
			const url = String(input);
			if (url.includes("v2_model_provider_routes")) {
				return new Response(JSON.stringify([{ provider_slug: "private-provider", is_stealth: true }]));
			}
			if (url.includes("get_v2_model_provider_tier_health_metrics")) {
				return new Response(JSON.stringify([{ provider_id: "served", service_tier: "standard", provider_name: "Served", health_requests: 5, uptime_pct: 100 }]));
			}
			if (url.includes("get_v2_model_provider_attempt_health")) {
				return new Response(JSON.stringify([
					{ provider_id: "served", service_tier: "standard", provider_name: "Served", attempts: 5, eligible_attempts: 5, success_attempts: 5,
						reachability_failures: 0, capacity_failures: 0, call_error_failures: 0, customer_excluded: 0, phaseo_excluded: 0, buckets: [] },
					// Never served a request, so the per-request rows above have nothing for it.
					{ provider_id: "failover-only", service_tier: "standard", provider_name: "Failover Only", attempts: 4, eligible_attempts: 3, success_attempts: 0,
						reachability_failures: 2, capacity_failures: 1, call_error_failures: 0, customer_excluded: 1, phaseo_excluded: 0,
						buckets: [{ start: "2026-08-27T09:20:00Z", attempts: 4, eligible_attempts: 3, success_attempts: 0, reachability_failures: 2, capacity_failures: 1, call_error_failures: 0, customer_excluded: 1, phaseo_excluded: 0 }] },
					{ provider_id: "private-provider", service_tier: "standard", provider_name: "Private Provider", attempts: 1, eligible_attempts: 1, success_attempts: 1,
						reachability_failures: 0, capacity_failures: 0, call_error_failures: 0, customer_excluded: 0, phaseo_excluded: 0, buckets: [] },
					{ provider_id: "not-requested", service_tier: "standard", provider_name: "Other", attempts: 9, eligible_attempts: 9, success_attempts: 9,
						reachability_failures: 0, capacity_failures: 0, call_error_failures: 0, customer_excluded: 0, phaseo_excluded: 0, buckets: [] },
				]));
			}
			return new Response(JSON.stringify([]));
		}));

		const response = await app.request(
			"https://phaseo.app/api/_web/models/test%2Fmodel/provider-health?provider_ids=served,failover-only,stealth",
			{},
			env,
		);
		const payload = await response.json() as any;

		expect(response.status).toBe(200);
		expect(payload.rows).toEqual([expect.objectContaining({ provider_id: "served", uptime_pct: 100 })]);
		expect(payload.attempt_health.map((row: any) => row.provider_id)).toEqual(["served", "failover-only", "stealth"]);
		// Rates only: the attempt and failure counts behind them reveal traffic volume.
		expect(payload.attempt_health[1]).toEqual({
			provider_id: "failover-only",
			service_tier: "standard",
			provider_name: "Failover Only",
			// 1 of 3 reached the provider, which turned it away: nothing was accepted,
			// so there is no completed rate.
			reachability_pct: 33.33,
			capacity_pct: 0,
			call_error_pct: null,
			uptime_pct: 0,
			buckets: [{ start: "2026-08-27T09:00:00.000Z", end: "2026-08-27T10:00:00.000Z", reachability_pct: 33.33, capacity_pct: 0, call_error_pct: null, uptime_pct: 0 }],
			days: [{ start: "2026-08-27T00:00:00.000Z", end: "2026-08-28T00:00:00.000Z", reachability_pct: 33.33, capacity_pct: 0, call_error_pct: null, uptime_pct: 0 }],
		});
		expect(payload.attempt_health[2]).toMatchObject({ provider_id: "stealth", provider_name: "Stealth" });
		expect(JSON.stringify(payload)).not.toMatch(/private[- ]provider|customer_excluded|phaseo_excluded|health_reason/i);
		expect(JSON.stringify(payload.attempt_health)).not.toMatch(/"attempts"|eligible_attempts|success_attempts|_failures/);
	});

	it("rates each UTC day of attempt health from that day's attempts", async () => {
		vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
			const url = String(input);
			if (url.includes("get_v2_model_provider_tier_health_metrics")) {
				return new Response(JSON.stringify([{ provider_id: "flaky", service_tier: "standard", health_requests: 5, uptime_pct: 100 }]));
			}
			if (url.includes("get_v2_model_provider_attempt_health")) {
				const bucket = (start: string, eligible: number, success: number) => ({
					start, attempts: eligible, eligible_attempts: eligible, success_attempts: success,
					reachability_failures: eligible - success, capacity_failures: 0, call_error_failures: 0,
				});
				return new Response(JSON.stringify([{
					provider_id: "flaky", service_tier: "standard", provider_name: "Flaky", attempts: 14, eligible_attempts: 14, success_attempts: 11,
					reachability_failures: 3, capacity_failures: 0, call_error_failures: 0,
					// Day one: 1 of 4 and 9 of 9 succeeded (10 of 13 = 76.92%, not the 62.5% hourly mean).
					buckets: [bucket("2026-08-26T22:00:00Z", 4, 1), bucket("2026-08-26T23:00:00Z", 9, 9), bucket("2026-08-27T00:00:00Z", 1, 1)],
				}]));
			}
			return new Response(JSON.stringify([]));
		}));
		const response = await app.request("https://phaseo.app/api/_web/models/test%2Fmodel/provider-health?provider_ids=flaky", {}, env);
		const payload = await response.json() as any;
		expect(response.status).toBe(200);
		expect(payload.attempt_health[0].days).toEqual([
			expect.objectContaining({ start: "2026-08-26T00:00:00.000Z", end: "2026-08-27T00:00:00.000Z", uptime_pct: 76.92, reachability_pct: 76.92 }),
			expect.objectContaining({ start: "2026-08-27T00:00:00.000Z", uptime_pct: 100 }),
		]);
	});

	it("still serves provider health rows when attempt health fails", async () => {
		vi.spyOn(console, "error").mockImplementation(() => {});
		vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
			const url = String(input);
			if (url.includes("get_v2_model_provider_tier_health_metrics")) {
				return new Response(JSON.stringify([{ provider_id: "served", service_tier: "standard", health_requests: 5, uptime_pct: 100 }]));
			}
			if (url.includes("get_v2_model_provider_attempt_health")) {
				return new Response(JSON.stringify({ code: "57014", message: "canceling statement due to statement timeout" }), { status: 500 });
			}
			return new Response(JSON.stringify([]));
		}));
		const response = await app.request("https://phaseo.app/api/_web/models/test%2Fmodel/provider-health?provider_ids=served", {}, env);
		const payload = await response.json() as any;
		expect(response.status).toBe(200);
		expect(payload.rows).toHaveLength(1);
		expect(payload.attempt_health).toEqual([]);
	});
});

describe("public model canonical resolution", () => {
	it("resolves an encoded model-page alias through the canonical RPC", async () => {
		vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
			const url = input instanceof Request ? input.url : String(input);
			if (url.includes("/rpc/get_v2_model_resolution")) {
				const request = input instanceof Request ? input.clone() : new Request(input, init);
				await expect(request.json()).resolves.toEqual({
					p_requested_slug: "openai/gpt-astra-latest",
				});
				return new Response(JSON.stringify({
					requestedModelId: "openai/gpt-astra-latest",
					canonicalModelId: "openai/gpt-6-astra",
					internalModelId: "openai/gpt-6-astra",
					source: "alias",
				}));
			}
			return new Response(JSON.stringify([]));
		}));

		const response = await app.request(
			"https://phaseo.app/api/_web/models/openai%2Fgpt-astra-latest/canonical",
			{},
			env,
		);

		expect(response.status).toBe(200);
		await expect(response.json()).resolves.toEqual({
			resolution: {
				requestedModelId: "openai/gpt-astra-latest",
				canonicalModelId: "openai/gpt-6-astra",
				internalModelId: "openai/gpt-6-astra",
				source: "alias",
			},
		});
	});
});

describe("stealth provider filters", () => {
	it("shares compact snapshots across requests, redacts stealth and rotates on revision", async () => {
		const store = new Map<string, string>();
		vi.stubGlobal("caches", { default: {
			match: async (key: string) => store.has(key) ? new Response(store.get(key)) : undefined,
			put: async (key: string, response: Response) => { store.set(key, await response.text()); },
		} });
		const signals: AbortSignal[] = [];
		let revision = "a".repeat(32);
		let reads = 0;
		vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
			const kind = JSON.parse(String(init?.body)).p_kind;
			if (String(input).includes("get_public_read_revision")) {
				expect(kind).toBe("monitor");
				signals.push(init?.signal as AbortSignal);
				return Response.json(revision);
			}
			expect(kind).toBe("monitor_compact");
			reads++;
			return Response.json([{ model_id: "lab/a", api_model_id: "lab/a", provider_id: "private",
				is_stealth: true, capability_id: "text.generate", features: ["tools"],
				supported_parameters: ["tools", "temperature"], execution_regions: ["us"] }]);
		}));
		const controller = new AbortController();
		const background: Promise<unknown>[] = [];
		const optional = fetchGatewayMonitorRows(env, "v2", controller.signal, task => background.push(task));
		const full = fetchGatewayMonitorRows(env);
		controller.abort();
		await expect(optional).rejects.toMatchObject({ name: "AbortError" });
		expect(background).toHaveLength(1);
		await Promise.all(background);
		await full;
		expect(signals).toHaveLength(2);
		expect(signals[0]).not.toBe(signals[1]);
		expect(signals.every(signal => signal && !signal.aborted)).toBe(true);
		expect([...store.values()].join("")).not.toContain("private");
		const rows = await fetchGatewayMonitorRows(env);
		expect(reads).toBe(1);
		expect(rows.get("lab/a")?.[0]).toMatchObject({
			provider: { id: "stealth", features: ["tools"], executionRegions: [], listedInputPrice: null },
			supportedParameters: ["temperature", "tools"],
		});
		revision = "b".repeat(32);
		for (const key of store.keys()) if (key.includes("/payload-digest/")) store.delete(key);
		await fetchGatewayMonitorRows(env);
		expect(reads).toBe(2);
	});

	it("loads more than 1,000 monitor rows without repeating the RPC", async () => {
		const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
			if (String(input).includes("get_public_read_snapshot")) {
				return new Response(JSON.stringify(Array.from({ length: 1001 }, (_, index) => ({
					model_id: `test/model-${index}`, api_model_id: `test/model-${index}`,
					provider_id: "test", capability_id: "text.generate", capability_status: "active",
				}))));
			}
			return new Response("[]");
		});
		vi.stubGlobal("fetch", fetchMock);
		const result = await fetchGatewayMonitorRows(env);
		expect(result.size).toBe(1001);
		expect(fetchMock.mock.calls.filter(([input]) => String(input).includes("get_public_read_snapshot"))).toHaveLength(1);
	});

	it("uses projected flags without follow-up route queries", async () => {
		const routeCount = 450;
		const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
			const url = String(input);
			if (url.includes("get_public_read_snapshot")) return Response.json(Array.from({ length: routeCount }, (_, index) => ({
				model_id: `test/model-${index}`, api_model_id: `test/model-${index}`,
				provider_api_model_id: `route-${index}`, provider_id: index >= 447 ? "external-provider" : "provider",
				capability_id: "text.generate", provider_status: index >= 447 ? "external" : "active", is_stealth: index === 420, external_routing_override: index === 449,
			})));
			return Response.json([]);
		});
		vi.stubGlobal("fetch", fetchMock);
		const result = await fetchGatewayMonitorRows(env);
		expect(fetchMock).toHaveBeenCalledTimes(1);
		expect(result.get("test/model-420")?.[0]).toMatchObject({ provider: { id: "stealth" } });
		expect(result.get("test/model-449")?.[0]).toMatchObject({ provider: { id: "external-provider" } });
		expect(result.has("test/model-447")).toBe(false);
		expect(result.has("test/model-448")).toBe(false);
		expect(result.size).toBe(routeCount - 2);
	});

	it("rebuilds on Worker invocation instead of renewing an inner stale response", async () => {
		const match = vi.fn(async () => new Response('{"models":[{"model_id":"stale"}]}'));
		const put = vi.fn();
		vi.stubGlobal("caches", { default: { match, put } });
		vi.stubGlobal("fetch", vi.fn(async () => new Response("[]")));
		const response = await app.request("https://phaseo.app/api/_web/models?shape=page", {}, env);
		expect(response.status).toBe(200);
		expect(await response.json()).toMatchObject({ models: [] });
		expect(match).not.toHaveBeenCalled();
		expect(put).not.toHaveBeenCalled();
	});

	it("maps internal identities to exactly stealth", () => {
		expect(publicProviderId("private-provider", new Set(["private-provider"]))).toBe("stealth");
		expect(publicProviderId("public-provider", new Set(["private-provider"]))).toBe("public-provider");
	});

	it("expands the public stealth filter internally and rejects guessed private filters", () => {
		const privateProviders = new Set(["private-a", "private-b"]);
		expect(internalProviderFilters(["stealth"], privateProviders)).toEqual(["private-a", "private-b"]);
		expect(internalProviderFilters(["private-a"], privateProviders)).toEqual([]);
		expect(internalProviderFilters(["public", "stealth"], privateProviders)).toEqual([
			"private-a",
			"private-b",
			"public",
		]);
	});

	it("redacts service-role monitor rows before building the public catalogue", async () => {
		vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
			const url = String(input);
			if (url.includes("get_public_read_snapshot")) return new Response(JSON.stringify([{
				model_id: "stealth/preview",
				model_name: "Preview",
				provider_api_model_id: "stealth:preview", is_stealth: true, execution_regions: ["private-region"],
				provider_id: "private-provider",
				api_provider_name: "Private Provider",
				api_model_id: "stealth/preview",
				provider_model_slug: "secret-upstream-model",
				capability_id: "text.generate",
				capability_status: "active",
				is_active_gateway: true,
			}]));
			if (url.includes("v2_model_provider_routes")) return new Response(JSON.stringify([{
				provider_model_id: "stealth:preview",
				is_stealth: true,
			}]));
			return new Response(JSON.stringify([]));
		}));

		const rows = await fetchGatewayMonitorRows(env);
		const serialized = JSON.stringify([...rows.values()]);
		expect(serialized).toContain('"id":"stealth"');
		expect(serialized).toContain('"name":"Stealth"');
		expect(serialized).not.toContain("private-provider");
		expect(serialized).not.toContain("private-region");
		expect(serialized).not.toContain("secret-upstream-model");
		expect(serialized).not.toContain("Private Provider");
	});
});

describe("public model routes", () => {
	it("keeps expired rules and time windows in pricing history", async () => {
		vi.useFakeTimers();
		vi.setSystemTime(new Date("2026-08-30T12:00:00Z"));
		vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
			const url = String(input);
			if (url.includes("v2_model_provider_routes")) return new Response(JSON.stringify([{
				provider_model_id: "pm-1", provider_slug: "deepseek", model_slug: "deepseek/deepseek-v4-flash-0731",
				provider_model_slug: "deepseek-v4-flash", status: "active", routing_enabled: true,
			}]), { status: 200 });
			if (url.includes("v2_route_capabilities")) return new Response("[]", { status: 200 });
			if (url.includes("v2_providers")) return new Response(JSON.stringify([{
				provider_slug: "deepseek", name: "DeepSeek", status: "active", routing_enabled: true, metadata: {},
			}]), { status: 200 });
			if (url.includes("v2_pricing_skus")) return new Response(JSON.stringify([
				{ sku_id: "old", provider_model_id: "pm-1", service_tier_slug: "standard", operation: "text.generate", status: "active", currency: "USD", effective_from: "2026-07-01T00:00:00Z", effective_to: "2026-08-01T00:00:00Z", metadata: {} },
				{ sku_id: "new", provider_model_id: "pm-1", service_tier_slug: "standard", operation: "text.generate", status: "active", currency: "USD", effective_from: "2026-08-01T00:00:00Z", effective_to: null, metadata: { time_windows: [{ label: "peak", timezone: "UTC", start_time: "01:00", end_time: "04:00", price_per_unit: 0.44 }] } },
			]), { status: 200 });
			if (url.includes("v2_pricing_sku_meters")) return new Response(JSON.stringify([
				{ sku_meter_id: "old-input", sku_id: "old", meter_key: "input_text_tokens", unit: "token", unit_quantity: 1_000_000, price_nanos: 140_000_000, meter_order: 100, metadata: {} },
				{ sku_meter_id: "new-input", sku_id: "new", meter_key: "input_text_tokens", unit: "token", unit_quantity: 1_000_000, price_nanos: 220_000_000, meter_order: 100, metadata: {} },
			]), { status: 200 });
			return new Response("[]", { status: 200 });
		}));

		const response = await app.request(
			"https://phaseo.app/api/_web/models/deepseek%2Fdeepseek-v4-flash-0731/pricing-history?days=3650",
			{},
			env,
		);

		expect(response.status).toBe(200);
		await expect(response.json()).resolves.toMatchObject({
			rules: [
				expect.objectContaining({ ruleId: "new-input", timeWindows: [expect.objectContaining({ label: "peak" })] }),
				expect.objectContaining({ ruleId: "old-input", effectiveTo: "2026-08-01T00:00:00Z", timeWindows: [] }),
			],
		});
	});

	it("includes the database-composed free router in page projection 5", async () => {
		vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
			const url = String(input);
			if (url.includes("get_public_models_page_payload")) return new Response(JSON.stringify([{
				model_id: "openai/gpt-test", name: "GPT Test", organisation_id: "openai", gateway_status: "active",
				gateway_input_modalities: ["text"], gateway_output_modalities: ["text"], gateway_features: [], gateway_tiers: [],
			}]), { status: 200 });
			if (url.includes("v2_models")) return new Response(JSON.stringify([{ model_slug: "openai/gpt-test", name: "GPT Test", lab_slug: "openai", input_modalities: ["text", "image"], output_modalities: ["text"], lab: { name: "OpenAI" } }]), { status: 200 });
			if (url.includes("v2_model_provider_routes")) return new Response(JSON.stringify([
				{ provider_slug: "provider-a", provider_model_slug: "gpt-test-a", model_slug: "openai/gpt-test", input_modalities: ["text"], output_modalities: ["text"], routing_enabled: true, status: "active", effective_from: null, effective_to: null },
				{ provider_slug: "provider-b", provider_model_slug: "gpt-test-b", model_slug: "openai/gpt-test", input_modalities: ["image"], output_modalities: ["text"], routing_enabled: true, status: "active", effective_from: null, effective_to: null },
			]), { status: 200 });
			if (url.includes("get_free_router_usage_summary")) return new Response(JSON.stringify([{
				model_slug: "openai/gpt-test", requests_30d: 1, total_cost_nanos: "125", last_routed_at: "2026-07-26T00:00:00Z",
			}]), { status: 200 });
			return new Response("[]", { status: 200 });
		}));

		const response = await app.request("https://phaseo.app/api/_web/models?catalogue_version=v2&shape=page&projection=5&limit=2000", {}, env);

		expect(response.status).toBe(200);
		expect(response.headers.get("cache-tag")).toContain("web-api-free-router-overview");
		await expect(response.json()).resolves.toMatchObject({
			projection: 5,
			total: 2,
			models: [
				{ model_id: "phaseo/free", gateway_provider_count: 2, gateway_input_modalities: ["image", "text"], router_requests_30d: 1, router_spend_nanos_30d: 125 },
				{ model_id: "openai/gpt-test" },
			],
			facets: { statusCounts: { active: 2 }, tierOptions: [{ value: "free", count: 1 }] },
		});
	});

	it("uses the complete V2 public catalogue projection by default", async () => {
		const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
			const url = String(input);
			if (url.includes("get_public_models_page_payload")) return new Response(JSON.stringify([
				{
					model_id: "openai/gpt-test", name: "GPT Test", organisation_id: "openai", organisation_name: "OpenAI",
					primary_date: "2026-01-02", gateway_status: "active",
					gateway_provider_count: 1, gateway_active_provider_count: 1, gateway_endpoints: ["responses"],
					gateway_input_modalities: ["text"], gateway_output_modalities: ["text"], gateway_features: ["tools"],
					gateway_tiers: ["standard"], gateway_execution_regions: ["us"], gateway_provider_names: ["OpenAI"],
				},
				{
					model_id: "openai/gpt-coming-soon", name: "GPT Coming Soon", organisation_id: "openai",
					organisation_name: "OpenAI", gateway_status: "coming_soon",
				},
				{
					model_id: "openai/gpt-inactive", name: "GPT Inactive", organisation_id: "openai",
					organisation_name: "OpenAI", gateway_status: "not_active",
				},
			]), { status: 200 });
			if (url.includes("get_public_model_catalogue_rows")) return new Response(JSON.stringify([{
				model_id: "openai/gpt-test", name: "Gateway name", organisation_id: "openai", organisation_name: "OpenAI",
				gateway_status: "active", gateway_provider_count: 1, gateway_active_provider_count: 1,
				gateway_endpoints: ["responses"], gateway_input_modalities: ["text"], gateway_output_modalities: ["text"],
				gateway_features: ["tools"], gateway_provider_names: ["OpenAI"], gateway_active_provider_names: ["OpenAI"],
				gateway_provider_details: [{ id: "openai", name: "OpenAI", status: "active", is_active: true }],
				gateway_api_model_ids: ["openai/gpt-test"], context_lengths: [128000], supported_parameters: ["temperature"],
			}]), { status: 200 });
			if (url.includes("data_models")) return new Response(JSON.stringify([{
				model_id: "openai/gpt-test", name: "GPT Test", organisation_id: "openai", description: "Compact model",
				release_date: "2026-01-02", input_types: ["text"], output_types: ["text"], organisation: { name: "OpenAI", colour: "#fff" },
			}]), { status: 200 });
			if (url.includes("get_v2_provider_region_map")) return new Response(JSON.stringify([{ provider_slug: "openai", regions: ["US"] }]), { status: 200 });
			return new Response(JSON.stringify([]), { status: 200 });
		});
		vi.stubGlobal("fetch", fetchMock);

		const response = await app.request("https://phaseo.app/api/_web/models?shape=page&limit=2000", {}, env);
		expect(response.status).toBe(200);
		await expect(response.json()).resolves.toMatchObject({
			shape: "page", pricing_complete: true, total: 3,
			models: [
				{ model_id: "openai/gpt-test", name: "GPT Test", gateway_execution_regions: ["us"], gateway_tiers: ["standard"] },
				{ model_id: "openai/gpt-coming-soon", gateway_status: "coming_soon" },
				{ model_id: "openai/gpt-inactive", gateway_status: "not_active" },
			],
			facets: { statusCounts: { active: 1, coming_soon: 1, not_active: 1 } },
		});
		expect(fetchMock.mock.calls.some(([input]) => String(input).includes("get_public_read_snapshot"))).toBe(false);
		expect(fetchMock.mock.calls.some(([input]) => String(input).includes("get_public_models_page_payload"))).toBe(true);
		expect(fetchMock.mock.calls.some(([input]) => String(input).includes("get_v2_public_models_page_rows"))).toBe(false);
		expect(fetchMock.mock.calls.some(([input]) => String(input).includes("get_public_model_catalogue_rows"))).toBe(false);
	});

	it("uses the route-scoped V2 projection for explicit region and service-tier filters", async () => {
		const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
			const url = String(input);
			if (url.includes("get_public_models_page_payload")) {
				return new Response(JSON.stringify([{
					model_id: "openai/gpt-test", name: "GPT Test", organisation_id: "openai",
					organisation_name: "OpenAI", gateway_status: "active",
				}]), { status: 200 });
			}
			return new Response(JSON.stringify([]), { status: 200 });
		});
		vi.stubGlobal("fetch", fetchMock);

		const response = await app.request(
			"https://phaseo.app/api/_web/models?shape=page&projection=4&limit=2000&region=ca&service_tier=priority",
			{},
			env,
		);

		expect(response.status).toBe(200);
		const scopedCall = fetchMock.mock.calls.find(([input]) =>
			String(input).includes("get_public_models_page_payload")
		);
		expect(scopedCall).toBeDefined();
		expect(JSON.parse(String(scopedCall?.[1]?.body))).toMatchObject({
			p_region: "ca",
			p_service_tier: null,
		});
		expect(fetchMock.mock.calls.filter(([input]) => String(input).includes("get_public_models_page_payload"))).toHaveLength(1);
	});

	it("serves the V2 models page from the compact page projection", async () => {
		const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
			const url = String(input);
			if (url.includes("get_public_models_page_payload")) return new Response(JSON.stringify([{
				model_id: "openai/gpt-test", name: "GPT Test", organisation_id: "openai", organisation_name: "OpenAI",
				primary_date: "2026-01-02", gateway_status: "active",
				gateway_provider_count: 1, gateway_active_provider_count: 1, gateway_endpoints: ["responses"],
				gateway_input_modalities: ["text"], gateway_output_modalities: ["text"], gateway_features: ["tools"],
				gateway_tiers: ["standard"], gateway_execution_regions: ["us"], gateway_provider_names: ["OpenAI"],
				lowest_standard_input_price: 0.3, lowest_standard_input_price_unit: "billing unit",
				lowest_standard_output_price: 1.2, lowest_standard_output_price_unit: "billing unit",
				pricing_detail_rows: [
					{ meter_key: "input_text_tokens", price: 0.3, display_unit: "1M tokens", unit_quantity: 1_000_000 },
					{ meter_key: "output_text_tokens", price: 1.2, display_unit: "1M tokens", unit_quantity: 1_000_000 },
				],
			}]), { status: 200 });
			if (url.includes("v2_models")) return new Response(JSON.stringify([{ model_slug: "openai/gpt-test", name: "GPT Test", lab_slug: "openai", input_modalities: ["text"], output_modalities: ["text"], lab: { name: "OpenAI" } }]), { status: 200 });
			if (url.includes("v2_model_provider_routes")) return new Response(JSON.stringify([{ provider_slug: "openai", provider_model_slug: "gpt-test", model_slug: "openai/gpt-test", input_modalities: ["text"], output_modalities: ["text"], routing_enabled: true, status: "active", effective_from: null, effective_to: null }]), { status: 200 });
			if (url.includes("v2_request_facts")) return new Response(JSON.stringify([]), { status: 200 });
			return new Response(JSON.stringify([]), { status: 200 });
		});
		vi.stubGlobal("fetch", fetchMock);

		const response = await app.request(
			"https://phaseo.app/api/_web/models?catalogue_version=v2&shape=page&projection=6&limit=2000",
			{},
			env,
		);

		expect(response.status).toBe(200);
		expect(response.headers.get("cache-tag")).toContain("web-api-models-v2");
		expect(response.headers.get("cache-tag")).toContain("web-api-free-router-overview");
		await expect(response.json()).resolves.toMatchObject({
			catalogue_version: "v2",
			shape: "page",
			projection: 6,
			pricing_complete: true,
			total: 2,
			models: [
				{ model_id: "phaseo/free" },
				{
					model_id: "openai/gpt-test",
					lowest_standard_input_price_unit: "1M tokens",
					lowest_standard_output_price_unit: "1M tokens",
					pricing_detail_rows: [
						{ label: "Input Text Tokens", value: "$0.30 / 1M tokens" },
						{ label: "Output Text Tokens", value: "$1.20 / 1M tokens" },
					],
				},
			],
			facets: { statusCounts: { active: 2 } },
		});
		expect(fetchMock.mock.calls.some(([input]) => String(input).includes("get_public_read_snapshot"))).toBe(false);
		expect(fetchMock.mock.calls.some(([input]) => String(input).includes("data_models?"))).toBe(false);
		expect(fetchMock.mock.calls.some(([input]) => String(input).includes("get_public_models_page_payload"))).toBe(true);
	});

	it("serves compact table rows without loading the nested model catalogue", async () => {
		const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
			const url = String(input);
			if (url.includes("get_public_read_snapshot")) {
				const monitorRow = {
				model_id: "openai/gpt-test", api_model_id: "openai/gpt-test", model_name: "GPT Test",
				organisation_id: "openai", organisation_name: "OpenAI", provider_id: "openai", execution_regions: ["US"],
				api_provider_name: "OpenAI", capability_id: "responses", capability_status: "active",
				is_active_gateway: true, input_modalities: ["text"], output_modalities: ["text"],
				capability_params: { properties: { temperature: { type: "number" } } },
				input_price: 1, output_price: 2, context_length: 128000,
				provider_max_output_tokens: 4096, weekly_tokens_model: 100,
				weekly_tokens_model_provider: 250, model_release_date: "2026-01-02",
				};
				return new Response(JSON.stringify([
					{ ...monitorRow, provider_api_model_id: "provider-model-a" },
					{ ...monitorRow, provider_api_model_id: "provider-model-b", input_price: 0.5 },
				]), { status: 200 });
			}
			if (url.includes("get_v2_provider_region_map")) return new Response(JSON.stringify([
				{ provider_slug: "openai", regions: ["US"] },
			]), { status: 200 });
			if (url.includes("v2_providers?")) return new Response(JSON.stringify([
				{ provider_slug: "openai", status: "active" },
			]), { status: 200 });
			return new Response(JSON.stringify([]), { status: 200 });
		});
		vi.stubGlobal("fetch", fetchMock);

		const response = await app.request(
			"https://phaseo.app/api/_web/models?catalogue_version=v2&shape=table&projection=2&limit=10000",
			{},
			env,
		);

		expect(response.status).toBe(200);
		expect(response.headers.get("cache-tag")).toContain("web-api-models-v2");
		const payload = await response.json() as {
			models: Array<{ id: string; provider: Record<string, unknown> }>;
			[key: string]: unknown;
		};
		expect(payload).toMatchObject({
			catalogue_version: "v2",
			shape: "table",
			projection: 2,
			total: 2,
			models: [{
				id: "openai/gpt-test::openai::provider-model-a::responses",
				modelId: "openai/gpt-test",
				provider: { id: "openai", inputPrice: 1, outputPrice: 2, executionRegions: ["us"] },
				endpoint: "responses",
				popularityTokensWeek: 250,
			}, {
				id: "openai/gpt-test::openai::provider-model-b::responses",
				provider: { inputPrice: 0.5 },
			}],
			facets: {
				endpoints: ["responses"],
				modalities: ["text"],
				features: [],
				statuses: ["active"],
			},
		});
		expect(new Set(payload.models.map((model) => model.id)).size).toBe(2);
		expect(payload.models[0].provider).not.toHaveProperty("standardInputPrice");
		expect(fetchMock.mock.calls.some(([input]) => String(input).includes("v2_models?"))).toBe(false);
		expect(fetchMock.mock.calls.some(([input]) => String(input).includes("data_models?"))).toBe(false);

		const laterPageResponse = await app.request(
			"https://phaseo.app/api/_web/models?catalogue_version=v2&shape=table&projection=2&limit=10000&offset=20000",
			{},
			env,
		);
		expect(laterPageResponse.status).toBe(200);
		await expect(laterPageResponse.json()).resolves.toMatchObject({
			offset: 20_000,
			models: [],
		});
	});

	it("keeps free provider offers separate in the compact table projection", async () => {
		vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
			const url = String(input);
			if (url.includes("get_public_read_snapshot")) return new Response(JSON.stringify([{
				model_id: "poolside/laguna-s-2.1",
				api_model_id: "poolside/laguna-s-2.1:free",
				model_name: "Laguna S 2.1",
				organisation_id: "poolside",
				organisation_name: "Poolside",
				provider_id: "poolside",
				provider_api_model_id: "poolside:poolside/laguna-s-2.1:free",
				api_provider_name: "Poolside",
				capability_id: "text.generate",
				capability_status: "active",
				is_active_gateway: true,
				is_free_variant: true,
				input_modalities: ["text"],
				output_modalities: ["text"],
			}]), { status: 200 });
			if (url.includes("get_v2_provider_region_map")) return new Response(JSON.stringify([]), { status: 200 });
			if (url.includes("v2_providers?")) return new Response(JSON.stringify([
				{ provider_slug: "poolside", status: "active" },
			]), { status: 200 });
			return new Response(JSON.stringify([]), { status: 200 });
		}));

		const response = await app.request(
			"https://phaseo.app/api/_web/models?catalogue_version=v2&shape=table&projection=2&limit=10000",
			{},
			env,
		);

		expect(response.status).toBe(200);
		await expect(response.json()).resolves.toMatchObject({
			models: [{
				model: "Laguna S 2.1 (Free)",
				modelId: "poolside/laguna-s-2.1:free",
				tier: "free",
				provider: { inputPrice: 0, outputPrice: 0 },
			}],
		});
	});

	it("gives free table rows their base model's licence when they have none", async () => {
		const base = {
			model_name: "Laguna S 2.1", organisation_id: "poolside", organisation_name: "Poolside",
			provider_id: "poolside", api_provider_name: "Poolside", capability_id: "text.generate",
			capability_status: "active", is_active_gateway: true,
			input_modalities: ["text"], output_modalities: ["text"],
		};
		vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
			const url = String(input);
			if (url.includes("get_public_read_snapshot")) return new Response(JSON.stringify([
				{ ...base, model_id: "poolside/laguna-s-2.1:free", api_model_id: "poolside/laguna-s-2.1:free",
					provider_api_model_id: "poolside:laguna:free", is_free_variant: true, model_license: null },
				{ ...base, model_id: "poolside/laguna-s-2.1", api_model_id: "poolside/laguna-s-2.1",
					provider_api_model_id: "poolside:laguna", model_license: "Apache-2.0" },
			]), { status: 200 });
			if (url.includes("v2_providers?")) return new Response(JSON.stringify([
				{ provider_slug: "poolside", status: "active" },
			]), { status: 200 });
			return new Response(JSON.stringify([]), { status: 200 });
		}));

		const response = await app.request(
			"https://phaseo.app/api/_web/models?catalogue_version=v2&shape=table&projection=2&limit=10000",
			{},
			env,
		);

		const payload = await response.json() as { models: Array<{ modelId: string; license?: string }> };
		expect(Object.fromEntries(payload.models.map((model) => [model.modelId, model.license]))).toEqual({
			"poolside/laguna-s-2.1": "Apache 2.0",
			"poolside/laguna-s-2.1:free": "Apache 2.0",
		});
	});

	it("reports unlisted token prices as null and keeps per-unit charges in the table projection", async () => {
		const base = {
			organisation_id: "alibaba", organisation_name: "Alibaba", provider_id: "venice",
			api_provider_name: "Venice", capability_status: "active", is_active_gateway: true,
			input_modalities: ["text"], output_modalities: ["video"],
		};
		vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
			const url = String(input);
			if (url.includes("get_public_read_snapshot")) return new Response(JSON.stringify([
				{ ...base, model_id: "alibaba/happyhorse-1.0", api_model_id: "alibaba/happyhorse-1.0",
					model_name: "HappyHorse 1.0", provider_api_model_id: "venice:happyhorse",
					capability_id: "video.generate", input_price: null, output_price: null,
					standard_input_price: null, standard_output_price: null,
					from_price: 0.14, from_price_unit: "second" },
				{ ...base, model_id: "openai/gpt-image-test", api_model_id: "openai/gpt-image-test",
					model_name: "GPT Image Test", provider_api_model_id: "venice:gpt-image",
					capability_id: "image.generate", input_price: 5, output_price: null,
					standard_input_price: 5, standard_output_price: 40, standard_output_price_label: "Image Output",
					from_price: null, from_price_unit: null },
				{ ...base, model_id: "openai/embed-test", api_model_id: "openai/embed-test",
					model_name: "Embed Test", provider_api_model_id: "venice:embed",
					capability_id: "text.embed", input_price: 0.02, output_price: null,
					standard_input_price: 0.02, standard_output_price: null,
					from_price: 0.02, from_price_unit: "1M tokens" },
				{ ...base, model_id: "black-forest-labs/flux-at-cost", api_model_id: "black-forest-labs/flux-at-cost",
					model_name: "Flux At Cost", provider_api_model_id: "venice:flux-at-cost",
					capability_id: "image.generate", input_price: null, output_price: null,
					from_price: 1, from_price_unit: "usd" },
				{ ...base, model_id: "openai/listed-zero", api_model_id: "openai/listed-zero",
					model_name: "Listed Zero", provider_api_model_id: "venice:listed-zero",
					capability_id: "text.generate", input_price: 0, output_price: 0,
					from_price: 0, from_price_unit: "1M tokens" },
			]), { status: 200 });
			if (url.includes("get_v2_provider_region_map")) return new Response(JSON.stringify([]), { status: 200 });
			if (url.includes("v2_providers?")) return new Response(JSON.stringify([
				{ provider_slug: "venice", status: "active" },
			]), { status: 200 });
			return new Response(JSON.stringify([]), { status: 200 });
		}));

		const response = await app.request(
			"https://phaseo.app/api/_web/models?catalogue_version=v2&shape=table&projection=2&limit=10000",
			{},
			env,
		);

		expect(response.status).toBe(200);
		const payload = await response.json() as { models: Array<{ modelId: string; provider: Record<string, unknown> }> };
		const provider = (modelId: string) => payload.models.find((model) => model.modelId === modelId)?.provider;
		expect(provider("alibaba/happyhorse-1.0")).toMatchObject({
			inputPrice: null, outputPrice: null, usagePrice: 0.14, usageUnit: "second",
		});
		expect(provider("openai/gpt-image-test")).toMatchObject({ inputPrice: 5, outputPrice: 40 });
		expect(provider("openai/gpt-image-test")).not.toHaveProperty("usagePrice");
		expect(provider("openai/embed-test")).toMatchObject({ inputPrice: 0.02, outputPrice: null });
		expect(provider("openai/embed-test")).not.toHaveProperty("usagePrice");
		expect(provider("black-forest-labs/flux-at-cost")).toMatchObject({ inputPrice: null, outputPrice: null });
		expect(provider("black-forest-labs/flux-at-cost")).not.toHaveProperty("usagePrice");
		expect(provider("openai/listed-zero")).toMatchObject({ inputPrice: 0, outputPrice: 0 });
	});

	it("does not fall back to the V1 catalogue when the complete V2 page RPC is unavailable", async () => {
		const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
			const url = String(input);
			if (url.includes("get_public_models_page_payload")) {
				return new Response(JSON.stringify({ code: "PGRST202", message: "Could not find the function public.get_public_models_page_payload" }), { status: 404 });
			}
			if (url.includes("get_public_model_catalogue_rows")) return new Response(JSON.stringify([{
				model_id: "openai/gpt-test", name: "GPT Test", organisation_id: "openai", gateway_status: "inactive",
				gateway_provider_details: [], gateway_api_model_ids: ["openai/gpt-test"], gateway_features: [],
			}]), { status: 200 });
			if (url.includes("data_models")) return new Response(JSON.stringify([{
				model_id: "openai/gpt-test", name: "GPT Test", organisation_id: "openai", input_types: ["text"], output_types: ["text"],
			}]), { status: 200 });
			if (url.includes("get_v2_provider_region_map")) return new Response(JSON.stringify([]), { status: 200 });
			return new Response(JSON.stringify([]), { status: 200 });
		});
		vi.stubGlobal("fetch", fetchMock);

		const response = await app.request("https://phaseo.app/api/_web/models?shape=page&projection=fallback-test", {}, env);
		expect(response.status).toBe(503);
		await expect(response.json()).resolves.toEqual({ error: "models_unavailable" });
		expect(fetchMock.mock.calls.some(([input]) => String(input).includes("get_public_model_catalogue_rows"))).toBe(false);
	});

	it("supports the parallel V2 catalogue and rejects unknown versions", async () => {
		const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
			const url = String(input);
			if (url.includes("get_public_read_snapshot")) {
				return new Response(JSON.stringify([]), { status: 200 });
			}
			return new Response(
				JSON.stringify([
					{
						model_slug: "openai/gpt-test",
						name: "GPT Test",
						lab_slug: "openai",
					},
				]),
				{ status: 200, headers: { "content-range": "0-0/1" } },
			);
		});
		vi.stubGlobal("fetch", fetchMock);

		const [v2, invalid] = await Promise.all([
			app.request("https://phaseo.app/api/_web/models?catalogue_version=v2", {}, env),
			app.request("https://phaseo.app/api/_web/models?catalogue_version=v3", {}, env),
		]);

		expect(v2.status).toBe(200);
		expect(await v2.json()).toMatchObject({
			catalogue_version: "v2",
			total: 1,
		});
		expect(v2.headers.get("cache-tag")).toBe("web-api-models,web-api-gateway-models,web-api-models-v2");
		expect(fetchMock.mock.calls.some(([input]) => String(input).includes("v2_models"))).toBe(true);
		expect(fetchMock.mock.calls.some(([input]) => String(input).includes("status=neq.disabled"))).toBe(true);
		expect(invalid.status).toBe(400);
	});

	it("preserves provider execution regions in gateway monitor rows", async () => {
		vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
			const url = String(input);
			if (url.includes("get_public_read_snapshot")) {
				return new Response(
					JSON.stringify([
						{
							model_id: "openai/gpt-test",
							api_model_id: "gpt-test",
							execution_regions: ["US","eu"],
							provider_id: "openai",
							capability_id: "chat/completions",
							capability_status: "active",
							is_active_gateway: true,
						},
					]),
					{ status: 200 },
				);
			}
			if (url.includes("get_v2_provider_region_map")) {
				return new Response(
					JSON.stringify([
						{ provider_slug: "openai", regions: ["US", "eu"] },
					]),
					{ status: 200 },
				);
			}
			return new Response(
				JSON.stringify([{ model_id: "openai/gpt-test", name: "GPT Test" }]),
				{ status: 200, headers: { "content-range": "0-0/1" } },
			);
		}));

		const response = await app.request(
			"https://phaseo.app/api/_web/models?region-check=1",
			{},
			env,
		);

		expect(response.status).toBe(200);
		expect(await response.json()).toMatchObject({
			models: [
				{
					gateway_monitor_rows: [
						{ provider: { executionRegions: ["us", "eu"] } },
					],
				},
			],
		});
	});

	it("excludes external providers from models-page monitor rows", async () => {
		vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
			const url = String(input);
			if (url.includes("get_public_read_snapshot")) {
				return new Response(JSON.stringify([
					{
						model_id: "google/gemini-3.5-flash",
						api_model_id: "google/gemini-3.5-flash",
						provider_id: " OpenRouter ", provider_status: "external",
						capability_id: "text.generate",
						capability_status: "active",
						is_active_gateway: false,
					},
				]), { status: 200 });
			}
			if (url.includes("v2_providers")) {
				return new Response(JSON.stringify([
					{ provider_slug: "openrouter", status: "external" },
				]), { status: 200 });
			}
			if (url.includes("get_v2_provider_region_map")) {
				return new Response(JSON.stringify([]), { status: 200 });
			}
			return new Response(JSON.stringify([
				{ model_slug: "google/gemini-3.5-flash", name: "Gemini 3.5 Flash" },
			]), { status: 200, headers: { "content-range": "0-0/1" } });
		}));

		const response = await app.request(
			"https://phaseo.app/api/_web/models?catalogue_version=v2&external-status-check=1",
			{},
			env,
		);

		expect(response.status).toBe(200);
		expect(await response.json()).toMatchObject({
			models: [
				{
					model_id: "google/gemini-3.5-flash",
					gateway_monitor_rows: [],
				},
			],
		});
	});

	it("applies a distinct cache profile to the catalogue, benchmarks, and performance", async () => {
		vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
			const url = String(input);
			if (url.includes("/rpc/get_v2_model_benchmarks")) {
				return new Response(JSON.stringify([{ result_id: "result-1", benchmark_id: "mmlu", score: "0.85", score_numeric: 0.85, is_self_reported: false, other_info: null, source_link: "https://example.com", result_rank: 2, benchmark_name: "MMLU", total_models: 50, ascending_order: true, benchmark_type: "percentage" }]), { status: 200 });
			}
			if (url.includes("/rpc/get_v2_model_performance_metrics")) {
				return new Response(JSON.stringify({ last_24h: { total_requests: 42 }, hourly_24h: [], provider_uptime_24h: [], provider_daily_7d: [] }), { status: 200 });
			}
			if (url.includes("benchmark_results")) {
				return new Response(JSON.stringify([{ model_id: "openai/gpt-test", benchmark_results: [{ id: "result-1", benchmark_id: "mmlu", score: "0.85", is_self_reported: false, other_info: null, source_link: "https://example.com", rank: 2, benchmark: { id: "mmlu", name: "MMLU", total_models: 50, ascending_order: true, type: "percentage" } }] }]), { status: 200 });
			}
			return new Response(JSON.stringify([{ model_id: "openai/gpt-test", name: "GPT Test" }]), {
				status: 200,
				headers: { "content-range": "0-0/1" },
			});
		}));

		const [catalogue, benchmarks, performance] = await Promise.all([
			app.request("https://phaseo.app/api/_web/models", {}, env),
			app.request("https://phaseo.app/api/_web/models/openai%2Fgpt-test/benchmarks", {}, env),
			app.request("https://phaseo.app/api/_web/models/openai%2Fgpt-test/performance", {}, env),
		]);

		expect(catalogue.status).toBe(200);
		expect(catalogue.headers.get("cloudflare-cdn-cache-control")).toBe("public, max-age=300");
		expect(catalogue.headers.get("cache-control")).toBe("public, max-age=0");
		expect(catalogue.headers.get("cache-tag")).toBe("web-api-models,web-api-gateway-models,web-api-models-v2");
		expect(benchmarks.status).toBe(200);
		expect(benchmarks.headers.get("cloudflare-cdn-cache-control")).toBe("public, max-age=21600, stale-while-revalidate=64800, stale-if-error=86400");
		expect(benchmarks.headers.get("cache-control")).toBe("public, max-age=0");
		expect(benchmarks.headers.get("cache-tag")).toContain("web-api-model-info-openai2Fgpt-test");
		await expect(benchmarks.json()).resolves.toMatchObject({ highlights: [{ benchmarkId: "mmlu", score: 85, scoreDisplay: "85%", rank: 2 }] });
		expect(performance.status).toBe(200);
		expect(performance.headers.get("cloudflare-cdn-cache-control")).toBe("public, max-age=900, stale-while-revalidate=900, stale-if-error=3600");
		expect(performance.headers.get("cache-control")).toBe("public, max-age=0");
		expect(performance.headers.get("cache-tag")).toContain("web-api-model-telemetry-openai2Fgpt-test");
	});

	it("never scales synced leaderboard percentages, which are stored in points", async () => {
		const row = (benchmark_id: string, score: number, source_id: string | null) => ({ result_id: `result-${benchmark_id}`, benchmark_id, score: String(score), score_numeric: score, is_self_reported: false, other_info: null, source_link: null, result_rank: 1, benchmark_name: benchmark_id, total_models: 10, ascending_order: true, benchmark_type: "percentage", source_id });
		vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
			if (String(input).includes("/rpc/get_v2_model_benchmarks")) {
				return new Response(JSON.stringify([row("arc-a", 0.21, "arc-prize"), row("arc-b", 0.76, "arc-prize"), row("arc-c", 1, "arc-prize"), row("arc-d", 57, "arc-prize"), row("legacy", 0.76, null)]), { status: 200 });
			}
			return new Response(JSON.stringify([]), { status: 200 });
		}));

		const response = await app.request("https://phaseo.app/api/_web/models/openai%2Fgpt-test/benchmarks", {}, env);
		const body = await response.json() as { results: Array<{ source_id: string | null }>; highlights: Array<{ benchmarkId: string; score: number; scoreDisplay: string }> };
		expect(body.results[0].source_id).toBe("arc-prize");
		expect(Object.fromEntries(body.highlights.map((item) => [item.benchmarkId, [item.score, item.scoreDisplay]]))).toEqual({
			"arc-a": [0.21, "0.21%"], "arc-b": [0.76, "0.76%"], "arc-c": [1, "1%"], "arc-d": [57, "57%"], legacy: [76, "76%"],
		});
	});

	it("keeps the model page healthy when the optional performance rollup fails", async () => {
		vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
			const url = String(input);
			if (url.includes("/rpc/get_v2_model_performance_metrics")) {
				return new Response(JSON.stringify({ code: "57014", message: "canceling statement due to statement timeout" }), { status: 503 });
			}
			return new Response(JSON.stringify([]), { status: 200 });
		}));

		const response = await app.request(
			"https://phaseo.app/api/_web/models/openai%2Fgpt-test/performance",
			{},
			env,
		);

		expect(response.status).toBe(200);
		await expect(response.json()).resolves.toMatchObject({ modelId: "openai/gpt-test", metrics: null, performance: null });
	});

	it("returns the cost totals required to calculate effective pricing", async () => {
		vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
			const url = String(input);
			if (url.includes("/rpc/get_v2_model_effective_pricing_daily")) {
				return new Response(JSON.stringify([{
					day_bucket: "2026-09-11",
					provider_id: "deepinfra",
					pricing_plan: "standard",
					input_tokens: 1_195,
					output_tokens: 104,
					cached_read_tokens: 476,
					cached_write_tokens: 0,
					input_cost_nanos: 2_500,
					output_cost_nanos: 8_000,
					total_cost_nanos: 10_500,
				}]), { status: 200 });
			}
			return new Response(JSON.stringify([]), { status: 200 });
		}));

		const response = await app.request(
			"https://phaseo.app/api/_web/models/deepseek%2Fdeepseek-v4.1-flash/effective-pricing-daily?days=30",
			{},
			env,
		);

		expect(response.status).toBe(200);
		await expect(response.json()).resolves.toEqual({ rows: [{
			dayBucket: "2026-09-11",
			providerId: "deepinfra",
			pricingPlan: "standard",
			inputTokens: 1_195,
			outputTokens: 104,
			cachedReadTokens: 476,
			cachedWriteTokens: 0,
			inputCostNanos: 2_500,
			outputCostNanos: 8_000,
			totalCostNanos: 10_500,
		}] });
	});

	const stubLowVolumePerformance = () => {
		const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
			const url = String(input);
			if (url.includes("/rpc/get_v2_model_quality_hourly_v1")) {
				return new Response(JSON.stringify([{
					bucket: "2026-08-27T09:00:00Z",
					requests: 1,
					tool_call_responses: 1,
					tool_call_errors: 1,
					tool_invalid_json_errors: 1,
					tool_schema_mismatch_errors: 0,
					tool_unknown_name_errors: 0,
					structured_output_responses: 1,
					structured_output_errors: 0,
					structured_invalid_json_errors: 0,
					structured_schema_mismatch_errors: 0,
					structured_missing_output_errors: 0,
					cache_read_pct: 60,
				}, {
					bucket: "2026-08-27T10:00:00Z",
					requests: 2,
					tool_call_responses: 0,
					tool_call_errors: 0,
					structured_output_responses: 0,
					structured_output_errors: 0,
					cache_read_pct: null,
				}]), { status: 200 });
			}
			if (url.includes("/rpc/get_v2_model_provider_health_metrics")) {
				return new Response(JSON.stringify([{
					provider_id: "test-provider",
					provider_name: "Test Provider",
					health_requests: 1,
					uptime_pct: 100,
					percentile_latency_ms: 240,
					percentile_throughput: 18.5,
					buckets: [{
						start: "2026-08-27T09:00:00Z",
						end: "2026-08-27T10:00:00Z",
						requests: 1,
						health_requests: 1,
						health_success_requests: 1,
						uptime_pct: 100,
					}],
				}]), { status: 200 });
			}
			if (url.includes("/rpc/get_v2_model_provider_30m_performance_v1")) {
				return new Response(JSON.stringify([{
					bucket: "2026-08-27T09:00:00Z",
					provider_id: "test-provider",
					provider_name: "Test Provider",
					requests: 1,
					gateway_ttft_ms: 240,
					gateway_e2e_ms: 680,
					effective_throughput_tps: 18.5,
					tool_call_requests: 1,
					tool_call_errors: 1,
					structured_output_requests: 1,
					structured_output_errors: 0,
					cache_telemetry_requests: 20,
					cache_hit_requests: 12,
				}]), { status: 200 });
			}
			if (url.includes("/rpc/get_v2_model_performance_metrics")) {
				return new Response(JSON.stringify({
					last_24h: {
						total_requests: 1,
						successful_requests: 1,
						uptime_pct: 100,
						avg_latency_ms: 240,
						avg_throughput: 18.5,
					},
					hourly_24h: [{
						bucket: "2026-08-27T09:00:00Z",
						requests: 1,
						success_pct: 100,
						avg_latency_ms: 240,
						gateway_e2e_ms: 680,
						avg_throughput: 18.5,
					}],
					provider_uptime_24h: [],
					provider_daily_7d: [],
				}), { status: 200 });
			}
			return new Response(JSON.stringify([]), { status: 200 });
		});
		vi.stubGlobal("fetch", fetchMock);
		return fetchMock;
	};

	it("publishes one-request performance, quality, and cache series when no filter is applied", async () => {
		stubLowVolumePerformance();

		const response = await app.request(
			"https://phaseo.app/api/_web/models/test%2Flow-volume/performance?range=1",
			{},
			env,
		);
		const payload = await response.json() as any;

		expect(response.status).toBe(200);
		expect(payload.minimumSampleSize).toBe(1);
		expect(payload.metrics.rangeDays).toBe(1);
		expect(payload.metrics.summary).toMatchObject({ totalRequests: 1, successfulRequests: 1, avgLatencyMs: 240 });
		expect(payload.metrics.hourly).toEqual([expect.objectContaining({ bucket: "2026-08-27T09:00:00Z", requests: 1 })]);
		expect(payload.metrics.successSeries).toEqual([
			expect.objectContaining({ bucket: "2026-08-27T09:00:00Z", overallSuccessPct: 100, requests: 1 }),
		]);
		expect(payload.metrics.successSeries[0]).not.toHaveProperty("failedRequests");
		expect(payload.metrics.providerPerformance).toEqual([expect.objectContaining({ provider: "test-provider", requests: 1 })]);
		expect(payload.metrics.providerHourly7d).toEqual([
			expect.objectContaining({ provider: "test-provider", requests: 1, cacheTelemetryRequests: 20 }),
		]);
		expect(payload.metrics.qualitySeries).toEqual([
			expect.objectContaining({ bucket: "2026-08-27T09:00:00Z", toolCallErrorPct: 100, structuredOutputErrorPct: 0, cacheHitRatePct: 60 }),
		]);
	});

	it("keeps the cohort minimum when a location filter is applied", async () => {
		const fetchMock = stubLowVolumePerformance();

		const response = await app.request(
			"https://phaseo.app/api/_web/models/test%2Flow-volume/performance?range=1&colo=LHR",
			{},
			env,
		);
		const payload = await response.json() as any;

		expect(response.status).toBe(200);
		expect(fetchMock.mock.calls.some((call) => String(call[0]).includes("get_v2_model_provider_health_metrics"))).toBe(false);
		expect(payload.minimumSampleSize).toBe(20);
		expect(payload.metrics.summary).toMatchObject({ totalRequests: 0, successfulRequests: 0, avgLatencyMs: null });
		expect(payload.metrics.hourly).toEqual([]);
		expect(payload.metrics.successSeries).toEqual([]);
		expect(payload.metrics.providerPerformance).toEqual([]);
		expect(payload.metrics.providerHourly7d).toEqual([]);
		expect(payload.metrics.qualitySeries).toEqual([]);
	});

	it.each([
		["stream mode", "stream=stream"],
		["context size", "context=lte_4k"],
	])("keeps the cohort minimum when a %s filter is applied", async (_filter, query) => {
		stubLowVolumePerformance();

		const response = await app.request(
			`https://phaseo.app/api/_web/models/test%2Flow-volume/performance?range=1&${query}`,
			{},
			env,
		);
		const payload = await response.json() as any;

		expect(response.status).toBe(200);
		expect(payload.minimumSampleSize).toBe(20);
		expect(payload.metrics.hourly).toEqual([]);
		expect(payload.metrics.providerHourly7d).toEqual([]);
		expect(payload.metrics.qualitySeries).toEqual([]);
	});

	it("shows failed hours as uptime dips and leaves customer-caused errors out", async () => {
		vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
			const url = String(input);
			if (url.includes("/rpc/get_v2_model_provider_health_metrics")) {
				return new Response(JSON.stringify([{
					provider_id: "test-provider",
					provider_name: "Test Provider",
					requests: 9,
					health_requests: 4,
					health_success_requests: 3,
					uptime_pct: 75,
					buckets: [{
						start: "2026-08-27T09:00:00Z",
						end: "2026-08-27T10:00:00Z",
						requests: 4,
						health_requests: 4,
						health_success_requests: 3,
						uptime_pct: 75,
					}, {
						// Five bad requests from the customer: no request counts toward uptime.
						start: "2026-08-27T10:00:00Z",
						end: "2026-08-27T11:00:00Z",
						requests: 5,
						health_requests: 0,
						health_success_requests: 0,
						uptime_pct: null,
					}],
				}]), { status: 200 });
			}
			if (url.includes("/rpc/get_v2_model_performance_metrics")) {
				return new Response(JSON.stringify({
					last_24h: { total_requests: 9, successful_requests: 3 },
					hourly_24h: [
						{ bucket: "2026-08-27T09:00:00Z", requests: 4, success_pct: 75 },
						{ bucket: "2026-08-27T10:00:00Z", requests: 5, success_pct: 0 },
					],
					provider_uptime_24h: [],
					provider_daily_7d: [],
				}), { status: 200 });
			}
			return new Response(JSON.stringify([]), { status: 200 });
		}));

		const response = await app.request(
			"https://phaseo.app/api/_web/models/test%2Fmodel/performance",
			{},
			env,
		);
		const payload = await response.json() as any;

		expect(response.status).toBe(200);
		expect(payload.metrics.successSeries).toEqual([
			expect.objectContaining({ bucket: "2026-08-27T09:00:00Z", overallSuccessPct: 75, requests: 4 }),
			expect.objectContaining({ bucket: "2026-08-27T10:00:00Z", overallSuccessPct: null, requests: 0 }),
		]);
		// The rate is published; the failure count behind it is not.
		expect(JSON.stringify(payload.metrics.successSeries)).not.toMatch(/failedRequests/);
	});

	it("adds per-attempt reachability, capacity and call errors to the uptime series and providers", async () => {
		const attemptBucket = (start: string, counts: Record<string, number>) => ({
			start, end: "ignored", attempts: 0, eligible_attempts: 0, success_attempts: 0,
			reachability_failures: 0, capacity_failures: 0, call_error_failures: 0, customer_excluded: 0, phaseo_excluded: 0, ...counts,
		});
		vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
			const url = String(input);
			if (url.includes("/rpc/get_v2_model_provider_attempt_health")) {
				return new Response(JSON.stringify([
					// Failed over twice: those attempts count against this provider.
					{ provider_id: "flaky", service_tier: "standard", provider_name: "Flaky", attempts: 10, eligible_attempts: 9, success_attempts: 6,
						reachability_failures: 2, capacity_failures: 1, call_error_failures: 0, customer_excluded: 1, phaseo_excluded: 0,
						buckets: [attemptBucket("2026-08-27T09:00:00Z", { attempts: 10, eligible_attempts: 9, success_attempts: 6, reachability_failures: 2, capacity_failures: 1, customer_excluded: 1 })] },
					{ provider_id: "flaky", service_tier: "priority", provider_name: "Flaky", attempts: 1, eligible_attempts: 1, success_attempts: 0,
						reachability_failures: 0, capacity_failures: 0, call_error_failures: 1, customer_excluded: 0, phaseo_excluded: 0,
						buckets: [attemptBucket("2026-08-27T09:00:00Z", { attempts: 1, eligible_attempts: 1, call_error_failures: 1 })] },
					{ provider_id: "steady", service_tier: "standard", provider_name: "Steady", attempts: 10, eligible_attempts: 10, success_attempts: 10,
						reachability_failures: 0, capacity_failures: 0, call_error_failures: 0, customer_excluded: 0, phaseo_excluded: 3,
						buckets: [attemptBucket("2026-08-27T09:00:00Z", { attempts: 13, eligible_attempts: 10, success_attempts: 10, phaseo_excluded: 3 })] },
				]), { status: 200 });
			}
			if (url.includes("/rpc/get_v2_model_provider_health_metrics")) {
				return new Response(JSON.stringify([{
					provider_id: "steady", provider_name: "Steady", requests: 10, health_requests: 10, health_success_requests: 10, uptime_pct: 100,
					buckets: [{ start: "2026-08-27T09:00:00Z", end: "2026-08-27T10:00:00Z", requests: 10, health_requests: 10, health_success_requests: 10, uptime_pct: 100 }],
				}]), { status: 200 });
			}
			if (url.includes("/rpc/get_v2_model_performance_metrics")) {
				return new Response(JSON.stringify({
					last_24h: { total_requests: 10, successful_requests: 10 },
					hourly_24h: [
						{ bucket: "2026-08-27T09:00:00Z", requests: 10, success_pct: 100 },
						{ bucket: "2026-08-27T10:00:00Z", requests: 2, success_pct: 0 },
					],
					provider_uptime_24h: [],
					provider_daily_7d: [],
				}), { status: 200 });
			}
			return new Response(JSON.stringify([]), { status: 200 });
		}));

		const response = await app.request("https://phaseo.app/api/_web/models/test%2Fmodel/performance", {}, env);
		const payload = await response.json() as any;

		expect(response.status).toBe(200);
		// 20 eligible attempts across providers: 2 couldn't reach the provider (18 of 20
		// reachable), 1 of those 18 was turned away for capacity, and 1 of the 17
		// accepted failed afterwards. Each rate is of the step before it.
		expect(payload.metrics.successSeries[0]).toMatchObject({
			bucket: "2026-08-27T09:00:00Z",
			overallSuccessPct: 100,
			reachabilityPct: 90,
			capacityPct: 94.44,
			callErrorPct: 94.12,
		});
		// An hour with no attempts has no rates; the chart shows it as 100%.
		expect(payload.metrics.successSeries[1]).toMatchObject({ reachabilityPct: null, capacityPct: null, callErrorPct: null });
		// The chart's 24 hours as shares of all their attempts (the tooltips use these),
		// not an average of hourly rates that the idle hour would dilute.
		expect(payload.metrics.attemptHealth24h).toEqual({ reachabilityPct: 90, capacityPct: 94.44, callErrorPct: 94.12, uptimePct: expect.any(Number) });
		expect(payload.metrics.providerPerformance).toEqual([
			expect.objectContaining({
				provider: "steady",
				attemptHealth: { reachabilityPct: 100, capacityPct: 100, callErrorPct: 100, uptimePct: 100 },
			}),
		]);
		expect(JSON.stringify(payload)).not.toMatch(/customer_excluded|phaseo_excluded|customerExcluded|phaseoExcluded/);
		// Rates only: attempt and failure counts reveal traffic volume.
		expect(JSON.stringify(payload)).not.toMatch(/eligibleAttempts|successAttempts|reachabilityFailures|capacityFailures|callErrorFailures|"attempts"/);
		expect(JSON.stringify(payload.metrics.successSeries)).not.toMatch(/failedRequests/);
	});

	it("keeps request-level uptime when the attempt health RPC is not deployed", async () => {
		vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
			const url = String(input);
			if (url.includes("/rpc/get_v2_model_provider_attempt_health")) {
				return new Response(JSON.stringify({ code: "PGRST202", message: "Could not find the function public.get_v2_model_provider_attempt_health" }), { status: 404 });
			}
			if (url.includes("/rpc/get_v2_model_performance_metrics")) {
				return new Response(JSON.stringify({
					last_24h: { total_requests: 4, successful_requests: 4 },
					hourly_24h: [{ bucket: "2026-08-27T09:00:00Z", requests: 4, success_pct: 100 }],
					provider_uptime_24h: [],
					provider_daily_7d: [],
				}), { status: 200 });
			}
			return new Response(JSON.stringify([]), { status: 200 });
		}));
		const response = await app.request("https://phaseo.app/api/_web/models/test%2Fmodel/performance", {}, env);
		const payload = await response.json() as any;
		expect(response.status).toBe(200);
		expect(payload.metrics.successSeries).toEqual([
			expect.objectContaining({ bucket: "2026-08-27T09:00:00Z", overallSuccessPct: 100, requests: 4 }),
		]);
		expect(payload.metrics.successSeries[0]).not.toHaveProperty("reachabilityPct");
		expect(payload.metrics).not.toHaveProperty("attemptHealth24h");
	});

	it("never exposes a synthetic unknown provider in performance data", async () => {
		vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
			const url = String(input);
			if (url.includes("/v2_providers?")) {
				return new Response(JSON.stringify([
					{ provider_slug: "poolside", metadata: { colour: "#12AB78" } },
				]), { status: 200 });
			}
			if (url.includes("/rpc/get_v2_model_provider_hourly_performance_v2")) {
				return new Response(JSON.stringify([
					{ bucket: "2026-07-23T12:00:00Z", provider_id: "poolside", provider_name: "Poolside", requests: 20, cache_telemetry_requests: 19, cached_input_pct: 80 },
					{ bucket: "2026-07-23T12:00:00Z", provider_id: "unknown", provider_name: "unknown", requests: 1 },
				]), { status: 200 });
			}
			if (url.includes("/rpc/get_v2_model_cached_input_metrics")) {
				return new Response(JSON.stringify({
					hourly_24h: [],
					provider_daily_7d: [
						{ day: "2026-07-23", provider: "poolside", cached_input_pct: 62.5, cached_input_tokens: 625, effective_input_tokens: 1000, telemetry_requests: 20 },
					],
				}), { status: 200 });
			}
			if (url.includes("/rpc/get_v2_model_performance_metrics")) {
				return new Response(JSON.stringify({
					last_24h: { total_requests: 21, successful_requests: 20 },
					hourly_24h: [],
					provider_uptime_24h: [
						{ provider: "poolside", provider_name: "Poolside", requests: 20 },
						{ provider: "unknown", provider_name: "unknown", requests: 1 },
					],
					provider_daily_7d: [
						{ day: "2026-07-23", provider: "poolside", provider_name: "Poolside", requests: 20, avg_latency_ms: 230, gateway_e2e_ms: 760 },
						{ day: "2026-07-23", provider: "unknown", provider_name: "unknown", requests: 1 },
					],
				}), { status: 200 });
			}
			if (url.includes("/rpc/get_v2_model_provider_health_metrics")) {
				return new Response(JSON.stringify([]), { status: 200 });
			}
			if (url.includes("/rpc/get_v2_model_provider_percentile_series_v2")) {
				return new Response(JSON.stringify([50, 75, 90, 95, 99].map((percentile) => ({
					usage_day: "2026-07-23",
					provider_id: "poolside",
					provider_name: "Poolside",
					requests: 20,
					percentile,
					gateway_ttft_ms: percentile === 95 ? 900 : 230,
					provider_duration_ms: percentile === 95 ? 1200 : 500,
					effective_throughput_tps: percentile === 95 ? 13.4 : 8.5,
					output_speed_tps: percentile === 95 ? 15.2 : 9.1,
					phaseo_overhead_ms: percentile === 95 ? 45 : 20,
					tpot_ms: percentile === 95 ? 65 : 110,
					itl_ms: percentile === 95 ? 65 : 110,
					cached_input_pct: percentile === 95 ? 88.5 : 62.5,
				}))), { status: 200 });
			}
			return new Response(JSON.stringify([]), { status: 200 });
		}));

		const response = await app.request(
			"https://phaseo.app/api/_web/models/poolside%2Flaguna-s-2.1/performance",
			{},
			env,
		);
		const payload = await response.json() as any;

		expect(response.status).toBe(200);
		expect(payload.performance.provider_uptime_24h).toEqual([
			expect.objectContaining({ provider: "poolside" }),
		]);
		expect(payload.performance.provider_daily_7d).toEqual([
			expect.objectContaining({ provider: "poolside" }),
		]);
		expect(payload.metrics.providerPerformance).toEqual([
			expect.objectContaining({ provider: "poolside", providerColor: "#12AB78" }),
		]);
		expect(payload.metrics.providerDaily7d).toEqual([
			expect.objectContaining({
			provider: "poolside",
			providerColor: "#12AB78",
			avgLatencyMs: 230,
			avgEndToEndMs: 760,
			cachedInputPct: 62.5,
			cachedInputTokens: 625,
			effectiveInputTokens: 1000,
			cacheTelemetryRequests: 20,
			requests: 20,
		}),
		]);
		expect(payload.metrics.providerHourly7d).toEqual([
			expect.objectContaining({ provider: "poolside", requests: 20, cachedInputPct: 80, cacheTelemetryRequests: 19 }),
		]);
		expect(payload.metrics.providerPercentileDaily7d).toHaveLength(5);
		expect(payload.metrics.providerPercentileDaily7d).toContainEqual(
			expect.objectContaining({
				provider: "poolside",
				providerColor: "#12AB78",
				percentile: 95,
				avgLatencyMs: 900,
				avgGenerationMs: 1200,
				avgThroughput: 13.4,
				cachedInputPct: 88.5,
			}),
		);
		expect(JSON.stringify(payload)).not.toContain('"unknown"');
	});

	it("does not request single-provider percentiles when seven-day traffic has multiple providers", async () => {
		let percentileRpcCalls = 0;
		vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
			const url = String(input);
			if (url.includes("/rpc/get_v2_model_performance_metrics")) {
				return new Response(JSON.stringify({
					last_24h: { total_requests: 12, successful_requests: 11 },
					hourly_24h: [],
					provider_uptime_24h: [
						{ provider: "poolside", provider_name: "Poolside", requests: 11 },
					],
					provider_daily_7d: [
						{ day: "2026-07-23", provider: "poolside", provider_name: "Poolside", requests: 11 },
						{ day: "2026-07-20", provider: "openai", provider_name: "OpenAI", requests: 4 },
					],
				}), { status: 200 });
			}
			if (url.includes("/rpc/get_v2_model_provider_health_metrics")) {
				return new Response(JSON.stringify([]), { status: 200 });
			}
			if (url.includes("/rpc/get_v2_model_provider_percentile_series_v2")) {
				percentileRpcCalls += 1;
			}
			return new Response(JSON.stringify([]), { status: 200 });
		}));

		const response = await app.request(
			"https://phaseo.app/api/_web/models/test%2Fmodel/performance",
			{},
			env,
		);
		const payload = await response.json() as any;

		expect(response.status).toBe(200);
		expect(percentileRpcCalls).toBe(0);
		expect(payload.metrics.providerPercentileDaily7d).toEqual([]);
	});

	it("starts performance metrics while the provider visibility lookup is pending", async () => {
		let releaseLookup!: (response: Response) => void;
		const lookup = new Promise<Response>((resolve) => { releaseLookup = resolve; });
		let metricsStarted = false;
		vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
			const url = String(input);
			if (url.includes("v2_model_provider_routes") && url.includes("is_stealth")) return lookup;
			if (url.includes("/rpc/get_v2_model_performance_metrics")) {
				metricsStarted = true;
				return new Response(JSON.stringify({ last_24h: { total_requests: 42 }, hourly_24h: [], provider_uptime_24h: [], provider_daily_7d: [] }));
			}
			return new Response(JSON.stringify([]));
		}));
		const pending = app.request("https://phaseo.app/api/_web/models/test%2Fmodel/performance", {}, env);
		try {
			await vi.waitFor(() => expect(metricsStarted).toBe(true));
		} finally {
			releaseLookup(new Response(JSON.stringify([])));
		}
		expect((await pending).status).toBe(200);
	});

	it("does not replace a filtered cohort with all-traffic provider health", async () => {
		let healthCalls = 0;
		vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
			const url = String(input);
			if (url.includes("/rpc/get_v2_model_performance_metrics")) {
				return new Response(JSON.stringify({
					last_24h: { total_requests: 1, successful_requests: 1 },
					hourly_24h: [],
					provider_uptime_24h: [{ provider: "filtered", requests: 1 }],
					provider_daily_7d: [],
				}), { status: 200 });
			}
			if (url.includes("/rpc/get_v2_model_provider_health_metrics")) {
				healthCalls += 1;
				return new Response(JSON.stringify([
					{ provider_id: "all-traffic", health_requests: 100 },
				]), { status: 200 });
			}
			return new Response(JSON.stringify([]), { status: 200 });
		}));

		const response = await app.request(
			"https://phaseo.app/api/_web/models/test%2Fmodel/performance?stream=stream",
			{},
			env,
		);
		const payload = await response.json() as any;

		expect(response.status).toBe(200);
		expect(healthCalls).toBe(0);
		expect(payload.performance.provider_uptime_24h).toEqual([
			expect.objectContaining({ provider: "filtered" }),
		]);
		expect(payload.performance.provider_uptime_24h).not.toContainEqual(
			expect.objectContaining({ provider: "all-traffic" }),
		);
	});

	it("returns compact gateway availability without loading full metadata", async () => {
		const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
			const url = String(input);
			if (!url.includes("get_v2_model_availability")) return new Response(JSON.stringify([]), { status: 200 });
			return new Response(JSON.stringify({ is_gateway_active: true, active_provider_count: 1 }), { status: 200 });
		});
		vi.stubGlobal("fetch", fetchMock);

		const response = await app.request("https://phaseo.app/api/_web/models/openai%2Fgpt-test/availability", {}, env);
		expect(response.status).toBe(200);
		await expect(response.json()).resolves.toEqual({
			availability: { isGatewayActive: true, activeProviderCount: 1 },
		});
		expect(fetchMock.mock.calls.some(([input]) => String(input).includes("get_v2_model_availability"))).toBe(true);
	});

	it("includes default and standard gateway routes without promoting batch-only offers", async () => {
		const tiers: unknown[] = [];
		vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
			if (!String(input).includes("/rpc/get_v2_model_pricing")) return Response.json([]);
			tiers.push(JSON.parse(String(init?.body)).p_service_tier);
			return Response.json(["standard", "default", "batch"].map((id) => ({
				provider: { api_provider_id: id, status: "active" },
				provider_models: [{
					id, api_provider_id: id, model_id: "thenlper/gte-base", endpoint: "text.embed",
					service_tier: id, is_active_gateway: true,
				}],
			})));
		}));
		const response = await app.request("https://phaseo.app/api/_web/models/thenlper%2Fgte-base/gateway-metadata-source", {}, env);
		expect(tiers).toEqual([null]);
		await expect(response.json()).resolves.toMatchObject({
			source: { providerModels: [{ provider_id: "standard" }, { provider_id: "default" }] },
		});
	});

	it.each([
		["standard", false], ["default", false], ["standard", true], ["default", true],
	] as const)("keeps the active %s route and parameters (stealth group %s)", async (activeTier, stealth) => {
		vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
			if (!String(input).includes("/rpc/get_v2_model_pricing")) return Response.json([]);
			const tier = JSON.parse(String(init?.body)).p_service_tier;
			if (stealth && tier === null) return Response.json([{ provider: { api_provider_id: "stealth" }, provider_models: [] }]);
			const tiers = tier === null ? ["default", "standard"] : [tier];
			return Response.json([{
				provider: { api_provider_id: "test", status: "active" },
				provider_models: tiers.map((name) => ({
					id: "test:lab/model", api_provider_id: "test", model_id: "lab/model", endpoint: "text.embed",
					service_tier: name, is_active_gateway: name === activeTier, execution_region: name === activeTier ? "us" : null,
					params: name === activeTier ? { input: true } : {},
				})),
			}]);
		}));
		const response = await app.request("https://phaseo.app/api/_web/models/lab%2Fmodel/gateway-metadata-source", {}, env);
		await expect(response.json()).resolves.toMatchObject({
			source: { providerModels: [{ is_active_gateway: true }], caps: [{ params: { input: true } }] },
		});
	});

	it("preserves each service tier availability without dropping alternate pricing plans", async () => {
		const fetchMock = vi.fn(async (
			input: RequestInfo | URL,
			_init?: RequestInit,
		) => {
			if (String(input).includes("/rpc/get_v2_model_pricing")) {
				return new Response(JSON.stringify([{
					provider: {
						api_provider_id: "openai",
						status: "active",
						routing_status: "active",
					},
					provider_models: [{
						id: "openai:openai/gpt-5.6-sol",
						endpoint: "text.generate",
						service_tier: "standard",
						is_active_gateway: true,
						routing_status: "active",
						capability_status: "active",
					}, {
						id: "openai:openai/gpt-5.6-sol",
						endpoint: "text.generate",
						service_tier: "batch",
						is_active_gateway: false,
						routing_status: "active",
						capability_status: "active",
					}],
					pricing_rules: [
						{ id: "standard-price", rule_id: "standard-meter", pricing_plan: "standard", modality: "text", direction: "input", display_label: "Prompt tokens", display_unit: "1M tokens" },
						{ id: "batch-price", pricing_plan: "batch" },
					],
				}]), { status: 200 });
			}
			return new Response(JSON.stringify([]), { status: 200 });
		});
		vi.stubGlobal("fetch", fetchMock);

		const response = await app.request(
			"https://phaseo.app/api/_web/models/openai%2Fgpt-5.6-sol/pricing",
			{},
			env,
		);

		expect(response.status).toBe(200);
		expect(response.headers.get("cloudflare-cdn-cache-control")).toBe("public, max-age=300");
		await expect(response.json()).resolves.toMatchObject({
			providers: [{
				provider: { routing_status: "active" },
				provider_models: [{ is_active_gateway: true }, { is_active_gateway: false }],
				pricing_rules: [
					{ id: "standard-price", rule_id: "standard-meter", pricing_plan: "standard", modality: "text", direction: "input", display_label: "Prompt tokens", display_unit: "1M tokens" },
					{ id: "batch-price", pricing_plan: "batch" },
				],
			}],
		});
		const pricingCalls = fetchMock.mock.calls.filter(([input]) =>
			String(input).includes("/rpc/get_v2_model_pricing")
		);
		expect(pricingCalls.map((call) => JSON.parse(String(call[1]?.body)).p_service_tier))
			.toEqual([null]);
	});

	it("adds background windows to the provider table, never to headline prices", async () => {
		const windows = {
			status: "official",
			source_url: "https://developers.openai.com/api/docs/pricing",
			checked_at: "2026-12-10",
			windows: [{ window: "2h", standard_multiplier: 0.7 }, { window: "8h", standard_multiplier: 0.6 }],
		};
		const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
			const url = String(input);
			if (url.includes("/rpc/get_v2_model_pricing")) {
				return Response.json([{
					provider: { api_provider_id: "openai", status: "active" },
					provider_models: [
						{ id: "openai:openai/gpt-6.2-sol", api_provider_id: "openai", model_id: "openai/gpt-6.2-sol", endpoint: "text.generate", service_tier: "standard", is_active_gateway: true },
						{ id: "openai:openai/gpt-6.2-pro", api_provider_id: "openai", model_id: "openai/gpt-6.2-pro", endpoint: "text.generate", service_tier: "standard", is_active_gateway: true },
					],
					pricing_rules: [
						{ id: "sol-input", model_key: "openai:openai/gpt-6.2-sol:text.generate", pricing_plan: "standard", meter: "input_text_tokens", price_per_unit: 2, unit_size: 1_000_000 },
						{ id: "pro-input", model_key: "openai:openai/gpt-6.2-pro:text.generate", pricing_plan: "standard", meter: "input_text_tokens", price_per_unit: 20, unit_size: 1_000_000 },
					],
				}]);
			}
			if (url.includes("/v2_model_provider_routes")) {
				expect(url).toContain("is_stealth=eq.false");
				return Response.json([
					{ provider_model_id: "openai:openai/gpt-6.2-sol", windows },
					{ provider_model_id: "openai:openai/gpt-6.2-pro", windows: { status: "official", windows: [{ window: "2h", standard_multiplier: 1.5 }] } },
				]);
			}
			return Response.json([]);
		});
		vi.stubGlobal("fetch", fetchMock);

		const table = await app.request("https://phaseo.app/api/_web/models/openai%2Fgpt-6.2-sol/pricing?include_external=true", {}, env);
		expect(table.status).toBe(200);
		const body = await table.json() as { providers: Array<{ provider_models: Array<Record<string, unknown>>; pricing_rules: Array<Record<string, unknown>> }> };
		expect(body.providers[0]?.provider_models[0]?.background_completion_windows).toEqual(windows);
		// Malformed metadata is ignored.
		expect(body.providers[0]?.provider_models[1]).not.toHaveProperty("background_completion_windows");
		// No pricing rule is added: the web derives the window prices from Standard.
		expect(body.providers[0]?.pricing_rules.map((rule) => rule.id)).toEqual(["sol-input", "pro-input"]);

		const source = await app.request("https://phaseo.app/api/_web/models/openai%2Fgpt-6.2-sol/pricing?shape=source", {}, env);
		expect(JSON.stringify(await source.json())).not.toContain("background_completion_windows");
	});

	it("returns prices without windows when the window lookup is slow", async () => {
		vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
		try {
			vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
				const url = String(input);
				if (url.includes("/rpc/get_v2_model_pricing")) {
					return Response.json([{
						provider: { api_provider_id: "openai", status: "active" },
						provider_models: [{ id: "openai:openai/gpt-6.2-astra", api_provider_id: "openai", model_id: "openai/gpt-6.2-astra", endpoint: "text.generate", service_tier: "standard", is_active_gateway: true }],
						pricing_rules: [{ id: "astra-input", model_key: "openai:openai/gpt-6.2-astra:text.generate", pricing_plan: "standard", meter: "input_text_tokens", price_per_unit: 8, unit_size: 1_000_000 }],
					}]);
				}
				// The route metadata read never answers.
				if (url.includes("/v2_model_provider_routes")) return new Promise<Response>(() => {});
				return Response.json([]);
			}));

			const pending = app.request("https://phaseo.app/api/_web/models/openai%2Fgpt-6.2-astra/pricing", {}, env);
			await vi.advanceTimersByTimeAsync(BACKGROUND_WINDOWS_TIMEOUT_MS);
			const response = await pending;
			expect(response.status).toBe(200);
			const body = await response.json() as { providers: Array<{ provider_models: Array<Record<string, unknown>>; pricing_rules: Array<Record<string, unknown>> }> };
			expect(body.providers[0]?.pricing_rules.map((rule) => rule.id)).toEqual(["astra-input"]);
			expect(body.providers[0]?.provider_models[0]).not.toHaveProperty("background_completion_windows");
		} finally {
			vi.useRealTimers();
		}
	});

	it("lists external providers only for the provider table, never for headline prices", async () => {
		const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
			if (!String(input).includes("/rpc/get_v2_model_pricing")) return Response.json([]);
			const includeExternal = JSON.parse(String(init?.body)).p_include_external === true;
			return Response.json([
				{ provider: { api_provider_id: "z-ai", status: "active" }, provider_models: [{ is_active_gateway: true }], pricing_rules: [{ id: "z-ai-input" }] },
				...(includeExternal
					? [{ provider: { api_provider_id: "zenmux", status: "external" }, provider_models: [{ is_active_gateway: false }], pricing_rules: [{ id: "zenmux-input" }] }]
					: []),
			]);
		});
		vi.stubGlobal("fetch", fetchMock);
		const load = async (query: string) => {
			const response = await app.request(`https://phaseo.app/api/_web/models/z-ai%2Fglm-5.4-ext/pricing${query}`, {}, env);
			expect(response.status).toBe(200);
			return response.json() as Promise<{ providers?: Array<{ provider: { api_provider_id: string; status: string } }>; pricing_rules?: Array<{ id: string }> }>;
		};

		const table = await load("?include_external=true");
		expect(table.providers?.map((row) => [row.provider.api_provider_id, row.provider.status])).toEqual([
			["z-ai", "active"],
			["zenmux", "external"],
		]);
		expect((await load("")).providers?.map((row) => row.provider.api_provider_id)).toEqual(["z-ai"]);
		expect((await load("?shape=source&include_external=true")).pricing_rules?.map((rule) => rule.id)).toEqual(["z-ai-input"]);
	});

	it("shows an external listing as available there, without its data policy or regions", async () => {
		const policy = {
			data_policy_tier: "trains", prompt_training_policy: "may_train", zero_data_retention: false,
			residency_mode: "global", default_execution_regions: ["us"], privacy_policy_url: "https://example.com/privacy",
		};
		const route = { is_active_gateway: false, data_policy: { training: "may_train" }, execution_region: "us", data_region: "us", provider_model_slug: "m" };
		vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => String(input).includes("/rpc/get_v2_model_pricing")
			? Response.json([
				{ provider: { api_provider_id: "z-ai", status: "active", ...policy }, provider_models: [{ ...route, is_active_gateway: true }], pricing_rules: [] },
				{ provider: { api_provider_id: "zenmux", api_provider_name: "ZenMux", link: "https://zenmux.ai", status: "external", ...policy }, provider_models: [route], pricing_rules: [{ id: "zenmux-input" }] },
				{ provider: { api_provider_id: "routed", status: "external", ...policy }, provider_models: [{ ...route, is_active_gateway: true }], pricing_rules: [] },
			])
			: Response.json([])));

		const response = await app.request("https://phaseo.app/api/_web/models/z-ai%2Fglm-5.4-policy/pricing?include_external=true", {}, env);
		const { providers } = await response.json() as { providers: Array<{ provider: Record<string, unknown>; provider_models: Array<Record<string, unknown>>; pricing_rules: unknown[] }> };
		const [firstParty, listing, routed] = providers;

		expect(listing.provider).toEqual({ api_provider_id: "zenmux", api_provider_name: "ZenMux", link: "https://zenmux.ai", status: "external" });
		expect(listing.provider_models).toEqual([{ is_active_gateway: false, provider_model_slug: "m" }]);
		expect(listing.pricing_rules).toEqual([{ id: "zenmux-input" }]);
		// Phaseo routes to these, so their policy still describes where requests go.
		expect(firstParty.provider).toMatchObject(policy);
		expect(routed.provider).toMatchObject(policy);
		expect(routed.provider_models[0]).toMatchObject({ data_policy: { training: "may_train" }, execution_region: "us" });
	});

	it("includes stored parameters and training tokens for a limited-access model", async () => {
		vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
			const url = String(input);
			if (url.includes("/v2_models?")) return Response.json([{
				model_slug: "reflection/beam-501b-a23b", name: "Beam", lab_slug: "reflection",
				status: "draft", catalogue_status: "limited_access", hidden: false,
				input_modalities: ["text"], output_modalities: ["text"], metadata: { limits: { context: 262144 } },
			}]);
			if (url.includes("/v2_labs?")) return Response.json([{ lab_slug: "reflection", name: "Reflection", country_code: "xx" }]);
			if (url.includes("get_v2_model_identity")) return Response.json({ model_slug: "reflection/beam-501b-a23b", catalogue_status: "limited_access", license: "Apache 2.0 (planned)" });
			if (url.includes("/v2_model_details?")) return Response.json([
				{ detail_name: "parameter_count", detail_value: 501000000000 },
				{ detail_name: "active_parameter_count", detail_value: 23000000000 },
				{ detail_name: "training_tokens", detail_value: 23800000000000 },
			]);
			return Response.json([]);
		}));
		const response = await app.request("https://phaseo.app/api/_web/models/reflection%2Fbeam-501b-a23b", {}, env);
		expect(response.status).toBe(200);
		const payload = await response.json() as { model: { status: string; model_details: unknown[] } };
		expect(payload.model.status).toBe("Limited Access");
		expect(payload.model.model_details).toEqual(expect.arrayContaining([
			{ detail_name: "parameter_count", detail_value: 501000000000 },
			{ detail_name: "active_parameter_count", detail_value: 23000000000 },
			{ detail_name: "training_tokens", detail_value: 23800000000000 },
			{ detail_name: "license", detail_value: "Apache 2.0 (planned)" },
		]));
	});

	it("returns the overview shape used by the model page", async () => {
		vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
			const url = String(input);
			if (url.includes("/v2_models?")) return new Response(JSON.stringify([{
				model_slug: "openai/gpt-test", name: "GPT Test", description: null, lab_slug: "openai",
				status: "active", catalogue_status: "active", released_at: "2026-07-01T00:00:00Z",
				announced_at: null, input_modalities: ["text"], output_modalities: ["text"], metadata: {}, hidden: false,
			}]), { status: 200 });
			if (url.includes("/v2_labs?")) return new Response(JSON.stringify([{ lab_slug: "openai", name: "OpenAI", country_code: "US" }]), { status: 200 });
			if (url.includes("get_v2_model_identity")) return new Response(JSON.stringify({ model_slug: "openai/gpt-test", license: "MIT", license_url: null, limits: { context: 128000 } }), { status: 200 });
			if (url.includes("get_v2_model_aliases")) return new Response(JSON.stringify([]), { status: 200 });
			if (url.includes("get_v2_model_variants")) return new Response(JSON.stringify([
				{ model_id: "openai/gpt-test", name: "GPT Test", variant_kind: "standard" },
				{ model_id: "openai/gpt-test:free", name: "GPT Test (Free)", variant_kind: "free" },
			]), { status: 200 });
			return new Response(JSON.stringify([]), { status: 200 });
		}));

		const response = await app.request(
			"https://phaseo.app/api/_web/models/openai%2Fgpt-test",
			{},
			env,
		);

		expect(response.status).toBe(200);
		expect(response.headers.get("cache-tag")).toContain("web-api-model-details");
		expect(response.headers.get("cloudflare-cdn-cache-control")).toBe("public, max-age=300");
		expect(response.headers.get("cache-tag")).toContain("web-api-model-openai2Fgpt-test");
		await expect(response.json()).resolves.toMatchObject({
			model: {
				model_id: "openai/gpt-test",
				license: "MIT",
				model_details: [
					{ detail_name: "license", detail_value: "MIT" },
				],
				variants: [
					{ model_id: "openai/gpt-test", name: "GPT Test", variant_kind: "standard" },
					{ model_id: "openai/gpt-test:free", name: "GPT Test (Free)", variant_kind: "free" },
				],
			},
		});
	});

	it("renders the overview when optional enrichments are unavailable", async () => {
		vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
			const url = String(input);
			if (url.includes("/v2_models?")) return new Response(JSON.stringify([{
				model_slug: "openai/gpt-test", name: "GPT Test", description: null, lab_slug: "openai",
				status: "active", catalogue_status: "active", released_at: "2026-07-01T00:00:00Z",
				announced_at: null, input_modalities: ["text"], output_modalities: ["text"], metadata: {}, hidden: false,
			}]), { status: 200 });
			if (url.includes("/v2_labs?")) return new Response(JSON.stringify([{ lab_slug: "openai", name: "OpenAI", country_code: "US" }]), { status: 200 });
			if (url.includes("get_v2_model_identity")) return new Response(JSON.stringify({ error: "identity temporarily unavailable" }), { status: 503 });
			if (url.includes("get_v2_model_aliases")) return new Response(JSON.stringify({ error: "aliases temporarily unavailable" }), { status: 503 });
			if (url.includes("get_v2_model_variants")) return new Response(JSON.stringify({ error: "variants temporarily unavailable" }), { status: 503 });
			return new Response(JSON.stringify([]), { status: 200 });
		}));

		const response = await app.request(
			"https://phaseo.app/api/_web/models/openai%2Fgpt-test",
			{},
			env,
		);

		expect(response.status).toBe(200);
		await expect(response.json()).resolves.toMatchObject({
			model: {
				model_id: "openai/gpt-test",
				name: "GPT Test",
				organisation_id: "openai",
				aliases: [],
				variants: [],
			},
		});
	});

	it.each(["/rpc/v2_model_has_routable_route", "/v2_model_provider_routes?"])(
		"returns 503 for model and header when %s fails",
		async (failedLookup) => {
			vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
				const url = String(input);
				if (url.includes(failedLookup)) return Response.json({ message: "statement timeout" }, { status: 500 });
				if (url.includes("/v2_models?")) return Response.json([{
					model_slug: "lab/test", lab_slug: "lab", catalogue_status: "available",
				}]);
				if (url.includes("/rpc/v2_model_has_routable_route")) return Response.json(false);
				return Response.json([]);
			}));
			for (const suffix of ["", "/header"]) {
				const response = await app.request("https://phaseo.app/api/_web/models/lab%2Ftest" + suffix, {}, env);
				expect(response.status).toBe(503);
				expect(response.headers.get("cloudflare-cdn-cache-control")).toBeNull();
			}
		},
	);

	it.each([
		[false, true, "coming_soon", "Available"],
		[true, false, "active", "Retired"],
		[false, false, "not_active", "Retired"],
		[true, false, "active", "Deprecated"],
		[true, true, "active", "Available"],
		[false, false, "not_active", "Available"],
	] as const)("reports live %s, planned %s as %s for %s models", async (live, planned, expected, lifecycle) => {
		const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
			const url = String(input);
			if (url.includes("/rpc/v2_model_has_routable_route")) return Response.json(live);
			if (url.includes("/v2_model_provider_routes?")) return Response.json(planned ? [{ provider_model_id: "p:test" }] : []);
			if (url.includes("/v2_models?")) return new Response(JSON.stringify([{
				model_slug: "openai/gpt-test",
				name: "GPT Test",
				description: "A test model",
				lab_slug: "openai",
				status: "active",
				catalogue_status: lifecycle.toLowerCase(),
				released_at: "2026-07-01T00:00:00Z",
				announced_at: "2026-06-01T00:00:00Z",
				input_modalities: ["text"],
				output_modalities: ["text"],
				metadata: { limits: { context: 128000 } },
				hidden: false,
			}]), { status: 200 });
			if (url.includes("/v2_labs?")) return new Response(JSON.stringify([{ lab_slug: "openai", name: "OpenAI", country_code: "US" }]), { status: 200 });
			return new Response(JSON.stringify([]), { status: 200 });
		});
		vi.stubGlobal("fetch", fetchMock);

		const response = await app.request(
			"https://phaseo.app/api/_web/models/openai%2Fgpt-test",
			{},
			env,
		);

		expect(response.status).toBe(200);
		await expect(response.json()).resolves.toMatchObject({
			model: {
				model_id: "openai/gpt-test",
				status: lifecycle,
				gateway_status: expected,
				announcement_date: "2026-06-01T00:00:00Z",
				release_date: "2026-07-01T00:00:00Z",
				name: "GPT Test",
				description: "A test model",
				organisation: { name: "OpenAI" },
				model_details: [{ detail_name: "input_context_length", detail_value: 128000 }],
			},
		});
		const header = await app.request("https://phaseo.app/api/_web/models/openai%2Fgpt-test/header", {}, env);
		await expect(header.json()).resolves.toMatchObject({
			header: { status: lifecycle, gateway_status: expected },
		});
		expect(fetchMock.mock.calls.some(([input]) => String(input).includes("get_v2_model_overview"))).toBe(false);
	});

	it("returns public model app usage from the rollup RPC", async () => {
		vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
			const url = String(input);
			if (url.includes("get_v2_model_apps")) return new Response(JSON.stringify([
				{ app_id: "app-1", title: "Below threshold", requests: "9", success_requests: "9", total_tokens: "90" },
				{ app_id: "app-2", title: "Example", image_url: "https://example.com/app.png", url: "https://example.com", last_seen: "2026-07-17T00:00:00Z", requests: "10", success_requests: "9", total_tokens: "100" },
			]), { status: 200 });
			return new Response(JSON.stringify([]), { status: 200 });
		}));
		const response = await app.request("https://phaseo.app/api/_web/models/openai%2Fgpt-test/apps", {}, env);
		expect(response.status).toBe(200);
		expect(response.headers.get("cloudflare-cdn-cache-control")).toBe("public, max-age=900, stale-while-revalidate=900, stale-if-error=3600");
		await expect(response.json()).resolves.toEqual({ apps: [{ appId: "app-2", title: "Example", imageUrl: "https://example.com/app.png", url: "https://example.com", lastSeen: "2026-07-17T00:00:00Z", totalRequests: 10, successfulRequests: 9, totalTokens: 100 }], source: "v2" });
	});

	it("returns parity-shaped timeline and subscription-plan sections", async () => {
		vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
			const url = decodeURIComponent(String(input));
			if (url.includes("/rpc/get_v2_subscription_catalogue")) {
				return new Response(JSON.stringify([{ plan_uuid: "plan-uuid", plan_id: "pro", name: "Pro", organisation_id: "phaseo", offers: [{ offer_uuid: "offer", billing_interval: "month", billing_interval_count: 1, currency: "USD", components: [{ component_key: "base", pricing_type: "fixed", amount: 20, charge_basis: "account" }] }], models: [{ model_id: "openai/gpt-test", model_info: { note: "included" }, rate_limit: { rpm: 10 }, other_info: null }] }]), { status: 200 });
			}
			if (url.includes("data_subscription_plan_models")) {
				return new Response(JSON.stringify([{
					plan_uuid: "plan-uuid",
					model_info: { note: "included" },
					rate_limit: { rpm: 10 },
					other_info: null,
				}]), { status: 200 });
			}
			if (url.includes("data_subscription_plans")) {
				return new Response(JSON.stringify([{
					plan_uuid: "plan-uuid",
					plan_id: "pro",
					name: "Pro",
					organisation_id: "phaseo",
					price: 20,
					currency: "USD",
					frequency: "month",
					organisation: { organisation_id: "phaseo", name: "Phaseo" },
				}]), { status: 200 });
			}
			if (url.includes("previous_model_slug=eq.openai/gpt-test")) {
				return new Response(JSON.stringify([{
					model_slug: "openai/gpt-next",
					name: "GPT Next",
					released_at: "2026-08-01",
				}]), { status: 200 });
			}
			if (url.includes("model_slug=eq.openai/gpt-old")) {
				return new Response(JSON.stringify([{
					model_slug: "openai/gpt-old",
					name: "GPT Old",
					released_at: "2026-01-01",
				}]), { status: 200 });
			}
			if (url.includes("model_slug=eq.openai/gpt-test")) {
				return new Response(JSON.stringify([{
					model_slug: "openai/gpt-test",
					name: "GPT Test",
					previous_model_slug: "openai/gpt-old",
					announced_at: "2026-06-01",
					released_at: "2026-07-01",
				}]), { status: 200 });
			}
			return new Response(JSON.stringify([{
				model_id: "openai/gpt-test",
			}]), { status: 200 });
		}));

		const [timeline, subscriptions] = await Promise.all([
			app.request("https://phaseo.app/api/_web/models/openai%2Fgpt-test/timeline", {}, env),
			app.request("https://phaseo.app/api/_web/models/openai%2Fgpt-test/subscription-plans", {}, env),
		]);

		expect(timeline.status).toBe(200);
		expect(timeline.headers.get("cloudflare-cdn-cache-control")).toBe("public, max-age=21600, stale-while-revalidate=64800, stale-if-error=86400");
		expect(timeline.headers.get("cache-tag")).toContain("web-api-model-timelines");
		expect(timeline.headers.get("cache-tag")).toContain("web-api-model-openai2Fgpt-test");
		expect(await timeline.json()).toMatchObject({
			events: expect.arrayContaining([
				expect.objectContaining({ eventType: "FutureModel", modelId: "openai/gpt-next" }),
				expect.objectContaining({ eventType: "ModelEvent", eventName: "Released" }),
			]),
		});
		expect(subscriptions.status).toBe(200);
		expect(subscriptions.headers.get("cache-tag")).toContain("web-api-model-subscriptions");
		expect(subscriptions.headers.get("cache-tag")).toContain("web-api-model-openai2Fgpt-test");
		await expect(subscriptions.json()).resolves.toMatchObject({
			subscription_plans: [{
				plan_id: "pro",
				prices: [{ price: 20, frequency: "monthly" }],
				model_info: { rate_limit: { rpm: 10 } },
			}],
		});
	});

	it("links the recommended successor ahead of later models in the timeline", async () => {
		vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
			const url = decodeURIComponent(String(input));
			if (url.includes("previous_model_slug=eq.openai/gpt-test")) {
				return new Response(JSON.stringify([{ model_slug: "openai/gpt-next", name: "GPT Next", released_at: "2026-08-01" }]), { status: 200 });
			}
			if (url.includes("model_slug=eq.openai/gpt-successor")) {
				return new Response(JSON.stringify([{ model_slug: "openai/gpt-successor", name: "GPT Successor", announced_at: null, released_at: null }]), { status: 200 });
			}
			if (url.includes("model_slug=eq.openai/gpt-test")) {
				return new Response(JSON.stringify([{
					model_slug: "openai/gpt-test",
					name: "GPT Test",
					previous_model_slug: null,
					replacement_model_slug: "openai/gpt-successor",
					released_at: "2026-07-01",
					deprecated_at: "2026-09-01",
				}]), { status: 200 });
			}
			return new Response(JSON.stringify([]), { status: 200 });
		}));

		const timeline = await app.request("https://phaseo.app/api/_web/models/openai%2Fgpt-test/timeline", {}, env);
		expect(timeline.status).toBe(200);
		const { events } = await timeline.json() as { events: Array<Record<string, string>> };
		expect(events.filter((event) => event.eventType === "FutureModel")).toEqual([
			{ date: "2026-09-01", eventType: "FutureModel", modelId: "openai/gpt-successor", modelName: "GPT Successor" },
		]);
	});

	it.each(["visible", "hidden", "disabled"])("prefers the alias target when its model is %s for notices", async (visibility) => {
		vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
			const { pathname, searchParams } = new URL(String(input));
			const target = "openai/gpt-test";
			if (pathname.endsWith("/v2_model_aliases")) {
				return Response.json([{ model_slug: target }]);
			}
			if (pathname.endsWith("/v2_model_provider_routes")) {
				return Response.json([{ model_slug: "provider-match" }]);
			}
			const isTarget = searchParams.get("model_slug") === `eq.${target}`;
			const excluded = (prefix: string) =>
				(visibility === "hidden" && searchParams.get(`${prefix}hidden`) === "eq.false")
				|| (visibility === "disabled" && searchParams.get(`${prefix}status`) === "neq.disabled");
			if (pathname.endsWith("/v2_model_page_notices")) {
				if (!isTarget) return Response.json([]);
				if (searchParams.get("select")?.includes("model:v2_models!inner(") && excluded("model.")) return Response.json([]);
				return Response.json([{
					tone: "warning",
					markdown: "This model is changing.",
				}]);
			}
			if (pathname.endsWith("/v2_models")) {
				if (isTarget && excluded("")) return Response.json([]);
				return Response.json([{ model_slug: isTarget ? target : "gpt-test-alias" }]);
			}
			return new Response(JSON.stringify([]), { status: 200 });
		}));

		const response = await app.request(
			"https://phaseo.app/api/_web/models/gpt-test-alias/notice",
			{},
			env,
		);

		expect(response.status).toBe(200);
		expect(response.headers.get("cloudflare-cdn-cache-control")).toBe(
			"public, max-age=900, stale-while-revalidate=900, stale-if-error=3600",
		);
		expect(response.headers.get("cache-tag")).toContain("web-api-model-notices");
		await expect(response.json()).resolves.toEqual({
			notice: visibility === "visible" ? {
				apiModelId: "openai/gpt-test",
				tone: "warning",
				markdown: "This model is changing.",
			} : null,
		});
		expect(fetch).toHaveBeenCalledTimes(5);
	});

	it("computes realtime model medians across aliases with a short cache", async () => {
		vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
			const url = String(input);
			if (url.includes("data_api_provider_models")) {
				return new Response(JSON.stringify([{
					model_id: "openai/gpt-test",
					api_model_id: "gpt-test",
				}]), { status: 200 });
			}
			if (url.includes("gateway_requests")) {
				return new Response(JSON.stringify([
					{ latency_ms: 100, throughput: 20, generation_ms: null, usage: null },
					{ latency_ms: 300, throughput: null, generation_ms: 2_000, usage: { output_tokens: 80 } },
				]), { status: 200 });
			}
			return new Response(JSON.stringify([]), { status: 200 });
		}));

		const response = await app.request(
			"https://phaseo.app/api/_web/models/openai%2Fgpt-test/realtime?minutes=15",
			{},
			env,
		);

		expect(response.status).toBe(200);
		expect(response.headers.get("cloudflare-cdn-cache-control")).toBe(
			"public, max-age=900, stale-while-revalidate=900, stale-if-error=3600",
		);
		await expect(response.json()).resolves.toEqual({ stats: {
			requestsInWindow: 2,
			latencyP50Ms: 200,
			throughputP50TokPerSec: 30,
		} });
	});

	it("maps token trajectory RPC output behind its independent cache", async () => {
		vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
			const url = String(input);
			if (url.includes("get_model_token_trajectory")) {
				return new Response(JSON.stringify([{
					release_date: "2026-01-01",
					deprecation_date: "2026-01-03T00:00:00Z",
					points: [{ date: "2026-01-03", tokens: 25, cumulativeTokens: 100, daysSinceRelease: 2 }],
					token_milestones: [{ threshold: 100, reachedOn: "2026-01-03", daysSinceRelease: 2 }],
					successor_milestones: [],
				}]), { status: 200 });
			}
			return new Response(JSON.stringify([{ model_id: "openai/gpt-test" }]), { status: 200 });
		}));

		const response = await app.request(
			"https://phaseo.app/api/_web/models/openai%2Fgpt-test/token-trajectory",
			{},
			env,
		);

		expect(response.status).toBe(200);
		expect(response.headers.get("cloudflare-cdn-cache-control")).toBe(
			"public, max-age=900, stale-while-revalidate=900, stale-if-error=3600",
		);
		await expect(response.json()).resolves.toMatchObject({ trajectory: {
			releaseDate: "2026-01-01",
			deprecationDaysSinceRelease: 2,
			tokenMilestones: [{ threshold: 100 }],
		} });
	});

	it("keeps provider routing health on its exact route and volatile cache", async () => {
		vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify([
			{ provider_id: "openai", breaker_state: "open", is_deranked: false, open_until_ms: Date.now() + 60_000 },
			{ provider_id: "openai", breaker_state: "half_open", is_deranked: false, open_until_ms: null },
		]), { status: 200 })));

		const response = await app.request(
			"https://phaseo.app/api/_web/models/provider-routing-health?provider_ids=openai&model_id=openai%2Fgpt-test",
			{},
			env,
		);

		expect(response.status).toBe(200);
		expect(response.headers.get("cache-tag")).toBe("web-api-provider-routing-health");
		await expect(response.json()).resolves.toEqual({ providers: { openai: {
			providerId: "openai",
			deranked: true,
			recovering: false,
			openCount: 1,
			halfOpenCount: 1,
			checkedPairs: 2,
		} } });
	});

	it("reports an open breaker past its cooldown as recovering, whatever was stored at opening", async () => {
		vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify([
			{ provider_id: "openai", breaker_state: "open", is_deranked: true, open_until_ms: Date.now() - 1_000 },
		]), { status: 200 })));

		const response = await app.request(
			"https://phaseo.app/api/_web/models/provider-routing-health?provider_ids=openai&model_id=openai%2Fgpt-test",
			{},
			env,
		);

		await expect(response.json()).resolves.toEqual({ providers: { openai: {
			providerId: "openai",
			deranked: false,
			recovering: true,
			openCount: 0,
			halfOpenCount: 1,
			checkedPairs: 1,
		} } });
	});

	it("requires a model, so one model's outage never limits a provider on another model", async () => {
		const fetchMock = vi.fn();
		vi.stubGlobal("fetch", fetchMock);
		const response = await app.request("https://phaseo.app/api/_web/models/provider-routing-health?provider_ids=openai", {}, env);
		expect(response.status).toBe(400);
		expect(fetchMock).not.toHaveBeenCalled();
	});

	it("fails rather than report a partial status when the rows fill a page", async () => {
		vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify(Array.from({ length: 1_000 }, () => ({
			provider_id: "openai", breaker_state: "closed", is_deranked: false, open_until_ms: 0,
		}))), { status: 200 })));
		const response = await app.request(
			"https://phaseo.app/api/_web/models/provider-routing-health?provider_ids=openai&model_id=openai%2Fgpt-test", {}, env,
		);
		expect(response.status).toBe(503);
		expect(response.headers.get("cache-tag")).toBeNull();
	});

	it("limits the status to the model page's own model", async () => {
		const fetchMock = vi.fn(async () => new Response(JSON.stringify([]), { status: 200 }));
		vi.stubGlobal("fetch", fetchMock);

		const response = await app.request(
			"https://phaseo.app/api/_web/models/provider-routing-health?provider_ids=openai&model_id=moonshotai%2Fkimi-k3",
			{},
			env,
		);

		expect(response.status).toBe(200);
		const url = new URL(String(fetchMock.mock.calls[0][0]));
		expect(url.searchParams.get("model_id")).toBe("eq.moonshotai/kimi-k3");
		expect(url.searchParams.get("provider_id")).toBe("in.(openai)");
	});

	it("does not cache an empty status when breaker state cannot be read", async () => {
		vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ message: "unavailable" }), { status: 500 })));

		const response = await app.request(
			"https://phaseo.app/api/_web/models/provider-routing-health?provider_ids=openai&model_id=openai%2Fgpt-test",
			{},
			env,
		);

		expect(response.status).toBe(503);
		expect(response.headers.get("cache-tag")).toBeNull();
		expect(response.headers.get("cloudflare-cdn-cache-control")).toBeNull();
	});
});

describe("public model query validation", () => {
	// Every distinct URL misses the edge cache, so free-text values must never reach the database.
	it.each([
		["/performance?colo=random-buster-1", "invalid_colo"],
		["/performance?colo=ab", "invalid_colo"],
		["/performance?colo=LHR1", "invalid_colo"],
		["/usage-daily?since=yesterday", "invalid_date"],
		["/usage-daily?until=2026-02-30", "invalid_date"],
		["/effective-pricing-daily?since=2026-13-01", "invalid_date"],
	])("rejects %s before any query", async (path, error) => {
		const fetchMock = vi.fn(async () => new Response("[]"));
		vi.stubGlobal("fetch", fetchMock);
		const response = await app.request(`https://phaseo.app/api/_web/models/openai%2Fgpt-test${path}`, {}, env);
		expect(response.status).toBe(400);
		expect(await response.json()).toMatchObject({ error });
		expect(fetchMock).not.toHaveBeenCalled();
	});

	it("passes a valid colo to the performance RPCs", async () => {
		const fetchMock = vi.fn(async () => new Response("[]"));
		vi.stubGlobal("fetch", fetchMock);
		const response = await app.request("https://phaseo.app/api/_web/models/openai%2Fgpt-test/performance?colo=lhr", {}, env);
		expect(response.status).toBe(200);
		const metricsCall = fetchMock.mock.calls.find((call: any[]) => String(call[0]).includes("get_v2_model_performance_metrics")) as any[] | undefined;
		expect(String(metricsCall?.[1]?.body)).toContain('"p_cloudflare_colo":"LHR"');
	});

	it("keeps accepting ISO days and timestamps for since and until", async () => {
		const fetchMock = vi.fn(async () => new Response("[]"));
		vi.stubGlobal("fetch", fetchMock);
		const response = await app.request("https://phaseo.app/api/_web/models/openai%2Fgpt-test/usage-daily?since=2026-10-01T00:00:00Z&until=2026-10-31", {}, env);
		expect(response.status).toBe(200);
		const usageCall = fetchMock.mock.calls.find((call: any[]) => String(call[0]).includes("get_v2_model_usage_daily")) as any[] | undefined;
		expect(String(usageCall?.[1]?.body)).toContain('"p_since":"2026-10-01"');
		expect(String(usageCall?.[1]?.body)).toContain('"p_until":"2026-10-31"');
	});
});
