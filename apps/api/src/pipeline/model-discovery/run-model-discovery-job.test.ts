import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { installFetchMock, jsonResponse } from "../../../tests/helpers/mock-fetch";

type Call = { table: string; op: string; args: unknown[] };

const supabase = vi.hoisted(() => ({
	tables: {} as Record<string, unknown[]>,
	calls: [] as Array<{ table: string; op: string; args: unknown[] }>,
	failingReads: new Set<string>(),
	/** Return true to make this write resolve with an error. */
	failWrite: null as null | ((table: string, op: string, args: unknown[]) => boolean),
	bindings: {} as Record<string, string>,
}));

vi.mock("@/runtime/env", () => {
	const WRITE_OPS = new Set(["insert", "upsert", "update", "delete"]);
	// Chainable PostgREST stand-in: records every write and answers reads from `supabase.tables`.
	const from = (table: string) => {
		let op = "select";
		let writeArgs: unknown[] = [];
		const builder: Record<string, unknown> = new Proxy({}, {
			get(_target, prop: string) {
				if (prop === "then") {
					if (op === "select" && supabase.failingReads.has(table)) {
						return (resolve: (value: unknown) => void) => resolve({ data: null, error: { message: "statement timeout" } });
					}
					if (op !== "select" && supabase.failWrite?.(table, op, writeArgs)) {
						return (resolve: (value: unknown) => void) => resolve({ data: null, error: { message: "write failed" } });
					}
					const data = op === "select" ? supabase.tables[table] ?? [] : [];
					return (resolve: (value: unknown) => void) => resolve({ data, error: null });
				}
				return (...args: unknown[]) => {
					if (WRITE_OPS.has(prop)) {
						op = prop;
						writeArgs = args;
						supabase.calls.push({ table, op: prop, args });
					}
					return builder;
				};
			},
		});
		return builder;
	};
	const client = {
		from,
		rpc: async (name: string, params: unknown) => {
			supabase.calls.push({ table: "rpc", op: name, args: [params] });
			return { data: null, error: null };
		},
	};
	return {
		getBindings: () => supabase.bindings,
		getSupabaseAdmin: () => client,
	};
});

import { MAX_STORED_ALERT_CHARS, buildStoredAlert, runModelDiscoveryJob } from "./index";

describe("buildStoredAlert", () => {
	const health = (alertText?: string | null) => ({ checked: 1, failing: 0, alertsSent: alertText ? 1 : 0, alertText });

	it("is absent when no alert was sent", () => {
		expect(buildStoredAlert({ alertText: null, providerHealth: health() })).toBeUndefined();
		expect(buildStoredAlert({ alertText: "  ", providerHealth: health("") })).toBeUndefined();
	});

	it("keeps change and provider-health alerts apart", () => {
		expect(buildStoredAlert({ alertText: "z-ai: added glm-5.4", providerHealth: health("stepfun failing") }))
			.toEqual({ changes: "z-ai: added glm-5.4", providerHealth: "stepfun failing" });
	});

	it("caps very long text", () => {
		const stored = buildStoredAlert({ alertText: "x".repeat(MAX_STORED_ALERT_CHARS + 500), providerHealth: health() });
		expect(stored?.changes).toHaveLength(MAX_STORED_ALERT_CHARS);
		expect(stored?.changes?.endsWith("…")).toBe(true);
	});

	it("never ends the capped text on half of a surrogate pair", () => {
		// The emoji's high surrogate sits exactly at the last kept position.
		const text = `${"x".repeat(MAX_STORED_ALERT_CHARS - 2)}😀${"y".repeat(10)}`;
		const stored = buildStoredAlert({ alertText: text, providerHealth: health() });
		const kept = stored?.changes ?? "";
		const beforeEllipsis = kept.charCodeAt(kept.length - 2);
		expect(beforeEllipsis >= 0xd800 && beforeEllipsis <= 0xdbff).toBe(false);
		expect(kept.endsWith("…")).toBe(true);
	});
});

const writes = (table: string, op: string): Call[] => supabase.calls.filter((call) => call.table === table && call.op === op);
const upsertedSeenRows = () => writes("model_discovery_seen_models", "upsert")
	.flatMap((call) => call.args[0] as Array<{ provider_id: string; model_id: string; removal_pending?: boolean }>);
