import { Hono } from "hono";
import { beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
	guardrailRows: [] as Array<Record<string, unknown> | null>,
	deleteCalls: [] as Array<{ table: string; filters: Array<{ column: string; value: unknown }> }>,
	policyVersionBumps: [] as string[],
	keyGuardrailDeleteError: null as { message: string } | null,
	audit: vi.fn(),
}));

function json(body: unknown, status = 200, headers: Record<string, string> = {}) {
	return new Response(JSON.stringify(body), {
		status,
		headers: {
			"Content-Type": "application/json",
			...headers,
		},
	});
}

function rowMatchesFilters(row: Record<string, unknown> | null, filters: Array<{ column: string; value: unknown }>) {
	return Boolean(row) && filters.every((filter) => row?.[filter.column] === filter.value);
}

function buildSupabaseMock() {
	return {
		from(table: string) {
			if (table === "workspace_guardrails") {
				const filters: Array<{ column: string; value: unknown }> = [];
				return {
					select: () => ({
						eq: (column: string, value: unknown) => {
							filters.push({ column, value });
							return {
								eq: (nextColumn: string, nextValue: unknown) => {
									filters.push({ column: nextColumn, value: nextValue });
									return {
										in: (column: string, kinds: string[]) => ({
											maybeSingle: async () => {
												const index = state.guardrailRows.findIndex((row) =>
													rowMatchesFilters(row, filters) && column === "kind" && kinds.includes(String(row?.kind ?? "access")),
												);
												return {
													data: index >= 0 ? state.guardrailRows.splice(index, 1)[0] : null,
													error: null,
												};
											},
										}),
									};
								},
							};
						},
					}),
					delete: () => {
						const deleteFilters: Array<{ column: string; value: unknown }> = [];
						state.deleteCalls.push({ table, filters: deleteFilters });
						const query: any = {
							eq: (column: string, value: unknown) => {
								deleteFilters.push({ column, value });
								return deleteFilters.length >= 2 ? Promise.resolve({ error: null }) : query;
							},
						};
						return query;
					},
				};
			}

			if (table === "key_guardrails" || table === "workspace_member_guardrails") {
				return {
					delete: () => {
						const filters: Array<{ column: string; value: unknown }> = [];
						state.deleteCalls.push({ table, filters });
						const query: any = {
							eq: (column: string, value: unknown) => {
								filters.push({ column, value });
								return query;
							},
							then: (resolve: (value: { error: { message: string } | null }) => unknown) =>
								resolve({ error: table === "key_guardrails" ? state.keyGuardrailDeleteError : null }),
						};
						return query;
					},
				};
			}

			// The management key acts as its creator, an admin of the workspace.
			if (table === "workspace_members") {
				const membership: any = { select: () => membership, eq: () => membership, maybeSingle: async () => ({ data: { role: "admin" }, error: null }) };
				return membership;
			}
			throw new Error(`Unexpected table: ${table}`);
		},
	};
}

vi.mock("@/runtime/env", () => ({
	getSupabaseAdmin: () => buildSupabaseMock(),
}));

vi.mock("@/pipeline/before/guards", () => ({
	guardManagementAuth: vi.fn(async () => ({
		ok: true,
		value: {
			workspaceId: "ws_attacker",
			apiKeyId: "mgmt_1",
			authMethod: "api_key",
			userId: "user_1",
			scopes: ["guardrails:delete"],
		},
	})),
}));

vi.mock("@/pipeline/before/workspacePolicy", () => ({
	bumpWorkspacePolicyVersion: vi.fn(async (workspaceId: string) => {
		state.policyVersionBumps.push(workspaceId);
		return 1;
	}),
}));

vi.mock("@/lib/audit/workspaceAudit", () => ({
	recordWorkspaceAuditEvent: state.audit,
}));

vi.mock("@/routes/utils", () => ({
	json,
	withRuntime: (handler: (req: Request) => Promise<Response>) => async (c: any) => handler(c.req.raw),
}));

