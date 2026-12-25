import { Hono } from "hono";
import { z } from "zod";
import { requireUser } from "@/auth/requireUser";
import { platformAdminAccess } from "@/security/adminAccess";
import { getDataClient } from "@/data/supabase";
import type { Env } from "@/env";
import { PRIVATE_NO_STORE_HEADERS } from "@/http/cache";
import { invalidateGatewayKey } from "@/routes/account/settings-keys";

// Staff tools for workspace restricted mode: restrict or unrestrict a workspace with a reason, and manage the
// throwaway sign-up domain blocklist. Admins only (public.users.role = 'admin'). Every restriction change is
// recorded in public.workspace_restriction_events by public.set_workspace_restriction.

const INVALIDATION_CONCURRENCY = 8;
const DOMAIN_PATTERN = /^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/;

const restrictionSchema = z.object({
	restricted: z.boolean(),
	reason: z.string().trim().min(1, "A reason is required").max(500),
}).strict();

const domainSchema = z.object({
	enabled: z.boolean(),
	note: z.string().trim().max(500).nullable().optional(),
}).strict();

/** A blocklist domain as staff type it ("@Example.com", "example.com."), or null when it isn't one. */
export function normalizeBlocklistDomain(value: string): string | null {
	const domain = value.trim().toLowerCase().replace(/^@/, "").replace(/\.$/, "");
	return domain.length <= 253 && DOMAIN_PATTERN.test(domain) ? domain : null;
}

export const internalWorkspaceRestrictionsRouter = new Hono<{ Bindings: Env; Variables: { adminId: string } }>();

for (const path of ["/workspace-restrictions", "/workspace-restrictions/*", "/signup-domain-blocklist", "/signup-domain-blocklist/*"]) {
	internalWorkspaceRestrictionsRouter.use(path, async (c, next) => {
		if (c.req.header("sec-fetch-site") === "cross-site") return c.json({ error: "cross_site_request_blocked" }, 403, PRIVATE_NO_STORE_HEADERS);
		const user = await requireUser(c.req.raw, c.env);
		const role = user ? await getDataClient(c.env).from("users").select("role").eq("user_id", user.id).maybeSingle() : null;
		if (!user || role?.error || !(await platformAdminAccess(c.env, user, role?.data?.role))) {
			console.warn("workspace_restriction_access_denied", { actorId: user?.id ?? null });
			return c.json({ error: "forbidden" }, 403, PRIVATE_NO_STORE_HEADERS);
		}
		c.set("adminId", user.id);
		for (const [key, value] of Object.entries(PRIVATE_NO_STORE_HEADERS)) c.header(key, value);
		await next();
	});
}

internalWorkspaceRestrictionsRouter.get("/workspace-restrictions", async (c) => {
	const query = c.req.query("query")?.trim().slice(0, 320) || null;
	const { data, error } = await getDataClient(c.env).rpc("admin_list_workspace_restrictions", { p_query: query, p_limit: 100 });
	if (error) return c.json({ error: "workspace_restrictions_unavailable" }, 503);
	return c.json({ workspaces: data ?? [] });
});

/**
 * Drops the gateway's cached copy of every key in the workspace, so a restriction applies within seconds.
 * Without it the change still reaches the gateway through the workspace publication outbox (drained every
 * minute), so a failure here only delays it.
 */
async function invalidateWorkspaceKeys(env: Env, workspaceId: string): Promise<{ keys: number; failed: number }> {
	const result = await getDataClient(env).from("keys").select("id").eq("workspace_id", workspaceId).neq("status", "deleted");
	if (result.error) return { keys: 0, failed: 1 };
	const queue = (result.data ?? []).map((row) => String(row.id));
	const keys = queue.length;
	let failed = 0;
	await Promise.all(Array.from({ length: Math.min(INVALIDATION_CONCURRENCY, queue.length) }, async () => {
		for (let keyId = queue.shift(); keyId; keyId = queue.shift()) {
			if (!await invalidateGatewayKey(env, keyId)) failed += 1;
		}
	}));
	return { keys, failed };
}

