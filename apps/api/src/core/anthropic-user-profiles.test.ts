import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// tests/setup.ts stubs this module for every other suite.
vi.unmock("@core/anthropic-user-profiles");

type Op = [string, ...unknown[]];
type Query = { table: string; ops: Op[] };
type Result = { data: unknown; error: { message: string } | null };

const state = vi.hoisted(() => ({
	bindings: {} as Record<string, string | undefined>,
	queries: [] as { table: string; ops: [string, ...unknown[]][] }[],
	rpcCalls: [] as { name: string; args: unknown }[],
	respond: (_query: { table: string; ops: [string, ...unknown[]][] }): { data: unknown; error: { message: string } | null } => ({ data: null, error: null }),
	rpcResult: { data: true as unknown, error: null as { message: string } | null },
	background: [] as Promise<unknown>[],
	cache: new Map<string, unknown>(),
}));

vi.mock("@/runtime/env", () => ({
	getBindingsIfConfigured: () => state.bindings,
	dispatchBackground: (promise: Promise<unknown>) => {
		state.background.push(promise.catch(() => undefined));
	},
	getSupabaseAdmin: () => ({
		rpc: async (name: string, args: unknown) => {
			state.rpcCalls.push({ name, args });
			return state.rpcResult;
		},
		from: (table: string) => {
			const query: Query = { table, ops: [] };
			state.queries.push(query);
			const builder: Record<string, unknown> = {};
			for (const method of ["select", "update", "eq", "is", "neq", "maybeSingle"]) {
				builder[method] = (...args: unknown[]) => {
					query.ops.push([method, ...args]);
					return builder;
				};
			}
			builder.then = (resolve: (value: Result) => unknown, reject: (reason: unknown) => unknown) =>
				Promise.resolve(state.respond(query)).then(resolve, reject);
			return builder;
		},
	}),
}));

vi.mock("@core/tiered-cache", () => ({
	tieredRead: async (options: { key: string; loader: () => Promise<unknown> }) => {
		if (state.cache.has(options.key)) return state.cache.get(options.key);
		const value = await options.loader();
		state.cache.set(options.key, value);
		return value;
	},
	writeTiered: async (options: { key: string }, value: unknown) => {
		state.cache.set(options.key, value);
	},
}));

import {
	ANTHROPIC_USER_PROFILE_HEADER,
	__resetAnthropicUserProfilesForTests,
	anthropicUserProfileCacheKey,
	anthropicUserProfileHeaders,
	isAnthropicClaudeModel,
	prefetchAnthropicUserProfile,
	provisionAnthropicUserProfile,
	syncAnthropicUserProfileEnforcement,
} from "./anthropic-user-profiles";

const WORKSPACE = "11111111-1111-4111-8111-111111111111";
const PROFILE = "uprof_011CZkZCu8hGbp5mYRQgUmz9";

const enabled = () => {
	state.bindings = { ANTHROPIC_API_KEY: "sk-ant-test" };
};

const hasOp = (query: Query, ...op: Op) => query.ops.some((entry) => JSON.stringify(entry) === JSON.stringify(op));
const updates = () => state.queries.filter((query) => query.ops.some(([method]) => method === "update"));

beforeEach(() => {
	state.bindings = {};
	state.queries = [];
	state.rpcCalls = [];
	state.background = [];
	state.cache.clear();
	state.rpcResult = { data: true, error: null };
	state.respond = () => ({ data: null, error: null });
	__resetAnthropicUserProfilesForTests();
});

afterEach(() => {
	vi.unstubAllGlobals();
});

describe("anthropicUserProfileHeaders", () => {
	it("does nothing without the gateway's Anthropic key", async () => {
		state.bindings = {};
		expect(await anthropicUserProfileHeaders({ providerId: "anthropic", keySource: "gateway", workspaceId: WORKSPACE })).toEqual({});
		expect(state.queries).toHaveLength(0);
	});

	it.each([
		["anthropic", "byok"],
		["anthropic-aws", "gateway"],
		["azure", "gateway"],
		["amazon-bedrock", "gateway"],
	])("leaves %s requests with a %s key unattributed", async (providerId, keySource) => {
		enabled();
		expect(await anthropicUserProfileHeaders({ providerId, keySource, workspaceId: WORKSPACE })).toEqual({});
		expect(state.queries).toHaveLength(0);
	});

	it.each(["anthropic", "anthropic-us"])("sends the stored profile on %s gateway-key requests", async (providerId) => {
		enabled();
		state.respond = () => ({ data: { profile_id: PROFILE, status: "active", enforcement_status: "unrestricted" }, error: null });
		expect(await anthropicUserProfileHeaders({ providerId, keySource: "gateway", workspaceId: WORKSPACE }))
			.toEqual({ [ANTHROPIC_USER_PROFILE_HEADER]: PROFILE });
		expect(state.background).toHaveLength(0);
	});

	it("serves a workspace without a profile unattributed and starts creating one, once per isolate", async () => {
		enabled();
		state.rpcResult = { data: false, error: null };
		const input = { providerId: "anthropic", keySource: "gateway", workspaceId: WORKSPACE };
		expect(await anthropicUserProfileHeaders(input)).toEqual({});
		expect(await anthropicUserProfileHeaders(input)).toEqual({});
		await Promise.all(state.background);
		expect(state.background).toHaveLength(1);
		expect(state.rpcCalls).toEqual([{ name: "claim_anthropic_user_profile_provisioning", args: { p_workspace_id: WORKSPACE } }]);
	});

	it("does not fail the request when the lookup fails", async () => {
		enabled();
		state.respond = () => ({ data: null, error: { message: "boom" } });
		vi.spyOn(console, "error").mockImplementation(() => undefined);
		expect(await anthropicUserProfileHeaders({ providerId: "anthropic", keySource: "gateway", workspaceId: WORKSPACE })).toEqual({});
	});
});

