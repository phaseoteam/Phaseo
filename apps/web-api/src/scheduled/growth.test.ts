import { afterEach, expect, it, vi } from "vitest";
import type { Env } from "@/env";
import { handleGrowthScheduledEvent } from "./growth";

const env = {
	ENV: "production", SUPABASE_URL: "https://example.supabase.co", SUPABASE_SERVICE_ROLE_KEY: "test",
	POSTHOG_PROJECT_API_KEY: "test", GROWTH_EXCLUDED_WORKSPACE_IDS: "demo",
} as Env;
const event = { scheduledTime: Date.parse("2026-12-24T03:37:00Z") } as ScheduledController;
const created_at = "2026-12-21T00:00:00Z";
const workspace_id = "customer-id";

afterEach(() => {
	vi.unstubAllGlobals();
	vi.restoreAllMocks();
});

it("publishes only aggregate UTC milestones, cohort activity and separate payments and subscriptions", async () => {
	const payment = { workspace_id, created_at, event_time: null, status: "Paid", amount_nanos: 5_000_000_000 };
	const tables: Record<string, unknown[]> = {
		users: [{ user_id: "private-user", created_at }],
		workspaces: [
			{ id: workspace_id, owner_user_id: "private-user", created_at },
			{ id: "demo", owner_user_id: "private-user", created_at },
			{ id: "internal", owner_user_id: "admin", created_at },
		],
		keys: [{ workspace_id, created_at }, { workspace_id, created_at }],
		gateway_requests: [{ workspace_id, created_at }, { workspace_id, created_at: "2026-12-22" }],
		credit_ledger: [payment, { ...payment, status: "succeeded" }, { ...payment, status: "pending" },
			{ ...payment, workspace_id: "internal" }, { ...payment, workspace_id: "demo" },
			{ ...payment, workspace_id: "internal", event_time: "2026-12-20" }],
		v2_private_usage_daily: ["2026-12-20","2026-12-21","2026-12-22"].map(usage_date => ({ workspace_id, usage_date })),
		workspace_addon_subscriptions: [{ workspace_id, quote_id: "quote" }, { workspace_id, quote_id: null }],
		workspace_enterprise_quotes: [{ id: "quote", monthly_price_cents: 1750 }],
	};
	const sent: string[] = [];
	vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
		const url = new URL(input instanceof Request ? input.url : String(input));
		if (url.hostname === "eu.i.posthog.com") {
			sent.push(String(init?.body));
			return Response.json({ status: "Ok" });
		}
		const table = url.pathname.split("/").pop()!;
		const next = Number(url.searchParams.get("offset")) > 0 || url.searchParams.getAll("workspace_id").some(value => value.startsWith("gt."));
		return Response.json(next ? [] : tables[table]);
	});
	await handleGrowthScheduledEvent(event, env);
	expect(sent).toHaveLength(1);
	expect(sent[0]).not.toMatch(/private-user|customer-id|demo|internal|quote/);
	const { batch } = JSON.parse(sent[0]);
	expect(batch).toHaveLength(12);
	expect(batch[0].properties).toMatchObject({
		week_start: "2026-12-21", signups: 1, new_workspaces: 1, first_keys: 1, first_requests: 1,
		first_topups: 1, topups_usd: 10, topups_30d_usd: 10, payers_30d: 1, mrr_usd: 17.5,
		unpriced_subscriptions: 1, activated_same_week: 1, paid_same_week: 1,
		active_workspaces: 1, previous_active: 1, returning_workspaces: 1, $process_person_profile: false,
	});
	expect(batch[1].properties).not.toHaveProperty("mrr_usd");
});

it("skips preview environments and unrelated cron ticks", async () => {
	const fetcher = vi.fn();
	vi.stubGlobal("fetch", fetcher);
	await handleGrowthScheduledEvent(event, { ...env, ENV: "staging" });
	await handleGrowthScheduledEvent({ scheduledTime: event.scheduledTime + 60000 } as ScheduledController, env);
	expect(fetcher).not.toHaveBeenCalled();
});

it("never publishes a partial snapshot or logs database error details", async () => {
	const log = vi.spyOn(console, "error").mockImplementation(() => {});
	const fetcher = vi.fn(async () => Response.json({ message: "private" }, { status: 400 }));
	vi.stubGlobal("fetch", fetcher);
	await handleGrowthScheduledEvent(event, env);
	expect(log).toHaveBeenCalledWith("growth_refresh_failed", expect.stringMatching(/^growth_/));
	expect(JSON.stringify(fetcher.mock.calls)).not.toContain("posthog.com");
});
