import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { requireUser } from "@/auth/requireUser";
import { getDataClient } from "@/data/supabase";
import type { Env } from "@/env";
import { PRIVATE_NO_STORE_HEADERS } from "@/http/cache";
import { recordWorkspaceAuditEvent } from "@/lib/audit/workspaceAudit";
import { CHAT_MANAGED_KEY_NAME, SLACK_AGENT_MANAGED_KEY_NAME, isManagedKeyName, isReservedKeyName } from "@/lib/managed-keys";
import { requireStepUp } from "@/auth/stepUp";
import { requireAccountWorkspace } from "./context";
import { keyIpAllowlistSchema } from "./keyIpAllowlist";
import { parseKeyStorageLocations } from "./key-storage-locations";
import { workspaceUserProfile } from "./workspaceUserProfile";
import { keyUsageSeries } from "./keyUsageSeries";
import { keyDisplayData } from "./settings-key-display";

const BASE62 = "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789";
const CONTROL_SCOPES = ["me:read","models:read","providers:read","pricing:read","credits:read","activity:read","analytics:read","generations:read","feedback:read","feedback:write","workspaces:read","workspaces:write","workspaces:delete","keys:read","keys:write","keys:delete","presets:read","presets:write","presets:delete","settings:read","settings:write","provider_credentials:read","provider_credentials:write","provider_credentials:delete","private_models:read","private_models:write","private_models:delete","guardrails:read","guardrails:write","guardrails:delete","management_keys:read","management_keys:write","management_keys:delete","oauth_clients:read","oauth_clients:write","oauth_clients:delete"] as const;

function randomBase62(length: number) {
	const upperBound = 256 - (256 % BASE62.length);
	let value = "";
	while (value.length < length) {
		const bytes = crypto.getRandomValues(new Uint8Array(length - value.length));
		for (const byte of bytes) if (byte < upperBound) value += BASE62[byte % BASE62.length];
	}
	return value;
}

