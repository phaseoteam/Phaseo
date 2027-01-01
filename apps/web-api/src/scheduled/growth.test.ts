import { afterEach, expect, it, vi } from "vitest";
import type { Env } from "@/env";
import { handleGrowthScheduledEvent } from "./growth";

const env = {
	ENV: "production", SUPABASE_URL: "https://example.supabase.co", SUPABASE_SERVICE_ROLE_KEY: "test",
	POSTHOG_PROJECT_API_KEY: "test",
} as Env;
const event = { scheduledTime: Date.parse("2026-12-24T03:37:00Z") } as ScheduledController;
const snapshots = Array.from({ length: 12 }, (_, i) => ({
	week_start: new Date(Date.parse("2026-12-21") - i * 7 * 86_400_000).toISOString().slice(0, 10),
	signups: 1, new_workspaces: 1, first_keys: 1, first_requests: 1, first_topups: 1,
	activated_same_week: 1, paid_same_week: 1, topups_usd: 10, topups_30d_usd: 10,
	payers_30d: 1, active_workspaces: 1, previous_active: 1, returning_workspaces: 1,
	mrr_usd: i === 0 ? 17.5 : null, unpriced_subscriptions: i === 0 ? 1 : null,
	workspace_id: "private-id",
}));

afterEach(() => {
	vi.unstubAllGlobals();
	vi.restoreAllMocks();
});

it.each([",", ", "])("fetches only aggregates and parses IDs separated by %j", async separator => {
	const ids = ["00000000-0000-4000-8000-000000000001", "00000000-0000-4000-8000-000000000002"];
	const fetcher = vi.fn(async (input: RequestInfo | URL, _init?: RequestInit) =>
		Response.json(String(input).includes("/rpc/") ? snapshots : { status: "Ok" }));
	vi.stubGlobal("fetch", fetcher);
	await handleGrowthScheduledEvent(event, { ...env, GROWTH_EXCLUDED_WORKSPACE_IDS: " ," + ids.join(separator) + ", " });
	expect(fetcher).toHaveBeenCalledTimes(2);
	const [read, send] = fetcher.mock.calls;
	expect(String(read[0])).toContain("/rest/v1/rpc/posthog_growth_weekly");
	expect(JSON.parse(String(read[1]?.body))).toEqual({
		p_as_of: new Date(event.scheduledTime).toISOString(), p_excluded: ids,
	});
	expect(String(send[0])).toBe("https://eu.i.posthog.com/batch/");
	const payload = String(send[1]?.body);
	expect(payload).not.toContain("private-id");
	expect(payload).not.toContain(ids[0]);
	const { batch } = JSON.parse(payload);
	expect(batch).toHaveLength(12);
	expect(batch[0].properties).toMatchObject({ mrr_usd: 17.5, topups_usd: 10, $process_person_profile: false });
	expect(batch[1].properties).not.toHaveProperty("mrr_usd");
});

it("rejects an incomplete result before capture", async () => {
	vi.spyOn(console, "error").mockImplementation(() => {});
	const fetcher = vi.fn(async () => Response.json(snapshots.slice(1)));
	vi.stubGlobal("fetch", fetcher);
	await handleGrowthScheduledEvent(event, env);
	expect(fetcher).toHaveBeenCalledTimes(1);
	expect(console.error).toHaveBeenCalledWith("growth_refresh_failed", "growth_invalid_snapshot");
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