describe("guardrail management security", () => {
	beforeEach(() => {
		state.guardrailRows.length = 0;
		state.deleteCalls.length = 0;
		state.policyVersionBumps.length = 0;
		state.keyGuardrailDeleteError = null;
		state.audit.mockReset().mockResolvedValue(true);
		vi.resetModules();
	});

	it("does not delete dependent guardrail rows before workspace ownership is proven", async () => {
		state.guardrailRows.push({ id: "gr_victim", workspace_id: "ws_victim", name: "Victim" });

		const { guardrailsRoutes } = await import("./guardrails");
		const response = await guardrailsRoutes.request("https://example.com/gr_victim", { method: "DELETE" });
		const body = await response.json();

		expect(response.status).toBe(404);
		expect(body).toMatchObject({ error: "not_found" });
		expect(state.deleteCalls).toEqual([]);
	});

	it.each(["rate", "spend"])("does not delete %s policies through the guardrails route", async (kind) => {
		state.guardrailRows.push({ id: "gr_policy", workspace_id: "ws_attacker", kind });
		const { guardrailsRoutes } = await import("./guardrails");
		const response = await guardrailsRoutes.request("https://example.com/gr_policy", { method: "DELETE" });
		expect(response.status).toBe(404);
		expect(state.deleteCalls).toEqual([]);
	});

	it("returns 409 for the Slack agent's locked guardrail and deletes nothing else", async () => {
		state.guardrailRows.push({ id: "gr_slack", workspace_id: "ws_attacker", name: "Slack agent" });
		state.keyGuardrailDeleteError = { message: "slack_agent_guardrail_protected" };

		const { guardrailsRoutes } = await import("./guardrails");
		const response = await guardrailsRoutes.request("https://example.com/gr_slack", { method: "DELETE" });
		const body = await response.json();

		expect(response.status).toBe(409);
		expect(body).toMatchObject({ error: "guardrail_protected" });
		expect(body.message).toContain("Uninstall the Slack agent");
		expect(state.deleteCalls.map((call) => call.table)).toEqual(["key_guardrails"]);
		expect(state.policyVersionBumps).toEqual([]);
		expect(state.audit).not.toHaveBeenCalled();
	});

	it("returns 409 when replacing the locked guardrail's keys, without reporting a replacement", async () => {
		state.guardrailRows.push({ id: "gr_slack", workspace_id: "ws_attacker", name: "Slack agent" });
		state.keyGuardrailDeleteError = { message: "slack_agent_guardrail_protected" };
		const { guardManagementAuth } = await import("@/pipeline/before/guards");
		vi.mocked(guardManagementAuth).mockResolvedValueOnce({
			ok: true,
			value: { workspaceId: "ws_attacker", apiKeyId: "mgmt_1", authMethod: "api_key", userId: "user_1", scopes: ["guardrails:write"] },
		} as any);

		const { guardrailsRoutes } = await import("./guardrails");
		// Mounted as in production: the handler reads the id after the "guardrails" segment.
		const app = new Hono().route("/v1/guardrails", guardrailsRoutes);
		const response = await app.request("https://example.com/v1/guardrails/gr_slack/keys", {
			method: "PUT",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({ key_ids: [] }),
		});

		expect(response.status).toBe(409);
		expect(await response.json()).toMatchObject({ error: "guardrail_protected" });
		expect(state.policyVersionBumps).toEqual([]);
		expect(state.audit).not.toHaveBeenCalled();
	});

	it("returns 409 for the workspace baseline guardrail", async () => {
		state.guardrailRows.push({ id: "gr_baseline", workspace_id: "ws_attacker", name: "Workspace baseline" });
		state.keyGuardrailDeleteError = { message: "workspace_baseline_guardrail_protected" };

		const { guardrailsRoutes } = await import("./guardrails");
		const response = await guardrailsRoutes.request("https://example.com/gr_baseline", { method: "DELETE" });
		const body = await response.json();

		expect(response.status).toBe(409);
		expect(body).toMatchObject({ error: "guardrail_protected" });
		expect(body.message).toContain("workspace baseline");
		expect(state.policyVersionBumps).toEqual([]);
		expect(state.audit).not.toHaveBeenCalled();
	});

	it("still reports other database failures as server errors", async () => {
		state.guardrailRows.push({ id: "gr_owned", workspace_id: "ws_attacker", name: "Owned" });
		state.keyGuardrailDeleteError = { message: "connection reset" };

		const { guardrailsRoutes } = await import("./guardrails");
		const response = await guardrailsRoutes.request("https://example.com/gr_owned", { method: "DELETE" });

		expect(response.status).toBe(500);
	});

	it("cleans up dependent rows after the guardrail belongs to the caller workspace", async () => {
		state.guardrailRows.push({ id: "gr_owned", workspace_id: "ws_attacker", name: "Owned" });

		const { guardrailsRoutes } = await import("./guardrails");
		const response = await guardrailsRoutes.request("https://example.com/gr_owned", { method: "DELETE" });

		expect(response.status).toBe(200);
		expect(state.deleteCalls.map((call) => call.table)).toEqual([
			"key_guardrails",
			"workspace_member_guardrails",
			"workspace_guardrails",
		]);
		expect(state.deleteCalls[2].filters).toEqual([
			{ column: "workspace_id", value: "ws_attacker" },
			{ column: "id", value: "gr_owned" },
		]);
		expect(state.policyVersionBumps).toEqual(["ws_attacker"]);
		expect(state.audit).toHaveBeenCalledWith(
			expect.anything(),
			expect.objectContaining({
				workspaceId: "ws_attacker",
				action: "guardrail.deleted",
				targetType: "guardrail",
				targetId: "gr_owned",
			}),
		);
	});
});
