import { afterEach, describe, expect, it, vi } from "vitest";
import app from "@/index";

// Restricted mode on the team routes that do not resolve their workspace through
// requireAccountWorkspace (Codex review on #3877): a restricted workspace cannot be deleted, its
// invites cannot be removed or accepted, and its join requests cannot be decided. Leaving goes
// through requireAccountWorkspace and is refused too.

const env = {
	ENV: "development" as const,
	SUPABASE_URL: "https://example.supabase.co",
	SUPABASE_ANON_KEY: "anon-key",
	SUPABASE_SERVICE_ROLE_KEY: "service-role-key",
	HMAC_ENCRYPTION_KEY: btoa("0123456789abcdef0123456789abcdef"),
};
afterEach(() => vi.unstubAllGlobals());

function stubDatabase(restrictedAt: string | null) {
	const writes: string[] = [];
	vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
		const request = input instanceof Request ? input : new Request(String(input), init);
		const url = new URL(request.url);
		const path = url.pathname;
		if (request.method !== "GET" && request.method !== "HEAD" && path.startsWith("/rest/v1/")) writes.push(`${request.method} ${path}`);
		const rows = (body: unknown[]) => new Response(JSON.stringify(body), { status: 200 });
		if (path.includes("/auth/v1/user")) return new Response(JSON.stringify({ id: "owner-1" }), { status: 200 });
		if (path.endsWith("/users")) return rows([{ default_workspace_id: "personal-ws" }]);
		if (path.endsWith("/workspaces")) return rows([{ owner_user_id: "owner-1", restricted_at: restrictedAt, slug: "team", name: "Team" }]);
		if (path.endsWith("/wallets")) return rows([]);
		if (path.endsWith("/workspace_invites") && request.method === "GET") return rows([{ id: "invite-1", creator_user_id: "owner-1", workspace_id: "workspace-2", expires_at: null, max_uses: null, uses_count: 0 }]);
		if (path.endsWith("/workspace_invites") && request.method === "DELETE") return rows([{ id: "invite-1" }]);
		if (path.endsWith("/workspace_members") && request.method === "GET") return rows(url.searchParams.get("user_id") === "eq.joiner-1" ? [] : [{ role: "owner" }]);
		if (path.endsWith("/workspace_join_requests") && request.method === "GET") return rows(url.searchParams.has("id") ? [{ workspace_id: "workspace-2" }] : []);
		if (path.endsWith("/workspace_join_requests") && request.method === "POST") return rows([{ id: "join-1" }]);
		if (path.endsWith("/rpc/delete_owned_team_workspace")) return new Response(JSON.stringify(restrictedAt ? "workspace_restricted" : "deleted"), { status: 200 });
		if (path.includes("/rpc/")) return rows([{ id: "join-1", workspace_id: "workspace-2" }]);
		return rows([]);
	}));
	return writes;
}

const send = (method: string, path: string, body?: unknown) => app.request(
	`https://phaseo.app/api/account/settings${path}`,
	{ method, headers: { authorization: "Bearer token", "content-type": "application/json" }, ...(body ? { body: JSON.stringify(body) } : {}) },
	env,
);

async function expectRestricted(response: Response) {
	expect(response.status).toBe(403);
	await expect(response.json()).resolves.toMatchObject({ error: "workspace_restricted", reason: "workspace_restricted" });
}

describe("team routes for a restricted workspace", () => {
	it("refuses to delete the workspace and deletes nothing", async () => {
		const writes = stubDatabase("2026-12-01T10:00:00Z");
		await expectRestricted(await send("DELETE", "/teams/workspace-2"));
		// The check and the deletes are one database transaction (public.delete_owned_team_workspace).
		expect(writes).toEqual(["POST /rest/v1/rpc/delete_owned_team_workspace"]);
	});

	it("refuses to remove an invite", async () => {
		const writes = stubDatabase("2026-12-01T10:00:00Z");
		await expectRestricted(await send("DELETE", "/teams/invites/invite-1"));
		expect(writes).toEqual([]);
	});

	it("refuses to accept an invite into it", async () => {
		const writes = stubDatabase("2026-12-01T10:00:00Z");
		const response = await app.request(
			"https://phaseo.app/api/account/settings/teams/invites/accept",
			{ method: "POST", headers: { authorization: "Bearer token", "content-type": "application/json" }, body: JSON.stringify({ token: "ABCDEFGH" }) },
			env,
		);
		await expectRestricted(response);
		expect(writes).toEqual([]);
	});

	it.each(["approve", "reject"])("refuses to %s a join request", async (decision) => {
		const writes = stubDatabase("2026-12-01T10:00:00Z");
		await expectRestricted(await send("POST", `/teams/join-requests/join-1/${decision}`));
		expect(writes).toEqual([]);
	});

	it("refuses to let a member leave", async () => {
		const writes = stubDatabase("2026-12-01T10:00:00Z");
		await expectRestricted(await send("DELETE", "/teams/workspace-2/members/owner-1"));
		expect(writes).toEqual([]);
	});
});

describe("team routes once unrestricted", () => {
	it("deletes the workspace", async () => {
		const writes = stubDatabase(null);
		const response = await send("DELETE", "/teams/workspace-2");
		expect(response.status).toBe(200);
		expect(writes).toEqual(["POST /rest/v1/rpc/delete_owned_team_workspace"]);
	});

	it("removes an invite", async () => {
		const writes = stubDatabase(null);
		const response = await send("DELETE", "/teams/invites/invite-1");
		expect(response.status).toBe(200);
		expect(writes).toEqual(["DELETE /rest/v1/workspace_invites"]);
	});

	it("decides a join request", async () => {
		const writes = stubDatabase(null);
		const response = await send("POST", "/teams/join-requests/join-1/approve");
		expect(response.status).toBe(200);
		expect(writes).toEqual(["POST /rest/v1/rpc/approve_workspace_join_request"]);
	});
});