internalWorkspaceRestrictionsRouter.post("/workspace-restrictions/:workspaceId", async (c) => {
	const workspaceId = c.req.param("workspaceId");
	if (!z.uuid().safeParse(workspaceId).success) return c.json({ error: "invalid_request", message: "Unknown workspace" }, 400);
	const parsed = restrictionSchema.safeParse(await c.req.json().catch(() => null));
	if (!parsed.success) return c.json({ error: "invalid_request", message: parsed.error.issues[0]?.message ?? "Invalid request" }, 400);
	const { data, error } = await getDataClient(c.env).rpc("set_workspace_restriction", {
		p_workspace_id: workspaceId,
		p_restricted: parsed.data.restricted,
		p_reason: parsed.data.reason,
		p_actor_user_id: c.get("adminId"),
	});
	if (error) {
		if (error.message.includes("workspace_not_found")) return c.json({ error: "not_found", message: "Unknown workspace" }, 404);
		return c.json({ error: "workspace_restriction_failed" }, 503);
	}
	const row = (Array.isArray(data) ? data[0] : data) as { restricted_at: string | null; changed: boolean } | null;
	const invalidation = row?.changed ? await invalidateWorkspaceKeys(c.env, workspaceId) : { keys: 0, failed: 0 };
	if (invalidation.failed) console.error("[workspace-restrictions] gateway invalidation failed for some keys", { workspaceId, ...invalidation });
	return c.json({
		workspaceId,
		restrictedAt: row?.restricted_at ?? null,
		changed: row?.changed === true,
		gatewayKeysInvalidated: invalidation.keys - invalidation.failed,
		gatewayInvalidationFailed: invalidation.failed,
	});
});

internalWorkspaceRestrictionsRouter.get("/signup-domain-blocklist", async (c) => {
	const { data, error } = await getDataClient(c.env).from("signup_domain_blocklist")
		.select("domain,enabled,note,created_at,created_by,updated_at,updated_by")
		.order("domain", { ascending: true }).limit(1000);
	if (error) return c.json({ error: "signup_domain_blocklist_unavailable" }, 503);
	return c.json({ domains: data ?? [] });
});

// Adds a domain, or turns one on or off. Domains are never deleted, so the list keeps its history.
internalWorkspaceRestrictionsRouter.put("/signup-domain-blocklist/:domain", async (c) => {
	const domain = normalizeBlocklistDomain(decodeURIComponent(c.req.param("domain")));
	if (!domain) return c.json({ error: "invalid_request", message: "Enter a domain such as example.com" }, 400);
	const parsed = domainSchema.safeParse(await c.req.json().catch(() => null));
	if (!parsed.success) return c.json({ error: "invalid_request", message: parsed.error.issues[0]?.message ?? "Invalid request" }, 400);
	const client = getDataClient(c.env);
	const adminId = c.get("adminId");
	const now = new Date().toISOString();
	const existing = await client.from("signup_domain_blocklist").select("domain").eq("domain", domain).maybeSingle();
	if (existing.error) return c.json({ error: "signup_domain_blocklist_unavailable" }, 503);
	const note = parsed.data.note === undefined ? undefined : parsed.data.note || null;
	const result = existing.data
		? await client.from("signup_domain_blocklist")
			.update({ enabled: parsed.data.enabled, ...(note === undefined ? {} : { note }), updated_at: now, updated_by: adminId })
			.eq("domain", domain).select("domain,enabled,note,created_at,updated_at").maybeSingle()
		: await client.from("signup_domain_blocklist")
			.insert({ domain, enabled: parsed.data.enabled, note: note ?? null, created_by: adminId, updated_by: adminId })
			.select("domain,enabled,note,created_at,updated_at").maybeSingle();
	if (result.error) return c.json({ error: "signup_domain_blocklist_update_failed" }, 503);
	return c.json({ domain: result.data });
});