describe("prefetchAnthropicUserProfile", () => {
	it("warms the cache for Claude models so the executor does not wait on the read", async () => {
		enabled();
		state.respond = () => ({ data: { profile_id: PROFILE, status: "active", enforcement_status: "unrestricted" }, error: null });
		prefetchAnthropicUserProfile({ workspaceId: WORKSPACE, model: "anthropic/claude-opus-5.5" });
		await vi.waitFor(() => expect(state.cache.has(anthropicUserProfileCacheKey(WORKSPACE))).toBe(true));
		expect(await anthropicUserProfileHeaders({ providerId: "anthropic", keySource: "gateway", workspaceId: WORKSPACE }))
			.toEqual({ [ANTHROPIC_USER_PROFILE_HEADER]: PROFILE });
		expect(state.queries).toHaveLength(1);
	});

	it("never creates a profile itself", async () => {
		enabled();
		prefetchAnthropicUserProfile({ workspaceId: WORKSPACE, model: "anthropic/claude-opus-5.5" });
		await vi.waitFor(() => expect(state.cache.has(anthropicUserProfileCacheKey(WORKSPACE))).toBe(true));
		expect(state.background).toHaveLength(0);
		expect(state.rpcCalls).toHaveLength(0);
	});

	it.each([
		["a non-Claude model", { workspaceId: WORKSPACE, model: "openai/gpt-6.2" }, true],
		["another publisher's model named after Claude", { workspaceId: WORKSPACE, model: "someorg/claude-distill-8b" }, true],
		["no workspace", { workspaceId: null, model: "anthropic/claude-opus-5.5" }, true],
		["no Anthropic key", { workspaceId: WORKSPACE, model: "anthropic/claude-opus-5.5" }, false],
	])("does nothing for %s", async (_label, input, on) => {
		if (on) enabled();
		prefetchAnthropicUserProfile(input);
		await Promise.resolve();
		expect(state.queries).toHaveLength(0);
	});

	it("swallows a failed read", async () => {
		enabled();
		state.respond = () => ({ data: null, error: { message: "boom" } });
		prefetchAnthropicUserProfile({ workspaceId: WORKSPACE, model: "claude-opus-5-5" });
		await vi.waitFor(() => expect(state.queries).toHaveLength(1));
	});
});

describe("isAnthropicClaudeModel", () => {
	it.each([
		["anthropic/claude-opus-5.5", true],
		["Anthropic/claude-haiku-5.5", true],
		["claude-opus-5-5", true],
		["someorg/claude-distill-8b", false],
		["openai/gpt-6.2", false],
		["my-claude-clone", false],
		["", false],
	])("%s → %s", (model, expected) => {
		expect(isAnthropicClaudeModel(model)).toBe(expected);
	});
});

