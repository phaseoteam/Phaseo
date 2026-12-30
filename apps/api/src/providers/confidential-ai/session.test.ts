import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { GatewayBindings } from "@/runtime/env.types";
import { ConfidentialSession } from "./session";

const { attest, health } = vi.hoisted(() => ({ attest: vi.fn(), health: vi.fn() }));
vi.mock("./attest", () => ({ attest }));
vi.mock("./holder", () => ({ openSession: async () => ({ fetch: health, close: vi.fn() }) }));

const env = {
	CONFIDENTIAL_AI_OPERATOR_KEYS: "operator",
	CONFIDENTIAL_AI_TA_IMAGES: "images",
	CONFIDENTIAL_AI_SESSION_KEY: btoa("a".repeat(32)),
} as GatewayBindings;

function fixture() {
	const records = new Map();
	const storage = {
		get: async (key: string) => records.get(key),
		delete: async (key: string) => records.delete(key),
		put: async (key: string, value: unknown) => records.set(key, value),
		transaction: async (fn: Function) => fn(storage),
		setAlarm: vi.fn(),
	};
	const create = (bindings = env) => new ConfidentialSession({ storage } as unknown as DurableObjectState, bindings);
	return { records, storage, create };
}

describe("ConfidentialSession", () => {
	beforeEach(() => {
		vi.useFakeTimers();
		vi.setSystemTime(1800000000000);
		attest.mockImplementation(async () => ({
			sessionId: crypto.randomUUID(), requestSecret: "private-fixture", establishedAt: Date.now() / 1000,
			maxAgeSeconds: 18000, idleTtlSeconds: 300,
		}));
		health.mockImplementation(async () => new Response('{"status":"ok"}'));
	});
	afterEach(() => {
		vi.useRealTimers();
		vi.resetAllMocks();
	});

	it("coalesces cold lookups, restores encrypted state, and keeps it alive past the idle limit", async () => {
		const { create, records, storage } = fixture();
		const obj = create();
		const responses = await Promise.all([obj.fetch(), obj.fetch()]);
		const first = await responses[0].text();
		expect(await responses[1].text()).toEqual(first);
		expect(attest).toHaveBeenCalledTimes(1);
		expect(JSON.stringify(records.get("session"))).not.toContain("private-fixture");
		expect(storage.setAlarm).toHaveBeenCalledWith(Date.now() + 180000);
		vi.advanceTimersByTime(180000);
		await create().alarm();
		expect(health).toHaveBeenCalledWith("/health", expect.anything());
		vi.advanceTimersByTime(130000);
		expect(await (await create().fetch()).text()).toEqual(first);
		expect(attest).toHaveBeenCalledTimes(1);
	});

	it("reverifies after an idle lapse, changed trust anchors or failed heartbeat", async () => {
		const { create } = fixture();
		await create().fetch();
		vi.advanceTimersByTime(301000);
		await create().fetch();
		const next = create({ ...env, CONFIDENTIAL_AI_OPERATOR_KEYS: "new" });
		await next.fetch();
		health.mockRejectedValueOnce(new Error("channel_error"));
		await next.alarm();
		expect(attest).toHaveBeenCalledTimes(4);
	});

	it("renews ten minutes before absolute expiry even with successful keepalives", async () => {
		const { create } = fixture();
		const obj = create();
		await obj.fetch();
		for (let elapsed = 0; elapsed < 290; elapsed += 3) {
			vi.advanceTimersByTime(Math.min(3, 290 - elapsed) * 60000);
			await obj.alarm();
		}
		expect(attest).toHaveBeenCalledTimes(2);
	});

	it("evicts only the channel rejected by the router", async () => {
		const obj = fixture().create();
		const old = await (await obj.fetch()).json<{ sessionId: string }>();
		const reject = () => obj.fetch(new Request("https://session.internal/", { method: "POST", body: old.sessionId }));
		await reject();
		const fresh = await (await obj.fetch()).text();
		expect(fresh).not.toContain(old.sessionId);
		await reject();
		expect(await (await obj.fetch()).text()).toBe(fresh);
	});

	it("fails closed on invalid configuration and failed attestation", async () => {
		const { create, records } = fixture();
		expect(() => create({} as GatewayBindings)).toThrow("unconfigured");
		attest.mockRejectedValueOnce(new Error("measurement_denied"));
		await expect(create().fetch()).rejects.toThrow("measurement_denied");
		expect(records.size).toBe(0);
	});
});
