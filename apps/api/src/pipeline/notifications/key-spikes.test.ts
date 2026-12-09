import { beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
	rpc: { data: null as unknown, error: null as unknown },
	keys: [] as Array<{ id: string; kid: string | null }>,
	versions: [] as Array<[string, string]>,
	deleted: [] as string[],
}));

vi.mock("@/runtime/env", () => ({
	getSupabaseAdmin: () => ({
		rpc: async () => state.rpc,
		from: () => ({ select: () => ({ in: async () => ({ data: state.keys, error: null }) }) }),
	}),
	getCache: () => ({ delete: async (key: string) => { state.deleted.push(key); } }),
}));
vi.mock("@/core/kv", () => ({ setKeyVersion: async (scope: string, value: string) => { state.versions.push([scope, value]); return 1; } }));

import { parseKeySpikeSweep, renderKeySpikeEmail, runKeySpikeSweep } from "./key-spikes";

beforeEach(() => {
	state.rpc = { data: { alerts: 0, paused: [] }, error: null };
	state.keys = [];
	state.versions = [];
	state.deleted = [];
});

describe("runKeySpikeSweep", () => {
	it("drops paused keys from the gateway's key cache", async () => {
		state.rpc = { data: { alerts: 1, paused: ["key-1"] }, error: null };
		state.keys = [{ id: "key-1", kid: "kid-1" }];
		expect(await runKeySpikeSweep()).toEqual({ alerts: 1, paused: ["key-1"], invalidated: 1, invalidationFailed: 0 });
		expect(state.versions).toEqual([["id", "key-1"], ["kid", "kid-1"]]);
		expect(state.deleted).toEqual(["gateway:key:kid-1"]);
	});

	it("does nothing to the cache when nothing was paused, and fails loudly when the sweep fails", async () => {
		expect(await runKeySpikeSweep()).toEqual({ alerts: 0, paused: [], invalidated: 0, invalidationFailed: 0 });
		state.rpc = { data: null, error: { message: "timeout" } };
		await expect(runKeySpikeSweep()).rejects.toThrow("key_spike_sweep_failed");
	});

	it("reads only well-formed results", () => {
		expect(parseKeySpikeSweep({ alerts: "x", paused: ["a", 3, ""] })).toEqual({ alerts: 0, paused: ["a"] });
		expect(parseKeySpikeSweep(null)).toEqual({ alerts: 0, paused: [] });
	});
});

describe("renderKeySpikeEmail", () => {
	const payload = { action: "paused", workspace_id: "11111111-1111-1111-1111-111111111111", key_id: "a0000000-0000-0000-0000-000000000001", key_name: "Production", key_prefix: "aistats_v1_sk_old", workspace_name: "Acme", recent_usd: 150, baseline_usd: 1.85 };

	it("says the key was paused, by how much, and links to turn it back on", () => {
		const email = renderKeySpikeEmail(payload);
		expect(email.subject).toBe("Paused: Production spent $150.00 in an hour");
		expect(email.text).toContain("against a usual $1.85 an hour, so Phaseo paused it");
		expect(email.text).toContain("https://phaseo.app/settings/keys/Production?workspaceId=11111111-1111-1111-1111-111111111111&prefix=aistats_v1_sk_old");
	});

	it("alerts without pausing", () => {
		const email = renderKeySpikeEmail({ ...payload, action: "alert", recent_usd: 30 });
		expect(email.subject).toBe("Unusual spend: Production spent $30.00 in an hour");
		expect(email.text).toContain("It is still working.");
	});

	it("escapes the key and workspace names", () => {
		const email = renderKeySpikeEmail({ ...payload, key_name: "<b>x</b>", workspace_name: "<i>y</i>" });
		expect(email.html).not.toMatch(/<b>x|<i>y/);
	});
});
