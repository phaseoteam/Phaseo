import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
	store: new Map<string, string>(),
	revision: "42" as unknown,
	rpcError: null as unknown,
	failCache: false,
}));

vi.mock("@/runtime/env", () => ({
	getSupabaseAdmin: () => ({
		rpc: async () => ({ data: mocks.revision, error: mocks.rpcError }),
	}),
	getCache: () => {
		if (mocks.failCache) throw new Error("no kv");
		return {
			get: async (key: string) => mocks.store.get(key) ?? null,
			put: async (key: string, value: string) => void mocks.store.set(key, value),
			delete: async (key: string) => void mocks.store.delete(key),
		};
	},
}));

import {
	PUBLIC_ANNOUNCEMENT_FULL_CHECK_MS,
	PUBLIC_ANNOUNCEMENT_GATE_KEY,
	readPublicAnnouncementGate,
	recordPublicAnnouncementCheck,
} from "./public-model-announcement-gate";

const NOW = 1_800_000_000_000;

describe("public model announcement gate", () => {
	beforeEach(() => {
		mocks.store.clear();
		mocks.revision = "42";
		mocks.rpcError = null;
		mocks.failCache = false;
	});

	it("runs the first check and skips after a quiet check at the same revision", async () => {
		const first = await readPublicAnnouncementGate(NOW);
		expect(first).toEqual({ skip: false, revision: "42" });
		await recordPublicAnnouncementCheck("42", true, NOW);
		expect(await readPublicAnnouncementGate(NOW + 60_000)).toEqual({ skip: true, revision: "42" });
	});

	it("runs again when the catalogue revision moves", async () => {
		await recordPublicAnnouncementCheck("42", true, NOW);
		mocks.revision = "43";
		expect(await readPublicAnnouncementGate(NOW + 60_000)).toEqual({ skip: false, revision: "43" });
	});

	it("runs the hourly full check even when nothing changed", async () => {
		await recordPublicAnnouncementCheck("42", true, NOW);
		expect(await readPublicAnnouncementGate(NOW + PUBLIC_ANNOUNCEMENT_FULL_CHECK_MS)).toEqual({ skip: false, revision: "42" });
	});

	it("clears the record when a check leaves work pending", async () => {
		await recordPublicAnnouncementCheck("42", true, NOW);
		await recordPublicAnnouncementCheck("42", false, NOW + 60_000);
		expect(mocks.store.has(PUBLIC_ANNOUNCEMENT_GATE_KEY)).toBe(false);
		expect(await readPublicAnnouncementGate(NOW + 120_000)).toEqual({ skip: false, revision: "42" });
	});

	it("runs the check when the revision or KV is unavailable", async () => {
		await recordPublicAnnouncementCheck("42", true, NOW);
		mocks.rpcError = { message: "down" };
		expect(await readPublicAnnouncementGate(NOW + 60_000)).toEqual({ skip: false, revision: null });
		mocks.rpcError = null;
		mocks.failCache = true;
		expect(await readPublicAnnouncementGate(NOW + 60_000)).toEqual({ skip: false, revision: null });
		await expect(recordPublicAnnouncementCheck("42", true, NOW)).resolves.toBeUndefined();
	});

	it("never records a quiet check without a revision", async () => {
		await recordPublicAnnouncementCheck(null, true, NOW);
		expect(mocks.store.size).toBe(0);
	});
});
