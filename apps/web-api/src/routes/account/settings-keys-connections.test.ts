import { Hono } from "hono";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Env } from "@/env";

const mocks = vi.hoisted(() => {
	const key: Record<string, unknown> = { id: "key-1", workspace_id: "workspace-1", name: "Production", status: "active", created_by: "user-1", connections_enabled: false };
	const update = vi.fn(() => ({ eq: () => ({ eq: async () => ({ error: null }) }) }));
	const client = { from: vi.fn(() => ({ select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: key, error: null }) }) }), update })) };
	return { key, client, update, user: "user-1", audit: vi.fn() };
});

vi.mock("@/auth/requireUser", () => ({ requireUser: async () => ({ id: mocks.user }) }));
vi.mock("@/data/supabase", () => ({ getDataClient: () => mocks.client }));
vi.mock("./context", () => ({ requireAccountWorkspace: async () => ({ workspaceId: "workspace-1", role: "admin", client: mocks.client }) }));
vi.mock("@/lib/audit/workspaceAudit", () => ({ recordWorkspaceAuditEvent: mocks.audit }));

import { accountSettingsKeysRouter } from "./settings-keys";
const app = new Hono<{ Bindings: Env }>().route("/", accountSettingsKeysRouter);

async function save(body: Record<string, unknown>) {
	return app.request("https://example.com/keys/key-1", {
		method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify(body),
	}, { PHASEO_CONTROL_KEY: "control-key", PHASEO_CONTROL_SECRET: "control-secret", GATEWAY_API_ORIGIN: "https://gateway.example" } as Env, { waitUntil: () => undefined, passThroughOnException: () => undefined } as unknown as ExecutionContext);
}

describe("per-key connections setting", () => {
	const fetchMock = vi.fn(async () => new Response("{}"));
	beforeEach(() => {
		vi.clearAllMocks();
		mocks.user = "user-1";
		mocks.key.connections_enabled = false;
		vi.stubGlobal("fetch", fetchMock);
	});
	afterEach(() => vi.unstubAllGlobals());

	it("lets the key's creator turn it on, and refreshes the gateway's copy before answering", async () => {
		expect((await save({ connectionsEnabled: true })).status).toBe(200);
		expect(mocks.update).toHaveBeenCalledWith({ connections_enabled: true });
		expect(fetchMock).toHaveBeenCalledWith("https://gateway.example/v1/keys/key-1/invalidate", expect.objectContaining({ method: "POST" }));
		expect(mocks.audit).toHaveBeenCalledWith(mocks.client, expect.objectContaining({ metadata: expect.objectContaining({ changedFields: ["connections_enabled"] }) }));
	});

	it("refuses another admin turning it on, but lets them turn it off", async () => {
		mocks.user = "admin-2";
		const refused = await save({ connectionsEnabled: true });
		expect(refused.status).toBe(403);
		expect(await refused.json()).toMatchObject({ error: "connections_creator_only" });
		expect(mocks.update).not.toHaveBeenCalled();

		mocks.key.connections_enabled = true;
		expect((await save({ connectionsEnabled: false })).status).toBe(200);
		expect(mocks.update).toHaveBeenCalledWith({ connections_enabled: false });
	});

	it("rejects a non-boolean value", async () => {
		expect((await save({ connectionsEnabled: "yes" })).status).toBe(400);
		expect(mocks.update).not.toHaveBeenCalled();
	});
});