describe("provisionAnthropicUserProfile", () => {
	it("does not call Anthropic without the claim", async () => {
		enabled();
		state.rpcResult = { data: false, error: null };
		const fetchMock = vi.fn();
		vi.stubGlobal("fetch", fetchMock);
		expect(await provisionAnthropicUserProfile(WORKSPACE)).toBeNull();
		expect(fetchMock).not.toHaveBeenCalled();
	});

	it("creates a passthrough profile, stores it and refreshes the cache", async () => {
		enabled();
		vi.spyOn(console, "log").mockImplementation(() => undefined);
		const fetchMock = vi.fn().mockResolvedValue(Response.json({
			type: "user_profile",
			id: PROFILE,
			access_type: "passthrough",
			enforcement_status: "unrestricted",
			enforcement_actions: [],
		}));
		vi.stubGlobal("fetch", fetchMock);

		expect(await provisionAnthropicUserProfile(WORKSPACE)).toBe(PROFILE);

		const [url, init] = fetchMock.mock.calls[0];
		expect(url).toBe("https://api.anthropic.com/v1/user_profiles");
		expect(init.method).toBe("POST");
		expect(init.headers).toMatchObject({ "x-api-key": "sk-ant-test", "anthropic-version": "2026-10-21" });
		expect(JSON.parse(init.body)).toEqual({ access_type: "passthrough", external_user_details: { reference_id: WORKSPACE } });

		const [store] = updates();
		expect(store.table).toBe("workspace_anthropic_user_profiles");
		expect(store.ops[0]).toEqual(["update", expect.objectContaining({ profile_id: PROFILE, status: "active", last_error: null })]);
		expect(hasOp(store, "eq", "workspace_id", WORKSPACE)).toBe(true);
		expect(hasOp(store, "is", "profile_id", null)).toBe(true);
		expect(state.cache.get(anthropicUserProfileCacheKey(WORKSPACE))).toEqual({ profileId: PROFILE, enforcementStatus: "unrestricted" });
	});

	it("marks the claim failed when Anthropic rejects the create", async () => {
		enabled();
		vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response("{\"error\":{\"type\":\"rate_limit_error\"}}", { status: 429 })));
		await expect(provisionAnthropicUserProfile(WORKSPACE)).rejects.toThrow("anthropic_user_profile_create_failed:429");
		const [failed] = updates();
		expect(failed.ops[0]).toEqual(["update", expect.objectContaining({ status: "failed" })]);
		expect(state.cache.size).toBe(0);
	});

	it("rejects a response without a uprof_ id", async () => {
		enabled();
		vi.stubGlobal("fetch", vi.fn().mockResolvedValue(Response.json({ id: "nope" })));
		await expect(provisionAnthropicUserProfile(WORKSPACE)).rejects.toThrow("anthropic_user_profile_invalid_id");
	});
});

describe("syncAnthropicUserProfileEnforcement", () => {
	it("follows next_page, records open actions and clears profiles that are no longer enforced", async () => {
		enabled();
		vi.spyOn(console, "warn").mockImplementation(() => undefined);
		const banned = {
			id: PROFILE,
			enforcement_status: "banned",
			enforcement_actions: [{ type: "ban", id: "enac_1", reason: "usage_policy_violation", action: null, opened_at: "2026-11-30T00:00:00Z", expires_at: null }],
		};
		const fetchMock = vi.fn()
			// A filtered page may be empty and still carry a cursor.
			.mockResolvedValueOnce(Response.json({ data: [], next_page: "page_2" }))
			.mockResolvedValueOnce(Response.json({ data: [banned], next_page: null }));
		vi.stubGlobal("fetch", fetchMock);
		const otherWorkspace = "22222222-2222-4222-8222-222222222222";
		const otherProfile = "uprof_previouslyRestricted";
		state.respond = (query) => {
			if (hasOp(query, "neq", "enforcement_status", "unrestricted")) {
				return { data: [{ workspace_id: otherWorkspace, profile_id: otherProfile, enforcement_status: "restricted" }], error: null };
			}
			if (hasOp(query, "eq", "profile_id", PROFILE)) return { data: [{ workspace_id: WORKSPACE }], error: null };
			return { data: null, error: null };
		};

		expect(await syncAnthropicUserProfileEnforcement()).toEqual({ enforced: 1, updated: 1, cleared: 1, unknownProfiles: 0 });

		const firstUrl = new URL(fetchMock.mock.calls[0][0]);
		expect(firstUrl.searchParams.getAll("enforcement_status[]")).toEqual(["pending", "restricted", "banned"]);
		expect(firstUrl.searchParams.get("limit")).toBe("100");
		expect(new URL(fetchMock.mock.calls[1][0]).searchParams.get("page")).toBe("page_2");

		const [record, clear] = updates();
		expect(record.ops[0]).toEqual(["update", expect.objectContaining({ enforcement_status: "banned", enforcement_actions: banned.enforcement_actions })]);
		expect(clear.ops[0]).toEqual(["update", expect.objectContaining({ enforcement_status: "unrestricted", enforcement_actions: [] })]);
		expect(hasOp(clear, "eq", "workspace_id", otherWorkspace)).toBe(true);
		expect(state.cache.get(anthropicUserProfileCacheKey(WORKSPACE))).toEqual({ profileId: PROFILE, enforcementStatus: "banned" });
		expect(state.cache.get(anthropicUserProfileCacheKey(otherWorkspace))).toEqual({ profileId: otherProfile, enforcementStatus: "unrestricted" });
	});

	it("does nothing without the gateway's Anthropic key", async () => {
		state.bindings = {};
		const fetchMock = vi.fn();
		vi.stubGlobal("fetch", fetchMock);
		expect(await syncAnthropicUserProfileEnforcement()).toEqual({ enforced: 0, updated: 0, cleared: 0, unknownProfiles: 0 });
		expect(fetchMock).not.toHaveBeenCalled();
	});
});
