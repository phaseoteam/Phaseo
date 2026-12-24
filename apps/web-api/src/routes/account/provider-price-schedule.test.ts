import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { Env } from "@/env";
import { ProviderPriceSchedule } from "./provider-price-schedule";
import { scheduleSchema, type Scheduled } from "./provider-hub-schedule";

const { access, catalog, publish } = vi.hoisted(() => ({ access: vi.fn(), catalog: vi.fn(), publish: vi.fn() }));
vi.mock("./settings-provider-catalog", () => ({
	providerAccess: access,
	readProviderCatalog: catalog,
	catalogEditsBlocked: async () => false,
}));
vi.mock("@/data/supabase", () => ({ getDataClient: () => ({}) }));
vi.mock("./provider-hub-pricing", async (importOriginal) => ({
	...(await importOriginal<typeof import("./provider-hub-pricing")>()),
	publishPrices: publish,
}));

const now = Date.parse("2026-08-08T00:00:00Z");
const version = new Date(now).toISOString();
const before = { input: 1, output: 2, cache: null };
const change = {
	model: "lab/model",
	tier: "standard",
	before,
	after: { ...before, input: 0.5 },
	version,
	at: now + 60000,
	until: now + 120000,
};
function setup() {
	let rows: Scheduled[] = [];
	let alarm: number | null = null;
	const storage = {
		get: async () => structuredClone(rows),
		transaction: async (fn: (tx: unknown) => Promise<void>) =>
			fn({
				put: async (_: string, jobs: Scheduled[]) => {
					rows = structuredClone(jobs);
				},
				setAlarm: async (at: number) => {
					alarm = at;
				},
				deleteAlarm: async () => {
					alarm = null;
				},
			}),
	};
	const env = { PROVIDER_HUB_PUBLISH_ENABLED: "true" } as Env;
	const worker = new ProviderPriceSchedule(
		{ storage, blockConcurrencyWhile: (fn: () => Promise<void>) => fn() } as unknown as DurableObjectState,
		env,
	);
	const send = (change?: unknown) =>
		worker.fetch(
			new Request("https://schedule.internal/", {
				method: "POST",
				body: JSON.stringify({ slug: "lab", actor: "owner", change }),
			}),
		);
	const tick = async (at = alarm!) => {
		vi.setSystemTime(at);
		await worker.alarm();
	};
	return { send, tick, env, read: () => rows[0], alarm: () => alarm };
}
beforeEach(() => {
	vi.useFakeTimers();
	vi.setSystemTime(now);
	access.mockResolvedValue({ linkStatus: "active", isAdmin: false });
	catalog.mockResolvedValue({ source: { catalog_version: version } });
	publish.mockResolvedValue("applied");
});
afterEach(() => {
	vi.useRealTimers();
	vi.resetAllMocks();
});
it("only accepts global changes and cancels before publication", async () => {
	expect(scheduleSchema.safeParse({ ...change, pct: 5 }).success).toBe(false);
	const { send, read, alarm } = setup();
	const res = await send(change);
	expect(await res.text()).not.toContain("owner");
	expect((await send(change)).status).toBe(409);
	expect(alarm()).toBe(change.at);
	await send({ cancel: read().id });
	expect(read().status).toBe("cancelled");
	expect(alarm()).toBeNull();
	expect(publish).not.toHaveBeenCalled();
});
it.each(["revoked", "stale", "disabled", "expired"])("fails closed if %s", async (reason) => {
	const { send, env, read, tick, alarm } = setup();
	await send(change);
	if (reason === "revoked") access.mockResolvedValue(null);
	if (reason === "stale") catalog.mockResolvedValue({ source: { catalog_version: "changed" } });
	if (reason === "disabled") env.PROVIDER_HUB_PUBLISH_ENABLED = "false";
	await tick(reason === "expired" ? change.until : change.at);
	expect(publish).not.toHaveBeenCalled();
	expect(read().status).toBe("failed");
	expect(alarm()).toBeNull();
});
it.each([true, false])("restores rates only with the committed version (intervening edit %s)", async (edited) => {
	const { send, tick, read, alarm } = setup();
	const newVersion = new Date(change.at).toISOString();
	catalog
		.mockResolvedValueOnce({ source: { catalog_version: version } })
		.mockResolvedValue({ source: { catalog_version: newVersion } });
	await send(change);
	await tick();
	expect(read()).toMatchObject({ status: "restoring", before: change.after, after: before, version: newVersion });
	expect((await send({ cancel: read().id })).status).toBe(409);
	if (edited) catalog.mockResolvedValue({ source: { catalog_version: "changed" } });
	await tick();
	expect(read().status).toBe(edited ? "restoreFailed" : "applied");
	expect(publish).toHaveBeenCalledTimes(edited ? 1 : 2);
	expect(alarm()).toBeNull();
});

it("only restores the stored baseline, rechecks permission, and keeps the alarm on rejection", async () => {
	const { send, read, tick, alarm } = setup();
	const updated = { source: { catalog_version: new Date(change.at).toISOString() } };
	catalog.mockResolvedValueOnce({ source: { catalog_version: version } }).mockResolvedValue(updated);
	await send(change);
	const restore = { restore: read().id };
	expect(scheduleSchema.safeParse(restore).success).toBe(true);
	expect(scheduleSchema.safeParse({ ...restore, after: change.after }).success).toBe(false);
	expect((await send(restore)).status).toBe(409);
	await tick();
	access.mockResolvedValueOnce(null);
	expect((await send(restore)).status).toBe(409);
	expect(alarm()).toBe(change.until);
	expect(read().status).toBe("restoring");
	publish.mockResolvedValueOnce("pending");
	expect((await send(restore)).status).toBe(200);
	expect(publish.mock.calls.at(-1)?.at(-1)).toMatchObject({ before: change.after, after: change.before });
	expect(read().status).toBe("pending");
	expect(alarm()).toBeNull();
	expect((await send(restore)).status).toBe(409);
	expect(publish).toHaveBeenCalledTimes(2);
});