/** A new random key: the plaintext is shown once; only hmac(secret) is stored. */
export function generateKey(kind: "sk" | "mk") {
	const kid = randomBase62(12); const secret = randomBase62(40);
	return { kid, secret, plaintext: `phaseo_v1_${kind}_${kid}_${secret}`, prefix: kid.slice(0, 6) };
}
function buffer(value: Uint8Array) { return new Uint8Array(value).buffer; }
/** The stored hash of a key secret, with the active pepper. */
export async function hmac(env: Env, secret: string) {
	const pepper = String(env.KEY_PEPPER_ACTIVE ?? "").trim(); if (!pepper) throw new Error("key_pepper_unavailable");
	const key = await crypto.subtle.importKey("raw", buffer(new TextEncoder().encode(pepper)), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
	return [...new Uint8Array(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(secret)))].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

function parseGatewayKey(value: unknown) {
	if (typeof value !== "string" || value.length > 512) return null;
	const parts = value.trim().split("_");
	if (parts.length < 5) return null;
	const [namespace, version, keyType, kid, ...secretParts] = parts;
	if ((namespace !== "phaseo" && namespace !== "aistats") || version !== "v1" || keyType !== "sk") return null;
	const secret = secretParts.join("_");
	return kid && secret ? { kid, secret, prefix: kid.slice(0, 6) } : null;
}

async function keyHashes(env: Env, secret: string) {
	const peppers = [env.KEY_PEPPER_ACTIVE, env.KEY_PEPPER_PREVIOUS]
		.map((value) => String(value ?? "").trim())
		.filter((value, index, values) => value && values.indexOf(value) === index);
	if (!peppers.length) throw new Error("key_pepper_unavailable");
	const encoder = new TextEncoder();
	return Promise.all(peppers.map(async (pepper) => {
		const key = await crypto.subtle.importKey("raw", buffer(encoder.encode(pepper)), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
		return [...new Uint8Array(await crypto.subtle.sign("HMAC", key, encoder.encode(secret)))].map((byte) => byte.toString(16).padStart(2, "0")).join("");
	}));
}
function nonNegative(value: unknown) { const number = Number(value); return Number.isFinite(number) && number > 0 ? Math.floor(number) : 0; }
function optionalExpiry(value: unknown): string | null | undefined {
	if (value === undefined) return undefined; if (value === null || String(value).trim() === "") return null;
	const date = new Date(String(value)); if (!Number.isFinite(date.getTime())) throw new Error("invalid_expiry"); return date.toISOString();
}
function missingExpiry(error: unknown) { return /expires_at.*schema cache/i.test(String((error as any)?.message ?? "")); }
function requestId(c: { req: { header(name: string): string | undefined } }) { return c.req.header("x-request-id") ?? c.req.header("cf-ray") ?? null; }
function limitMetadata(values: Record<string, unknown>) {
	return {
		dailyRequests: nonNegative(values.dailyRequests), weeklyRequests: nonNegative(values.weeklyRequests), monthlyRequests: nonNegative(values.monthlyRequests),
		dailyCostNanos: nonNegative(values.dailyCostNanos), weeklyCostNanos: nonNegative(values.weeklyCostNanos), monthlyCostNanos: nonNegative(values.monthlyCostNanos),
		...(typeof values.softBlocked === "boolean" ? { softBlocked: values.softBlocked } : {}),
	};
}

function isUsableKey(key: Record<string, unknown>, now = new Date()) {
	if (key.status !== "active" || key.soft_blocked !== false) return false;
	if (key.expires_at === null || key.expires_at === undefined) return true;
	const expiresAt = new Date(String(key.expires_at)).getTime();
	return Number.isFinite(expiresAt) && expiresAt > now.getTime();
}

async function enforceKeyLimit(context: NonNullable<Awaited<ReturnType<typeof requireAccountWorkspace>>>, env: Env, keyType: "api" | "management", excludeKeyId?: string) {
	const workspace = await context.client.from("workspaces").select("tier").eq("id", context.workspaceId).maybeSingle(); if (workspace.error) throw workspace.error;
	if (String(workspace.data?.tier ?? "basic").toLowerCase() === "enterprise") return;
	const limit = Math.max(1, Number.parseInt(env.NON_ENTERPRISE_KEY_LIMIT ?? "100", 10) || 100);
	const notExpiredFilter = `expires_at.is.null,expires_at.gt.${new Date().toISOString()}`;
	const countQuery = keyType === "api"
		? context.client.from("keys").select("id", { count: "exact", head: true }).eq("workspace_id", context.workspaceId).eq("status", "active").eq("soft_blocked", false).or(notExpiredFilter).neq("name", CHAT_MANAGED_KEY_NAME).neq("name", SLACK_AGENT_MANAGED_KEY_NAME).neq("key_kind", "workload_identity")
		: context.client.from("management_keys").select("id", { count: "exact", head: true }).eq("workspace_id", context.workspaceId).eq("status", "active").eq("soft_blocked", false).or(notExpiredFilter);
	if (excludeKeyId) countQuery.neq("id", excludeKeyId);
	const countResult = await countQuery;
	if (countResult.error) throw countResult.error;
	if ((countResult.count ?? 0) >= limit) throw new Error("key_limit_reached");
}

export async function invalidateGatewayKey(env: Env, keyId: string, options: { publishRateLimits?: boolean } = {}) {
	const key = env.PHASEO_MANAGEMENT_KEY ?? env.PHASEO_CONTROL_KEY;
	try {
		if (!key || !env.PHASEO_CONTROL_SECRET) throw new Error("missing_control_configuration");
		const query = options.publishRateLimits ? "?publish=rate-limits" : "";
		const response = await fetch(`${(env.GATEWAY_API_ORIGIN ?? "http://localhost:8787").replace(/\/$/, "")}/v1/keys/${encodeURIComponent(keyId)}/invalidate${query}`, { method: "POST", signal: AbortSignal.timeout(10_000), headers: { authorization: `Bearer ${key}`, "x-control-secret": env.PHASEO_CONTROL_SECRET } });
		if (!response.ok) throw new Error(`control_status_${response.status}`);
		return true;
	} catch {
		console.error("[key-policy] gateway invalidation failed", { keyId });
		return false;
	}
}

export type KeyRotationCarried = { guardrails: number; destinations: number; dynamicRoutes: number; spendRules: number; department: boolean };

/** Reads public.rotate_api_key's result: the replacement's id and what was copied to it. */
export function parseKeyRotation(value: unknown): { id: string; rateGuardrails: number; carried: KeyRotationCarried } | null {
	const row: unknown = Array.isArray(value) ? value[0] : value;
	if (!row || typeof row !== "object") return null;
	const { replacement_key_id: id, carried: rawCarried } = row as { replacement_key_id?: unknown; carried?: unknown };
	if (typeof id !== "string" || !id) return null;
	const carried: Record<string, unknown> = rawCarried && typeof rawCarried === "object" ? rawCarried as Record<string, unknown> : {};
	const count = (field: string) => Math.max(0, Number(carried[field]) || 0);
	return {
		id,
		rateGuardrails: count("rate_guardrails"),
		carried: { guardrails: count("guardrails"), destinations: count("destinations"), dynamicRoutes: count("dynamic_routes"), spendRules: count("spend_rules"), department: carried.department === true },
	};
}

export const accountSettingsKeysRouter = new Hono<{ Bindings: Env }>();

accountSettingsKeysRouter.get("/keys/:keyId", async (c) => {
	const user = await requireUser(c.req.raw, c.env);
	if (!user) return c.json({ error: "unauthorized" }, 401, PRIVATE_NO_STORE_HEADERS);
	const result = await getDataClient(c.env).from("keys")
		.select("id,workspace_id,name,prefix,status,key_kind,created_by,created_at,last_used_at,expires_at,ip_allowlist,storage_locations,daily_limit_requests,weekly_limit_requests,monthly_limit_requests,daily_limit_cost_nanos,weekly_limit_cost_nanos,monthly_limit_cost_nanos")
		.eq("id", c.req.param("keyId")).maybeSingle();
	if (result.error) return c.json({ error: "settings_unavailable" }, 503, PRIVATE_NO_STORE_HEADERS);
	const key = result.data;
	if (!key || key.status === "deleted" || isManagedKeyName(key.name) || key.key_kind === "workload_identity") return c.json({ error: "not_found" }, 404, PRIVATE_NO_STORE_HEADERS);
	const context = await requireAccountWorkspace({ request: c.req.raw, env: c.env, workspaceId: key.workspace_id });
	if (!context) return c.json({ error: "not_found" }, 404, PRIVATE_NO_STORE_HEADERS);
	const dayStart = new Date();
	dayStart.setUTCHours(0, 0, 0, 0);
	const chartFrom = new Date(dayStart.getTime() - 29 * 86_400_000).toISOString();
	const chartTo = new Date().toISOString();
	const [creator, workspace, usage, chart] = await Promise.all([
		key.created_by ? workspaceUserProfile(context, key.created_by) : Promise.resolve(null),
		context.client.from("workspaces").select("name").eq("id", key.workspace_id).maybeSingle(),
		// Weekly and monthly totals come from the gateway's UTC windows; get_workspace_key_usage
		// only returns daily totals. Service-only RPC, scoped to the authorized workspace and key.
		context.client.rpc("gateway_workspace_key_usage", { p_workspace_id: key.workspace_id, p_key_ids: [key.id] }),
		// This RPC reads a private view. Workspace membership was verified above;
		// keep its service-client query scoped to the authorized workspace and key.
		context.client.rpc("get_usage_chart_rollup", { p_team: context.workspaceId, p_from: chartFrom, p_to: chartTo, p_bucket: "day", p_key_id: key.id }),
	]);
	if (workspace.error) return c.json({ error: "settings_unavailable" }, 503, PRIVATE_NO_STORE_HEADERS);
	let chartData = null;
	if (!chart.error) { try { chartData = keyUsageSeries(chart.data ?? [], chartFrom, chartTo); } catch { /* Keep unavailable data distinct from zero usage. */ } }
	return c.json({ key, observedAt: Date.now(), creatorName: creator?.name ?? null, creatorAvatarUrl: creator?.avatarUrl ?? null, workspaceName: workspace.data?.name ?? null,
		chart: chartData === null ? null : { from: chartFrom, to: chartTo, points: chartData },
		currentUserId: user.id,
		canManage: ["owner", "admin"].includes(context.role.toLowerCase()),
		usage: usage.error ? null : (usage.data ?? []).find((row) => row.key_id === key.id) ?? {},
	}, 200, PRIVATE_NO_STORE_HEADERS);
});

accountSettingsKeysRouter.post("/keys/lookup", bodyLimit({ maxSize: 4096,
	onError: (c) => c.json({ error: "request_body_too_large" }, 413, PRIVATE_NO_STORE_HEADERS),
}), async (c) => {
	const user = await requireUser(c.req.raw, c.env);
	if (!user) return c.json({ error: "unauthorized" }, 401, PRIVATE_NO_STORE_HEADERS);
	const body: { workspaceId?: unknown; key?: unknown } = await c.req.json<{ workspaceId?: unknown; key?: unknown }>().catch(() => ({}));
	const workspaceId = String(body.workspaceId ?? "").trim();
	const context = await requireAccountWorkspace({ request: c.req.raw, env: c.env, workspaceId });
	if (!context || !["owner", "admin"].includes(context.role.toLowerCase())) {
		return c.json({ error: "forbidden" }, 403, PRIVATE_NO_STORE_HEADERS);
	}
	const parsed = parseGatewayKey(body.key);
	if (!parsed) return c.json({ keyId: null }, 200, PRIVATE_NO_STORE_HEADERS);
	try {
		const hashes = await keyHashes(c.env, parsed.secret);
		const result = await context.client
			.from("keys")
			.select("id,hash,kid")
			.eq("workspace_id", context.workspaceId)
			.eq("prefix", parsed.prefix)
			.neq("status", "deleted");
		if (result.error) throw result.error;
		const match = (result.data ?? []).find((row) => row.kid === parsed.kid && hashes.includes(String(row.hash ?? "")));
		return c.json({ keyId: match?.id ?? null }, 200, PRIVATE_NO_STORE_HEADERS);
	} catch {
		return c.json({ error: "key_lookup_failed" }, 503, PRIVATE_NO_STORE_HEADERS);
	}
});

/**
 * Creates an API key the way the dashboard does: the workspace's key limit, a new kid and secret hashed
 * with the active pepper, the signed-in person as created_by, the given limits, and an api_key.created
 * audit event. The dashboard's Create key and an approved CLI key request (settings-key-requests.ts) both
 * use it, so their keys are made identically. The plaintext is returned once and never stored. Reserved
 * (managed) names throw reserved_key_name: such a key would be hidden from Settings and the key limit.
 */
export async function createWorkspaceApiKey(
	context: NonNullable<Awaited<ReturnType<typeof requireAccountWorkspace>>>,
	env: Env,
	input: {
		userId: string;
		name: string;
		limits: Record<string, unknown>;
		storageLocations: string[];
		scopes?: string;
		expiresAt?: string | null;
		auditMetadata?: Record<string, unknown>;
		requestId?: string | null;
	},
): Promise<{ id: string; plaintext: string; prefix: string }> {
	if (isReservedKeyName(input.name)) throw new Error("reserved_key_name");
	await enforceKeyLimit(context, env, "api"); const key = generateKey("sk"); const limits = limitMetadata(input.limits);
	const result = await context.client.from("keys").insert({ workspace_id: context.workspaceId, name: input.name, kid: key.kid, hash: await hmac(env, key.secret), prefix: key.prefix, status: "active", scopes: input.scopes ?? "[]", created_by: input.userId, daily_limit_requests: limits.dailyRequests, weekly_limit_requests: limits.weeklyRequests, monthly_limit_requests: limits.monthlyRequests, daily_limit_cost_nanos: limits.dailyCostNanos, weekly_limit_cost_nanos: limits.weeklyCostNanos, monthly_limit_cost_nanos: limits.monthlyCostNanos, storage_locations: input.storageLocations, ...(input.expiresAt ? { expires_at: input.expiresAt } : {}) }).select("id").maybeSingle();
	if (result.error || !result.data?.id) throw result.error ?? new Error("key_write_failed");
	await recordWorkspaceAuditEvent(context.client, { workspaceId: context.workspaceId, actorUserId: input.userId, action: "api_key.created", targetType: "api_key", targetId: result.data.id, targetName: input.name, metadata: { prefix: key.prefix, status: "active", limits, storageLocations: input.storageLocations, ...(input.expiresAt ? { expiresAt: input.expiresAt } : {}), ...input.auditMetadata }, requestId: input.requestId ?? null });
	return { id: result.data.id, plaintext: key.plaintext, prefix: key.prefix };
}

accountSettingsKeysRouter.post("/keys", async (c) => {
	const user = await requireUser(c.req.raw, c.env); if (!user) return c.json({ error: "unauthorized" }, 401, PRIVATE_NO_STORE_HEADERS);
	const body: Record<string, any> = await c.req.json<Record<string, any>>().catch(() => ({})); const workspaceId = String(body.workspaceId ?? "").trim(); const name = String(body.name ?? "").trim();
	const context = await requireAccountWorkspace({ request: c.req.raw, env: c.env, workspaceId }); if (!context || !["owner", "admin"].includes(context.role.toLowerCase())) return c.json({ error: "forbidden" }, 403, PRIVATE_NO_STORE_HEADERS); if (!name) return c.json({ error: "invalid_name" }, 400, PRIVATE_NO_STORE_HEADERS);
	const stepUp = await requireStepUp({ client: context.client, user, workspaceId: context.workspaceId, action: "api_keys" }); if (stepUp) return c.json(stepUp, 403, PRIVATE_NO_STORE_HEADERS);
	const storage = parseKeyStorageLocations(body.storageLocations ?? []);
	if (storage.ok === false) return c.json({ error: "invalid_storage_locations", message: storage.message }, 400, PRIVATE_NO_STORE_HEADERS);
	try {
		const created = await createWorkspaceApiKey(context, c.env, { userId: user.id, name, limits: body.limits ?? {}, storageLocations: storage.value, scopes: typeof body.scopes === "string" ? body.scopes : "[]", requestId: requestId(c) });
		return c.json(created, 200, PRIVATE_NO_STORE_HEADERS);
	} catch (error) { const message = error instanceof Error ? error.message : "key_write_failed"; return c.json({ error: message }, message === "reserved_key_name" ? 400 : 409, PRIVATE_NO_STORE_HEADERS); }
});

async function apiKeyContext(c: any) {
	const user = await requireUser(c.req.raw, c.env); if (!user) return null; const client = getDataClient(c.env);
	const key = await client.from("keys").select("*").eq("id", c.req.param("keyId")).maybeSingle(); if (key.error || !key.data?.workspace_id) return null;
	const context = await requireAccountWorkspace({ request: c.req.raw, env: c.env, workspaceId: key.data.workspace_id }); if (!context || !["owner", "admin"].includes(context.role.toLowerCase())) return null;
	return { user, context, key: key.data };
}

accountSettingsKeysRouter.put("/keys/:keyId", async (c) => {
	const loaded = await apiKeyContext(c); if (!loaded) return c.json({ error: "forbidden" }, 403, PRIVATE_NO_STORE_HEADERS); if (String(loaded.key.status).toLowerCase() === "deleted") return c.json({ error: "key_deleted" }, 409, PRIVATE_NO_STORE_HEADERS);
	const body: Record<string, unknown> = await c.req.json<Record<string, unknown>>().catch(() => ({})); const update: Record<string, unknown> = {};
	// Renaming or pausing a key only makes it safer; turning it back on or changing its limits, IP
	// allowlist or storage could let someone else spend with it, so those are API key changes.
	const widensAccess = body.paused === false || body.limits !== undefined || body.ipAllowlist !== undefined || body.storageLocations !== undefined;
	if (widensAccess) { const stepUp = await requireStepUp({ client: loaded.context.client, user: loaded.user, workspaceId: loaded.context.workspaceId, action: "api_keys" }); if (stepUp) return c.json(stepUp, 403, PRIVATE_NO_STORE_HEADERS); }
	if (typeof body.name === "string") update.name = body.name;
	if (typeof body.paused === "boolean") {
		// Revoked keys may be exposed; they stay revoked (protect_revoked_key_status).
		// paused: true already holds for them, so only resuming is refused.
		const revoked = ["revoked", "compromised"].includes(String(loaded.key.status).toLowerCase());
		if (revoked && !body.paused) return c.json({ error: "key_revoked", message: "This key was revoked and cannot be turned back on. Rotate it or create a new key." }, 409, PRIVATE_NO_STORE_HEADERS);
		if (!revoked) update.status = body.paused ? "paused" : "active";
	}
	const keyStateChanged = ["status", "soft_blocked", "expires_at"].some((field) => field in update);
	if (keyStateChanged && isUsableKey({ ...loaded.key, ...update })) {
		try { await enforceKeyLimit(loaded.context, c.env, "api", loaded.key.id); }
		catch (error) { if (error instanceof Error && error.message === "key_limit_reached") return c.json({ error: "key_limit_reached" }, 409, PRIVATE_NO_STORE_HEADERS); return c.json({ error: "key_write_failed" }, 503, PRIVATE_NO_STORE_HEADERS); }
	}
	if (body.limits !== undefined) {
		if (!body.limits || typeof body.limits !== "object" || Array.isArray(body.limits)) return c.json({ error: "invalid_limits" }, 400, PRIVATE_NO_STORE_HEADERS);
		const values = body.limits as Record<string, unknown>;
		const fields = { dailyRequests: "daily_limit_requests", weeklyRequests: "weekly_limit_requests", monthlyRequests: "monthly_limit_requests", dailyCostNanos: "daily_limit_cost_nanos", weeklyCostNanos: "weekly_limit_cost_nanos", monthlyCostNanos: "monthly_limit_cost_nanos" };
		for (const [input, column] of Object.entries(fields)) {
			if (!Object.hasOwn(values, input)) continue;
			const value = values[input];
			if (value !== null && value !== undefined && (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0)) return c.json({ error: "invalid_limits" }, 400, PRIVATE_NO_STORE_HEADERS);
			update[column] = value ?? 0;
		}
	}
	if (body.storageLocations !== undefined) {
		const storage = parseKeyStorageLocations(body.storageLocations, Array.isArray(loaded.key.storage_locations) ? loaded.key.storage_locations : []);
		if (storage.ok === false) return c.json({ error: "invalid_storage_locations", message: storage.message }, 400, PRIVATE_NO_STORE_HEADERS);
		update.storage_locations = storage.value;
	}
    if (body.ipAllowlist !== undefined) {
        const parsed = keyIpAllowlistSchema.safeParse(body.ipAllowlist);
        if (!parsed.success) return c.json({ error: "invalid_ip_allowlist", message: "Each entry needs a label and a valid IPv4, IPv6, or CIDR address (maximum 100 entries)." }, 400, PRIVATE_NO_STORE_HEADERS);
        update.ip_allowlist = parsed.data;
    }
	const result = await loaded.context.client.from("keys").update(update).eq("id", loaded.key.id).eq("workspace_id", loaded.context.workspaceId); if (result.error) return c.json({ error: "key_write_failed" }, 503, PRIVATE_NO_STORE_HEADERS);
	// Only a real status change is a pause or a resume; a retried request is an update.
	const statusChanged = typeof update.status === "string" && update.status !== String(loaded.key.status ?? "");
	const action = statusChanged ? (update.status === "paused" ? "api_key.paused" : "api_key.resumed") : "api_key.updated";
	await recordWorkspaceAuditEvent(loaded.context.client, { workspaceId: loaded.context.workspaceId, actorUserId: loaded.user.id, action, targetType: "api_key", targetId: loaded.key.id, targetName: String(update.name ?? loaded.key.name ?? ""), metadata: { changedFields: Object.keys(update), ...(update.status ? { status: update.status } : {}), ...("storage_locations" in update ? { storageLocations: update.storage_locations } : {}) }, requestId: requestId(c) });
	if ("ip_allowlist" in update) {
		if (!await invalidateGatewayKey(c.env, loaded.key.id)) return c.json({ error: "key_gateway_sync_failed", message: "Settings saved, but gateway policy refresh failed. Retry saving to synchronize access restrictions." }, 503, PRIVATE_NO_STORE_HEADERS);
	} else if ("status" in update || body.limits !== undefined) c.executionCtx.waitUntil(invalidateGatewayKey(c.env, loaded.key.id));
	return c.json({ success: true }, 200, PRIVATE_NO_STORE_HEADERS);
});

accountSettingsKeysRouter.put("/keys/:keyId/limits", async (c) => {
	const loaded = await apiKeyContext(c); if (!loaded) return c.json({ error: "forbidden" }, 403, PRIVATE_NO_STORE_HEADERS);
	const stepUp = await requireStepUp({ client: loaded.context.client, user: loaded.user, workspaceId: loaded.context.workspaceId, action: "api_keys" }); if (stepUp) return c.json(stepUp, 403, PRIVATE_NO_STORE_HEADERS);
	const body: Record<string, any> = await c.req.json<Record<string, any>>().catch(() => ({})); const limits = limitMetadata(body);
	const update: Record<string, unknown> = { daily_limit_requests: limits.dailyRequests, weekly_limit_requests: limits.weeklyRequests, monthly_limit_requests: limits.monthlyRequests, daily_limit_cost_nanos: limits.dailyCostNanos, weekly_limit_cost_nanos: limits.weeklyCostNanos, monthly_limit_cost_nanos: limits.monthlyCostNanos }; if (typeof body.softBlocked === "boolean") update.soft_blocked = body.softBlocked;
	const keyStateChanged = ["status", "soft_blocked", "expires_at"].some((field) => field in update);
	if (keyStateChanged && isUsableKey({ ...loaded.key, ...update })) {
		try { await enforceKeyLimit(loaded.context, c.env, "api", loaded.key.id); }
		catch (error) { if (error instanceof Error && error.message === "key_limit_reached") return c.json({ error: "key_limit_reached" }, 409, PRIVATE_NO_STORE_HEADERS); return c.json({ error: "key_write_failed" }, 503, PRIVATE_NO_STORE_HEADERS); }
	}
	const result = await loaded.context.client.from("keys").update(update).eq("id", loaded.key.id).eq("workspace_id", loaded.context.workspaceId); if (result.error) return c.json({ error: "key_write_failed" }, 503, PRIVATE_NO_STORE_HEADERS); c.executionCtx.waitUntil(invalidateGatewayKey(c.env, loaded.key.id));
	await recordWorkspaceAuditEvent(loaded.context.client, { workspaceId: loaded.context.workspaceId, actorUserId: loaded.user.id, action: "api_key.limits_updated", targetType: "api_key", targetId: loaded.key.id, targetName: loaded.key.name, metadata: { limits }, requestId: requestId(c) });
	return c.json({ success: true }, 200, PRIVATE_NO_STORE_HEADERS);
});

accountSettingsKeysRouter.post("/keys/:keyId/rotate", async (c) => {
	const loaded = await apiKeyContext(c); if (!loaded) return c.json({ error: "forbidden" }, 403, PRIVATE_NO_STORE_HEADERS); if (String(loaded.key.status).toLowerCase() === "deleted") return c.json({ error: "key_deleted" }, 409, PRIVATE_NO_STORE_HEADERS);
	if (loaded.key.key_kind === "workload_identity") return c.json({ error: "key_not_rotatable" }, 409, PRIVATE_NO_STORE_HEADERS);
	const stepUp = await requireStepUp({ client: loaded.context.client, user: loaded.user, workspaceId: loaded.context.workspaceId, action: "api_keys" }); if (stepUp) return c.json(stepUp, 403, PRIVATE_NO_STORE_HEADERS);
	const body: Record<string, unknown> = await c.req.json<Record<string, unknown>>().catch(() => ({})); let expires: string | null | undefined; try { expires = optionalExpiry(body.previousKeyExpiresAt); } catch { return c.json({ error: "invalid_expiry" }, 400, PRIVATE_NO_STORE_HEADERS); }
	const key = generateKey("sk"); const newName = typeof body.newName === "string" && body.newName.trim() ? body.newName.trim() : `${loaded.key.name} (rotated)`;
	// One transaction creates the replacement and copies everything that points at the old key
	// (settings, guardrails, destinations, dynamic route, key spend rules), then sets the old key's
	// expiry. The old key keeps its own links until it expires. The function also queues a gateway
	// publication; rate guardrails and the department link are published here as well, before the
	// secret is returned, so the replacement can't be used ahead of its rate limits.
	const rotated = await loaded.context.client.rpc("rotate_api_key", {
		p_workspace_id: loaded.context.workspaceId, p_key_id: loaded.key.id, p_name: newName,
		p_kid: key.kid, p_hash: await hmac(c.env, key.secret), p_prefix: key.prefix, p_created_by: loaded.user.id,
		p_expire_previous: expires !== undefined, p_previous_expires_at: expires ?? null,
	});
	if (rotated.error) {
		const message = String(rotated.error.message ?? "");
		if (message.includes("spend_rule_limit_reached")) return c.json({ error: "spend_rule_limit_reached" }, 409, PRIVATE_NO_STORE_HEADERS);
		if (message.includes("key_not_rotatable")) return c.json({ error: "key_not_rotatable" }, 409, PRIVATE_NO_STORE_HEADERS);
		if (message.includes("api_key_not_found")) return c.json({ error: "key_deleted" }, 409, PRIVATE_NO_STORE_HEADERS);
		return c.json({ error: "key_write_failed" }, 503, PRIVATE_NO_STORE_HEADERS);
	}
	const rotation = parseKeyRotation(rotated.data);
	if (!rotation) return c.json({ error: "key_write_failed" }, 503, PRIVATE_NO_STORE_HEADERS);
	// If this fails (it logs), the queued publication still applies the limits within about a minute;
	// failing here would lose the secret of a key that already exists.
	if (rotation.rateGuardrails > 0 || rotation.carried.department) await invalidateGatewayKey(c.env, rotation.id, { publishRateLimits: true });
	if (expires !== undefined) c.executionCtx.waitUntil(invalidateGatewayKey(c.env, loaded.key.id));
	await recordWorkspaceAuditEvent(loaded.context.client, { workspaceId: loaded.context.workspaceId, actorUserId: loaded.user.id, action: "api_key.rotated", targetType: "api_key", targetId: loaded.key.id, targetName: loaded.key.name, metadata: { replacementKeyId: rotation.id, replacementKeyName: newName, previousKeyExpiresAt: expires ?? null, carried: rotation.carried }, requestId: requestId(c) });
	return c.json({ id: rotation.id, plaintext: key.plaintext, prefix: key.prefix, previousKeyExpiresAt: expires ?? null, carried: rotation.carried }, 200, PRIVATE_NO_STORE_HEADERS);
});

accountSettingsKeysRouter.delete("/keys/:keyId", async (c) => {
	const loaded = await apiKeyContext(c); if (!loaded) return c.json({ error: "forbidden" }, 403, PRIVATE_NO_STORE_HEADERS); const confirm = c.req.query("confirmName"); if (confirm && confirm !== loaded.key.name) return c.json({ error: "confirmation_mismatch" }, 409, PRIVATE_NO_STORE_HEADERS); if (String(loaded.key.status).toLowerCase() === "deleted") return c.json({ success: true, alreadyDeleted: true }, 200, PRIVATE_NO_STORE_HEADERS);
	const stepUp = await requireStepUp({ client: loaded.context.client, user: loaded.user, workspaceId: loaded.context.workspaceId, action: "deletions" }); if (stepUp) return c.json(stepUp, 403, PRIVATE_NO_STORE_HEADERS);
	await invalidateGatewayKey(c.env, loaded.key.id); let result = await loaded.context.client.from("keys").update({ status: "deleted", expires_at: new Date().toISOString(), soft_blocked: true, hash: `deleted:${loaded.key.id}` }).eq("id", loaded.key.id); if (result.error && missingExpiry(result.error)) result = await loaded.context.client.from("keys").update({ status: "deleted", soft_blocked: true, hash: `deleted:${loaded.key.id}` }).eq("id", loaded.key.id); if (result.error) return c.json({ error: "key_write_failed" }, 503, PRIVATE_NO_STORE_HEADERS);
	// Bump again now the row is written: a gateway request between the first bump and the update
	// could have cached the still-active row under the new version. If this fails, the database
	// trigger on keys still refreshes the gateway within about a minute, so the delete doesn't wait.
	c.executionCtx.waitUntil(invalidateGatewayKey(c.env, loaded.key.id)); // logs its own failures
	for (const table of ["key_guardrails", "broadcast_destination_keys"] as const) { const links = await loaded.context.client.from(table).delete().eq("key_id", loaded.key.id); if (links.error) return c.json({ error: "key_write_failed" }, 503, PRIVATE_NO_STORE_HEADERS); }
	// The key row stays as a tombstone, so its spend rules would keep counting toward the workspace's 50.
	const retiredRules = await loaded.context.client.from("workspace_spend_rules").update({ deleted_at: new Date().toISOString() }).eq("workspace_id", loaded.context.workspaceId).eq("scope_type", "key").eq("scope_id", loaded.key.id).is("deleted_at", null);
	if (retiredRules.error) return c.json({ error: "key_write_failed" }, 503, PRIVATE_NO_STORE_HEADERS);
	await recordWorkspaceAuditEvent(loaded.context.client, { workspaceId: loaded.context.workspaceId, actorUserId: loaded.user.id, action: "api_key.deleted", targetType: "api_key", targetId: loaded.key.id, targetName: loaded.key.name, metadata: { prefix: loaded.key.prefix ?? null }, requestId: requestId(c) });
	return c.json({ success: true }, 200, PRIVATE_NO_STORE_HEADERS);
});

function templateScopes(template: string) { if (template === "read-only") return CONTROL_SCOPES.filter((scope) => scope.endsWith(":read")); if (template === "read-write") return CONTROL_SCOPES.filter((scope) => /:(read|write)$/.test(scope)); if (template === "full-control") return [...CONTROL_SCOPES]; return null; }
async function managementContext(c: any) {
	const user = await requireUser(c.req.raw, c.env); if (!user) return null; const client = getDataClient(c.env); const key = await client.from("management_keys").select("*").eq("id", c.req.param("keyId")).maybeSingle(); if (key.error || !key.data?.workspace_id) return null;
	const context = await requireAccountWorkspace({ request: c.req.raw, env: c.env, workspaceId: key.data.workspace_id }); if (!context || !["owner", "admin"].includes(context.role.toLowerCase())) return null; return { user, context, key: key.data };
}

accountSettingsKeysRouter.post("/management-keys", async (c) => {
	const user = await requireUser(c.req.raw, c.env); if (!user) return c.json({ error: "unauthorized" }, 401, PRIVATE_NO_STORE_HEADERS); const body: Record<string, any> = await c.req.json<Record<string, any>>().catch(() => ({})); const context = await requireAccountWorkspace({ request: c.req.raw, env: c.env, workspaceId: String(body.workspaceId ?? "") }); if (!context || !["owner", "admin"].includes(context.role.toLowerCase())) return c.json({ error: "forbidden" }, 403, PRIVATE_NO_STORE_HEADERS);
	const scopes = body.template ? templateScopes(String(body.template)) : Array.isArray(body.scopes) ? body.scopes.filter((scope: unknown) => CONTROL_SCOPES.includes(scope as any)) : null; if (!scopes?.length) return c.json({ error: "invalid_scopes" }, 400, PRIVATE_NO_STORE_HEADERS);
	const stepUp = await requireStepUp({ client: context.client, user, workspaceId: context.workspaceId, action: "api_keys" }); if (stepUp) return c.json(stepUp, 403, PRIVATE_NO_STORE_HEADERS);
	try {
		await enforceKeyLimit(context, c.env, "management"); const key = generateKey("mk"); const name = String(body.name ?? "").trim(); const expiresAt = optionalExpiry(body.expiresAt) ?? null;
		const result = await context.client.from("management_keys").insert({ workspace_id: context.workspaceId, name, kid: key.kid, hash: await hmac(c.env, key.secret), prefix: key.prefix, status: "active", scopes: JSON.stringify(scopes), expires_at: expiresAt, created_by: user.id, created_at: new Date().toISOString() }).select("id,created_at").maybeSingle(); if (result.error || !result.data?.id) throw result.error ?? new Error("key_write_failed");
		await recordWorkspaceAuditEvent(context.client, { workspaceId: context.workspaceId, actorUserId: user.id, action: "management_key.created", targetType: "management_key", targetId: result.data.id, targetName: name, metadata: { prefix: key.prefix, status: "active", accessTemplate: body.template ?? "custom", expiresAt }, requestId: requestId(c) });
		return c.json({ id: result.data.id, plaintext: key.plaintext, prefix: key.prefix, createdAt: result.data.created_at }, 200, PRIVATE_NO_STORE_HEADERS);
	} catch (error) { return c.json({ error: error instanceof Error ? error.message : "key_write_failed" }, 409, PRIVATE_NO_STORE_HEADERS); }
});

accountSettingsKeysRouter.get("/management-keys", async (c) => { const workspaceId = c.req.query("workspaceId")?.trim(); const context = await requireAccountWorkspace({ request: c.req.raw, env: c.env, workspaceId }); if (!context || !["owner", "admin"].includes(context.role.toLowerCase())) return c.json({ error: "forbidden" }, 403, PRIVATE_NO_STORE_HEADERS); const result = await context.client.from("management_keys").select("*").eq("workspace_id", context.workspaceId).order("created_at", { ascending: false }); if (result.error) return c.json({ error: "key_read_failed" }, 503, PRIVATE_NO_STORE_HEADERS); return c.json({ keys: (result.data ?? []).map(keyDisplayData) }, 200, PRIVATE_NO_STORE_HEADERS); });
accountSettingsKeysRouter.get("/management-keys/:keyId", async (c) => { const loaded = await managementContext(c); if (!loaded) return c.json({ error: "forbidden" }, 403, PRIVATE_NO_STORE_HEADERS); return c.json({ key: keyDisplayData(loaded.key) }, 200, PRIVATE_NO_STORE_HEADERS); });

accountSettingsKeysRouter.put("/management-keys/:keyId", async (c) => {
	const loaded = await managementContext(c); if (!loaded) return c.json({ error: "forbidden" }, 403, PRIVATE_NO_STORE_HEADERS); const body: Record<string, any> = await c.req.json<Record<string, any>>().catch(() => ({})); const update: Record<string, unknown> = {};
	if (typeof body.name === "string" && body.name.trim()) update.name = body.name.trim(); if (typeof body.paused === "boolean") update.status = body.paused ? "paused" : "active";
	try { const expiry = optionalExpiry(body.expiresAt); if (expiry !== undefined) update.expires_at = expiry; } catch { return c.json({ error: "invalid_expiry" }, 400, PRIVATE_NO_STORE_HEADERS); }
	if (body.template) { const scopes = templateScopes(String(body.template)); if (!scopes) return c.json({ error: "invalid_scopes" }, 400, PRIVATE_NO_STORE_HEADERS); update.scopes = JSON.stringify(scopes); }
	// Widening what a management key can do is like making a new one.
	if (body.template) { const stepUp = await requireStepUp({ client: loaded.context.client, user: loaded.user, workspaceId: loaded.context.workspaceId, action: "api_keys" }); if (stepUp) return c.json(stepUp, 403, PRIVATE_NO_STORE_HEADERS); }
	if (body.limits) { const limits = limitMetadata(body.limits); Object.assign(update, { daily_limit_requests: limits.dailyRequests, weekly_limit_requests: limits.weeklyRequests, monthly_limit_requests: limits.monthlyRequests, daily_limit_cost_nanos: limits.dailyCostNanos, weekly_limit_cost_nanos: limits.weeklyCostNanos, monthly_limit_cost_nanos: limits.monthlyCostNanos, ...(typeof body.limits.softBlocked === "boolean" ? { soft_blocked: body.limits.softBlocked } : {}) }); }
	const keyStateChanged = ["status", "soft_blocked", "expires_at"].some((field) => field in update);
	if (keyStateChanged && isUsableKey({ ...loaded.key, ...update })) {
		try { await enforceKeyLimit(loaded.context, c.env, "management", loaded.key.id); }
		catch (error) { if (error instanceof Error && error.message === "key_limit_reached") return c.json({ error: "key_limit_reached" }, 409, PRIVATE_NO_STORE_HEADERS); return c.json({ error: "key_write_failed" }, 503, PRIVATE_NO_STORE_HEADERS); }
	}
	const result = await loaded.context.client.from("management_keys").update(update).eq("id", loaded.key.id).eq("workspace_id", loaded.context.workspaceId); if (result.error) return c.json({ error: "key_write_failed" }, 503, PRIVATE_NO_STORE_HEADERS);
	const action = body.limits ? "management_key.limits_updated" : body.template ? "management_key.access_updated" : typeof body.paused === "boolean" ? (body.paused ? "management_key.paused" : "management_key.resumed") : "management_key.updated";
	await recordWorkspaceAuditEvent(loaded.context.client, { workspaceId: loaded.context.workspaceId, actorUserId: loaded.user.id, action, targetType: "management_key", targetId: loaded.key.id, targetName: String(update.name ?? loaded.key.name ?? ""), metadata: { changedFields: Object.keys(update).filter((field) => field !== "scopes"), ...(body.template ? { accessTemplate: body.template } : {}), ...(body.limits ? { limits: limitMetadata(body.limits) } : {}), ...(update.status ? { status: update.status } : {}), ...("expires_at" in update ? { expiresAt: update.expires_at } : {}) }, requestId: requestId(c) });
	return c.json({ success: true }, 200, PRIVATE_NO_STORE_HEADERS);
});

accountSettingsKeysRouter.delete("/management-keys/:keyId", async (c) => {
	const loaded = await managementContext(c); if (!loaded) return c.json({ error: "forbidden" }, 403, PRIVATE_NO_STORE_HEADERS); const confirm = c.req.query("confirmName"); if (confirm && confirm !== loaded.key.name) return c.json({ error: "confirmation_mismatch" }, 409, PRIVATE_NO_STORE_HEADERS);
	const stepUp = await requireStepUp({ client: loaded.context.client, user: loaded.user, workspaceId: loaded.context.workspaceId, action: "deletions" }); if (stepUp) return c.json(stepUp, 403, PRIVATE_NO_STORE_HEADERS);
	const result = await loaded.context.client.from("management_keys").delete().eq("id", loaded.key.id).eq("workspace_id", loaded.context.workspaceId); if (result.error) return c.json({ error: "key_write_failed" }, 503, PRIVATE_NO_STORE_HEADERS);
	await recordWorkspaceAuditEvent(loaded.context.client, { workspaceId: loaded.context.workspaceId, actorUserId: loaded.user.id, action: "management_key.deleted", targetType: "management_key", targetId: loaded.key.id, targetName: loaded.key.name, metadata: { prefix: loaded.key.prefix ?? null }, requestId: requestId(c) });
	return c.json({ success: true }, 200, PRIVATE_NO_STORE_HEADERS);
});