const hoursAgo = (hours: number) => new Date(Date.now() - hours * 3600_000).toISOString();

describe("runModelDiscoveryJob", () => {
	let fetchMock: ReturnType<typeof installFetchMock>;

	beforeEach(() => {
		supabase.tables = {};
		supabase.calls = [];
		supabase.failingReads = new Set();
		supabase.failWrite = null;
		supabase.bindings = { PRICING_PAGE_MONITOR_ENABLED: "false" };
		vi.spyOn(console, "log").mockImplementation(() => {});
		vi.spyOn(console, "warn").mockImplementation(() => {});
		vi.spyOn(console, "error").mockImplementation(() => {});
		// Every keyless provider endpoint lists the same two models.
		fetchMock = installFetchMock([{
			match: () => true,
			response: () => jsonResponse({ data: [{ id: "model-a" }, { id: "model-b" }] }),
		}]);
	});

	afterEach(() => {
		fetchMock.restore();
		vi.restoreAllMocks();
	});

	it("records a silent baseline for providers with no stored models", async () => {
		const summary = await runModelDiscoveryJob({ trigger: "manual", source: "test", notify: false, prune: false });

		expect(summary.providersSuccess).toBeGreaterThan(5);
		expect(summary.changes).toEqual([]);
		expect(writes("rpc", "upsert_model_discovery_review_items")).toEqual([]);
		expect(upsertedSeenRows().filter((row) => row.provider_id === "vercel").map((row) => row.model_id)).toEqual(["model-a", "model-b"]);
	});

	it("reports models added after the baseline", async () => {
		supabase.tables.model_discovery_seen_models = [{ provider_id: "vercel", model_id: "model-a", watch_snapshot: null, removal_pending: false }];

		const summary = await runModelDiscoveryJob({ trigger: "manual", source: "test", notify: false, prune: false });

		expect(summary.changes.find((change) => change.providerId === "vercel")).toMatchObject({ added: ["model-b"], removed: [] });
		const reviewRows = writes("rpc", "upsert_model_discovery_review_items")
			.flatMap((call) => (call.args[0] as { p_rows: Array<{ provider_id: string; model_id: string; change_type: string }> }).p_rows);
		expect(reviewRows.filter((row) => row.provider_id === "vercel")).toEqual([
			expect.objectContaining({ model_id: "model-b", change_type: "added" }),
		]);
	});

	it("records a re-listed model the provider created long ago without announcing it", async () => {
		// Inception re-listed mercury-2 (created 2025-04-01) on 2026-11-12, after its removal was confirmed.
		fetchMock.restore();
		fetchMock = installFetchMock([{
			match: () => true,
			response: () => jsonResponse({ data: [
				{ id: "model-a" },
				{ id: "model-b", created: 1743465660 },
				{ id: "model-c", created: Math.floor(Date.now() / 1000) - 3600 },
			] }),
		}]);
		supabase.tables.model_discovery_seen_models = [{ provider_id: "vercel", model_id: "model-a", watch_snapshot: null, removal_pending: false }];

		const summary = await runModelDiscoveryJob({ trigger: "manual", source: "test", notify: false, prune: false });

		expect(summary.changes.find((change) => change.providerId === "vercel")).toMatchObject({ added: ["model-c"], removed: [] });
		expect(summary.oldAdditionsIgnored).toBeGreaterThanOrEqual(1);
		// Still stored, so the next sweep does not treat it as new again.
		expect(upsertedSeenRows().filter((row) => row.provider_id === "vercel").map((row) => row.model_id)).toEqual(
			expect.arrayContaining(["model-b", "model-c"]),
		);
	});

	it("announces an old re-listing when MODEL_DISCOVERY_ADDED_MAX_AGE_DAYS is 0", async () => {
		fetchMock.restore();
		fetchMock = installFetchMock([{
			match: () => true,
			response: () => jsonResponse({ data: [{ id: "model-a" }, { id: "model-b", created: 1743465660 }] }),
		}]);
		supabase.bindings.MODEL_DISCOVERY_ADDED_MAX_AGE_DAYS = "0";
		supabase.tables.model_discovery_seen_models = [{ provider_id: "vercel", model_id: "model-a", watch_snapshot: null, removal_pending: false }];

		const summary = await runModelDiscoveryJob({ trigger: "manual", source: "test", notify: false, prune: false });

		expect(summary.changes.find((change) => change.providerId === "vercel")).toMatchObject({ added: ["model-b"] });
		expect(summary.oldAdditionsIgnored).toBe(0);
	});

	it("reports the first models of a provider that was checked recently with an empty list", async () => {
		supabase.tables.model_discovery_provider_status = [
			{ provider_id: "vercel", provider_name: "Vercel AI Gateway", status: "ok", model_count: 0, consecutive_failures: 0, last_success_at: new Date(Date.now() - 15 * 60_000).toISOString() },
		];

		const summary = await runModelDiscoveryJob({ trigger: "manual", source: "test", notify: false, prune: false });

		expect(summary.changes.find((change) => change.providerId === "vercel")).toMatchObject({ added: ["model-a", "model-b"] });
	});

	it("baselines a provider whose recent success listed models that were never stored", async () => {
		// For example a sweep whose notification failed recorded the check but did not persist its rows.
		supabase.tables.model_discovery_provider_status = [
			{ provider_id: "vercel", provider_name: "Vercel AI Gateway", status: "ok", model_count: 2, consecutive_failures: 0, last_success_at: new Date(Date.now() - 15 * 60_000).toISOString() },
		];

		const summary = await runModelDiscoveryJob({ trigger: "manual", source: "test", notify: false, prune: false });

		expect(summary.changes).toEqual([]);
	});

	it("re-baselines quietly after an outage longer than the retention window", async () => {
		supabase.tables.model_discovery_provider_status = [
			{ provider_id: "vercel", provider_name: "Vercel AI Gateway", status: "error", model_count: null, consecutive_failures: 900, last_success_at: new Date(Date.now() - 9 * 24 * 3600_000).toISOString() },
		];

		const summary = await runModelDiscoveryJob({ trigger: "manual", source: "test", notify: false, prune: false });

		expect(summary.changes).toEqual([]);
	});

	it("records every provider's check outcome in one status upsert", async () => {
		const summary = await runModelDiscoveryJob({ trigger: "manual", source: "test", notify: false, prune: false });

		const statusRows = writes("model_discovery_provider_status", "upsert")
			.flatMap((call) => call.args[0] as Array<{ provider_id: string; status: string; model_count: number | null }>);
		expect(statusRows).toHaveLength(summary.providersTotal);
		expect(statusRows.find((row) => row.provider_id === "vercel")).toMatchObject({ status: "ok", model_count: 2 });
		expect(statusRows.find((row) => row.provider_id === "openai")).toMatchObject({ status: "skipped", model_count: null });
		expect(summary.providerHealth).toMatchObject({ checked: summary.providersTotal, alertsSent: 0 });
	});

	it("keeps delivered provider-health text when the run's finish write fails", async () => {
		// Vercel was alerted as failing; this sweep lists its models, so a recovery alert goes out.
		supabase.tables.model_discovery_provider_status = [{
			provider_id: "vercel",
			provider_name: "Vercel AI Gateway",
			status: "error",
			model_count: null,
			consecutive_failures: 8,
			failing_since: hoursAgo(2),
			alerted_at: hoursAgo(1),
			last_success_at: hoursAgo(2),
		}];
		supabase.bindings = { PRICING_PAGE_MONITOR_ENABLED: "false", DISCORD_WEBHOOK_URL: "https://discord.example/webhook" };
		let finishAttempts = 0;
		supabase.failWrite = (table, op, args) => {
			const row = args[0] as { status?: string } | undefined;
			if (table !== "model_discovery_runs" || op !== "update" || !row?.status?.startsWith("completed")) return false;
			finishAttempts += 1;
			return true;
		};

		await expect(runModelDiscoveryJob({ trigger: "manual", source: "test", notify: true, prune: false })).rejects.toThrow();

		expect(finishAttempts).toBe(1);
		const failedRow = writes("model_discovery_runs", "update")
			.map((call) => call.args[0] as { status?: string; summary?: { alert?: { providerHealth?: string } } })
			.find((row) => row.status === "failed" && row.summary);
		expect(failedRow?.summary?.alert?.providerHealth).toContain("Vercel AI Gateway");
	});

	it("defers writing first-check providers when their status cannot be read", async () => {
		supabase.failingReads.add("model_discovery_provider_status");
		supabase.tables.model_discovery_seen_models = [{ provider_id: "vercel", model_id: "model-a", watch_snapshot: null, removal_pending: false }];

		const summary = await runModelDiscoveryJob({ trigger: "manual", source: "test", notify: false, prune: false });

		// Providers with stored rows still diff normally; the rest neither report nor persist anything.
		expect(summary.changes.map((change) => change.providerId)).toEqual(["vercel"]);
		expect([...new Set(upsertedSeenRows().map((row) => row.provider_id))]).toEqual(["vercel"]);
	});

	describe("removal debounce", () => {
		// vercel lists model-a and model-b; model-gone is stored but no longer listed.
		const storeVercel = (gone: { removal_pending: boolean; last_seen_at?: string }) => {
			supabase.tables.model_discovery_seen_models = [
				{ provider_id: "vercel", model_id: "model-a", watch_snapshot: null, removal_pending: false },
				{ provider_id: "vercel", model_id: "model-b", watch_snapshot: null, removal_pending: false },
				{ provider_id: "vercel", model_id: "model-gone", watch_snapshot: null, ...gone },
			];
		};
		const run = () => runModelDiscoveryJob({ trigger: "manual", source: "test", notify: false, prune: false });
		const reviewRows = () => writes("rpc", "upsert_model_discovery_review_items");

		it("marks a newly missing model pending without announcing or deleting it", async () => {
			storeVercel({ removal_pending: false, last_seen_at: hoursAgo(0.25) });

			const summary = await run();

			expect(summary.changes).toEqual([]);
			expect(reviewRows()).toEqual([]);
			expect(writes("model_discovery_seen_models", "delete")).toEqual([]);
			expect(writes("model_discovery_seen_models", "update")).toHaveLength(1);
			expect(writes("model_discovery_seen_models", "update")[0]!.args[0]).toMatchObject({ removal_pending: true });
		});

		it("keeps a model pending, with its clock untouched, until it has been missing for the whole window", async () => {
			storeVercel({ removal_pending: true, last_seen_at: hoursAgo(5) });

			const summary = await run();

			expect(summary.changes).toEqual([]);
			expect(reviewRows()).toEqual([]);
			expect(writes("model_discovery_seen_models", "delete")).toEqual([]);
			// Re-marking it would restart the clock and the removal would never be confirmed.
			expect(writes("model_discovery_seen_models", "update")).toEqual([]);
		});

		it("confirms the removal once the model has been missing for the window", async () => {
			storeVercel({ removal_pending: true, last_seen_at: hoursAgo(6.1) });

			const summary = await run();

			expect(summary.changes.find((change) => change.providerId === "vercel")).toMatchObject({ added: [], removed: ["model-gone"] });
			expect(writes("model_discovery_seen_models", "delete")).toHaveLength(1);
		});

		it("restores a pending model that comes back without announcing it as new", async () => {
			supabase.tables.model_discovery_seen_models = [
				{ provider_id: "vercel", model_id: "model-a", watch_snapshot: null, removal_pending: false },
				// Missing for 5 hours, then listed again by another CDN edge.
				{ provider_id: "vercel", model_id: "model-b", watch_snapshot: null, removal_pending: true, last_seen_at: hoursAgo(5) },
			];

			const summary = await run();

			expect(summary.changes).toEqual([]);
			expect(reviewRows()).toEqual([]);
			expect(upsertedSeenRows().find((row) => row.provider_id === "vercel" && row.model_id === "model-b")).toMatchObject({ removal_pending: false });
		});

		it("still announces a model that is genuinely new straight away", async () => {
			supabase.tables.model_discovery_seen_models = [{ provider_id: "vercel", model_id: "model-a", watch_snapshot: null, removal_pending: false }];

			const summary = await run();

			expect(summary.changes.find((change) => change.providerId === "vercel")).toMatchObject({ added: ["model-b"] });
		});

		it("honours MODEL_DISCOVERY_REMOVAL_CONFIRM_MINUTES", async () => {
			supabase.bindings = { ...supabase.bindings, MODEL_DISCOVERY_REMOVAL_CONFIRM_MINUTES: "30" };
			storeVercel({ removal_pending: true, last_seen_at: hoursAgo(1) });

			const summary = await run();

			expect(summary.changes.find((change) => change.providerId === "vercel")).toMatchObject({ removed: ["model-gone"] });
		});

		it("applies the same window to every provider", async () => {
			supabase.tables.model_discovery_seen_models = ["vercel", "venice", "novita"].flatMap((providerId) => [
				{ provider_id: providerId, model_id: "model-a", watch_snapshot: null, removal_pending: false },
				{ provider_id: providerId, model_id: "model-b", watch_snapshot: null, removal_pending: false },
				{ provider_id: providerId, model_id: `${providerId}-recent`, watch_snapshot: null, removal_pending: true, last_seen_at: hoursAgo(2) },
				{ provider_id: providerId, model_id: `${providerId}-old`, watch_snapshot: null, removal_pending: true, last_seen_at: hoursAgo(8) },
			]);
			supabase.bindings = { ...supabase.bindings, VENICE_API_KEY: "venice-key" };

			const summary = await run();

			const removedByProvider = Object.fromEntries(
				summary.changes.filter((change) => ["vercel", "venice", "novita"].includes(change.providerId)).map((change) => [change.providerId, change.removed]),
			);
			expect(removedByProvider).toEqual({ vercel: ["vercel-old"], venice: ["venice-old"], novita: ["novita-old"] });
		});
	});

	it("writes no seen-model rows when a second sweep finds nothing changed", async () => {
		const first = await runModelDiscoveryJob({ trigger: "manual", source: "test", notify: false, prune: false });
		// Store what the first sweep wrote, as Postgres would hand it back.
		supabase.tables.model_discovery_seen_models = JSON.parse(JSON.stringify(upsertedSeenRows()));
		supabase.calls = [];

		const second = await runModelDiscoveryJob({ trigger: "manual", source: "test", notify: false, prune: false });

		expect(first.seenModels.written).toBeGreaterThan(10);
		expect(upsertedSeenRows()).toEqual([]);
		expect(second.seenModels).toEqual({ written: 0, unchanged: first.seenModels.written, unchangedProviders: 0 });
	});

	it("rewrites only rows due their daily last_seen_at refresh", async () => {
		await runModelDiscoveryJob({ trigger: "manual", source: "test", notify: false, prune: false });
		const stored = JSON.parse(JSON.stringify(upsertedSeenRows())) as Array<{ provider_id: string; last_seen_at: string }>;
		const dayAgo = new Date(Date.now() - 25 * 3600_000).toISOString();
		supabase.tables.model_discovery_seen_models = stored.map((row) => row.provider_id === "vercel" ? { ...row, last_seen_at: dayAgo } : row);
		supabase.calls = [];

		const summary = await runModelDiscoveryJob({ trigger: "manual", source: "test", notify: false, prune: false });

		expect(upsertedSeenRows().map((row) => `${row.provider_id}/${row.model_id}`)).toEqual(["vercel/model-a", "vercel/model-b"]);
		expect(summary.seenModels.written).toBe(2);
	});

	it("fetches a /models list once when two provider entries share its URL and key", async () => {
		supabase.bindings = { ...supabase.bindings, VENICE_API_KEY: "venice-key" };

		const summary = await runModelDiscoveryJob({ trigger: "manual", source: "test", notify: false, prune: false });

		expect(fetchMock.calls.filter((call) => call.url === "https://api.venice.ai/api/v1/models")).toHaveLength(1);
		expect(summary.results.filter((result) => result.providerId.startsWith("venice")).map((result) => [result.providerId, result.status]))
			.toEqual([["venice", "success"], ["venice-e2ee", "success"]]);
	});

	describe("unchanged /models responses", () => {
		async function sweepTwice(prepareSecond?: () => void) {
			await runModelDiscoveryJob({ trigger: "manual", source: "test", notify: false, prune: false });
			// Store what the first sweep wrote, as the database would return it.
			supabase.tables.model_discovery_seen_models = JSON.parse(JSON.stringify(upsertedSeenRows()));
			const fingerprints = new Map(
				writes("rpc", "record_model_discovery_payload_fingerprints")
					.flatMap((call) => (call.args[0] as { p_rows: Array<{ provider_id: string; next: string | null }> }).p_rows)
					.map((change) => [change.provider_id, change.next]),
			);
			supabase.tables.model_discovery_provider_status = JSON.parse(JSON.stringify(
				writes("model_discovery_provider_status", "upsert")
					.flatMap((call) => call.args[0] as Array<{ provider_id: string }>)
					.map((status) => ({ ...status, payload_fingerprint: fingerprints.get(status.provider_id) ?? null })),
			));
			supabase.calls = [];
			prepareSecond?.();
			return runModelDiscoveryJob({ trigger: "manual", source: "test", notify: false, prune: false });
		}

		it("skips extraction for providers whose response matches the last processed one", async () => {
			const second = await sweepTwice();

			const succeeded = second.results.filter((result) => result.status === "success");
			expect(succeeded.length).toBeGreaterThan(5);
			expect(second.seenModels.unchangedProviders).toBe(succeeded.length);
			expect(upsertedSeenRows()).toEqual([]);
			// Skipped providers still report their stored models to health and coverage.
			const statusRows = writes("model_discovery_provider_status", "upsert")
				.flatMap((call) => call.args[0] as Array<{ provider_id: string; model_count: number | null }>);
			expect(statusRows.find((row) => row.provider_id === "vercel")).toMatchObject({ model_count: 2 });
			// An unchanged fingerprint is not rewritten.
			expect(writes("rpc", "record_model_discovery_payload_fingerprints")).toEqual([]);
		});

		it("processes a provider whose response changed", async () => {
			const second = await sweepTwice(() => {
				fetchMock.restore();
				fetchMock = installFetchMock([
					{ match: (url) => url === "https://ai-gateway.vercel.sh/v1/models", response: () => jsonResponse({ data: [{ id: "model-a" }, { id: "model-b" }, { id: "model-c" }] }) },
					{ match: () => true, response: () => jsonResponse({ data: [{ id: "model-a" }, { id: "model-b" }] }) },
				]);
			});

			expect(second.results.find((result) => result.providerId === "vercel")).toMatchObject({ status: "success", modelCount: 3 });
			expect(second.changes.find((change) => change.providerId === "vercel")).toMatchObject({ added: ["model-c"] });
		});

		it("processes an unchanged provider that has a removal to confirm", async () => {
			const second = await sweepTwice(() => {
				supabase.tables.model_discovery_seen_models = [
					...supabase.tables.model_discovery_seen_models!,
					{ provider_id: "vercel", model_id: "model-gone", watch_snapshot: null, removal_pending: true, last_seen_at: hoursAgo(7) },
				];
			});

			expect(second.results.find((result) => result.providerId === "vercel")).not.toHaveProperty("unchangedPayload", true);
			expect(second.changes.find((change) => change.providerId === "vercel")).toMatchObject({ removed: ["model-gone"] });
		});
	});

	describe("Venice changelog lifecycle source", () => {
		const changelog = [
			"**November 10, 2026**",
			"",
			"**Deprecated**",
			"",
			"* [Gemma 4 Uncensored](https://docs.venice.ai/models/gemma-4-uncensored.md): `gemma-4-uncensored`, removed on November 18, 2026; use `google-gemma-4-26b-a4b-it` instead",
		].join("\n");

		beforeEach(() => {
			supabase.bindings = {};
			supabase.tables.v2_model_provider_routes = [{
				provider_model_id: "venice:venice/gemma-4-uncensored",
				provider_slug: "venice",
				provider_model_slug: "gemma-4-uncensored",
				status: "active",
				effective_to: null,
			}];
			fetchMock.restore();
			fetchMock = installFetchMock([
				{ match: (url) => url === "https://docs.venice.ai/changelog.md", response: () => new Response(changelog) },
				{ match: () => true, response: () => jsonResponse({ data: [{ id: "model-a" }] }) },
			]);
		});

		const pageStateWrites = () => writes("model_discovery_pricing_pages", "upsert")
			.flatMap((call) => call.args[0] as Array<{ provider_id: string; fingerprint: string; content_lines: string[] }>);

		it("reports open removal dates on the hourly sweep and stores the entries it saw", async () => {
			const summary = await runModelDiscoveryJob({ trigger: "manual", source: "test", notify: false, prune: false });

			expect(summary.veniceChangelogMonitor).toMatchObject({ executed: true, baselineInitialized: true, updatesDetected: 1 });
			expect(summary.veniceChangelogMonitor.items[0].actions).toEqual([
				"set effective_to 2026-11-18 on venice:venice/gemma-4-uncensored; Venice suggests `google-gemma-4-26b-a4b-it`",
			]);
			expect(pageStateWrites().filter((row) => row.provider_id === "venice-changelog")).toEqual([
				expect.objectContaining({ content_lines: ["2026-11-10|deprecated|gemma-4-uncensored|2026-11-18>google-gemma-4-26b-a4b-it"] }),
			]);
			// Reporting only: no route is written.
			expect(supabase.calls.filter((call) => call.table === "v2_model_provider_routes")).toEqual([]);
		});

		it("does nothing more while the changelog entries are unchanged", async () => {
			await runModelDiscoveryJob({ trigger: "manual", source: "test", notify: false, prune: false });
			supabase.tables.model_discovery_pricing_pages = pageStateWrites();
			supabase.calls = [];

			const second = await runModelDiscoveryJob({ trigger: "manual", source: "test", notify: false, prune: false });

			expect(second.veniceChangelogMonitor).toMatchObject({ unchanged: true, updatesDetected: 0 });
			expect(pageStateWrites().filter((row) => row.provider_id === "venice-changelog")).toEqual([]);
		});

		it("is skipped off the top of the hour", async () => {
			const summary = await runModelDiscoveryJob({
				trigger: "scheduled",
				source: "test",
				scheduledAtIso: "2026-11-17T10:10:00.000Z",
				notify: false,
				prune: false,
			});

			expect(summary.veniceChangelogMonitor.executed).toBe(false);
			expect(fetchMock.calls.some((call) => call.url === "https://docs.venice.ai/changelog.md")).toBe(false);
		});
	});

	describe("pricing page served in two versions", () => {
		let cohereHtml = "";
		let discordStatus = 204;
		const discordWebhook = "https://discord.test/webhook";
		const versionA = "<main><h2>Hourly Price</h2><table><tr><td>H100</td><td>$6.25</td></tr></table></main>";
		const versionB = "<main><h2>Hourly Price</h2><table><tr><td>H100</td><td>$5.75</td></tr></table></main>";
		const versionC = "<main><h2>Hourly Price</h2><table><tr><td>H100</td><td>$4.50</td></tr></table></main>";

		beforeEach(() => {
			supabase.bindings = {};
			discordStatus = 204;
			fetchMock.restore();
			fetchMock = installFetchMock([
				{ match: (url) => url === "https://cohere.com/pricing", response: () => new Response(cohereHtml) },
				// Discord accepts by default; a test sets 500 to fail delivery.
				{ match: (url) => url.startsWith(discordWebhook), response: () => new Response(null, { status: discordStatus }) },
				{ match: () => true, response: () => jsonResponse({ data: [{ id: "model-a" }] }) },
			]);
		});

		const cohereRow = () => (supabase.tables.model_discovery_pricing_pages ?? [])
			.find((row) => row.provider_id === "cohere") as { fingerprint: string; recent_fingerprints: string[] } | undefined;

		async function sweep(html: string, notify = false) {
			cohereHtml = html;
			supabase.calls = [];
			const summary = await runModelDiscoveryJob({ trigger: "manual", source: "test", notify, prune: false });
			// Carry the saved rows into the next sweep, as the database would.
			const saved = writes("model_discovery_pricing_pages", "upsert")
				.flatMap((call) => call.args[0] as Array<Record<string, unknown> & { provider_id: string }>);
			const kept = (supabase.tables.model_discovery_pricing_pages ?? [])
				.filter((row) => !saved.some((write) => write.provider_id === row.provider_id));
			supabase.tables.model_discovery_pricing_pages = [...kept, ...saved];
			const cohereChanged = summary.pricingTableMonitor.providerChanges.some((source) => source.providerId === "cohere");
			return { cohereChanged, fingerprint: cohereRow()?.fingerprint };
		}

		it("reports a new version once and stays quiet when the page switches between known versions", async () => {
			const first = await sweep(versionA);
			expect(first.cohereChanged).toBe(false);

			const second = await sweep(versionB);
			expect(second.cohereChanged).toBe(true);
			expect(cohereRow()?.recent_fingerprints).toEqual([first.fingerprint]);

			expect((await sweep(versionA)).cohereChanged).toBe(false);
			expect(cohereRow()).toMatchObject({ fingerprint: first.fingerprint, recent_fingerprints: [second.fingerprint] });
			expect((await sweep(versionB)).cohereChanged).toBe(false);

			// A price not seen before is still reported.
			expect((await sweep(versionC)).cohereChanged).toBe(true);
		});

		it("keeps the history unchanged until the alert for a new version is delivered", async () => {
			const first = await sweep(versionA);
			supabase.bindings = { DISCORD_WEBHOOK_URL: discordWebhook };
			const discordCalls = () => fetchMock.calls.filter((call) => call.url.startsWith(discordWebhook));

			discordStatus = 500;
			expect((await sweep(versionB, true)).cohereChanged).toBe(true);
			expect(discordCalls().length).toBeGreaterThan(0);
			expect(cohereRow()).toMatchObject({ fingerprint: first.fingerprint, recent_fingerprints: [] });

			discordStatus = 204;
			const delivered = discordCalls().length;
			const second = await sweep(versionB, true);
			expect(second.cohereChanged).toBe(true);
			expect(discordCalls().length).toBeGreaterThan(delivered);
			expect(cohereRow()).toMatchObject({ fingerprint: second.fingerprint, recent_fingerprints: [first.fingerprint] });
			expect(second.fingerprint).not.toBe(first.fingerprint);
		});

		it("stores the delivered alert's text on the run row", async () => {
			await sweep(versionA);
			supabase.bindings = { DISCORD_WEBHOOK_URL: discordWebhook };
			await sweep(versionB, true);

			const finished = writes("model_discovery_runs", "update")
				.map((call) => call.args[0] as { status?: string; summary?: { alert?: { changes?: string } } })
				.find((row) => row.status && row.summary);
			expect(finished?.summary?.alert?.changes).toContain("$5.75");
		});

		it("stores no alert when nothing was sent", async () => {
			await sweep(versionA);
			const finished = writes("model_discovery_runs", "update")
				.map((call) => call.args[0] as { status?: string; summary?: Record<string, unknown> })
				.find((row) => row.status && row.summary);
			expect(finished?.summary).toBeDefined();
			expect(finished?.summary?.alert).toBeUndefined();
		});
	});

	it("prunes quiet runs after the normal window and alerted runs after the longer one", async () => {
		const calls: Array<{ method: string; args: unknown[] }> = [];
		const { getSupabaseAdmin } = await import("@/runtime/env");
		const client = getSupabaseAdmin() as unknown as { from: (table: string) => unknown };
		const originalFrom = client.from;
		client.from = (table: string) => {
			const builder = originalFrom(table) as Record<string, (...args: unknown[]) => unknown>;
			if (table !== "model_discovery_runs") return builder;
			const recorded: Record<string, unknown> = new Proxy({}, {
				get(_target, prop: string) {
					const value = builder[prop];
					if (prop === "then" || typeof value !== "function") return value;
					return (...args: unknown[]) => {
						calls.push({ method: prop, args });
						value(...args);
						return recorded;
					};
				},
			});
			return recorded;
		};
		try {
			await runModelDiscoveryJob({ trigger: "scheduled", source: "test", scheduledAtIso: "2026-11-17T00:00:00.000Z", notify: false, prune: true });
		} finally {
			client.from = originalFrom;
		}

		const ltCutoffs = calls.filter((call) => call.method === "lt").map((call) => call.args[1] as string);
		expect(calls.some((call) => call.method === "is" && call.args[0] === "summary->alert" && call.args[1] === null)).toBe(true);
		expect(ltCutoffs.length).toBeGreaterThanOrEqual(2);
		const days = ltCutoffs.map((iso) => Math.round((Date.now() - Date.parse(iso)) / 86_400_000)).sort((a, b) => a - b);
		expect(days.slice(-2)).toEqual([5, 60]);
	});
});
