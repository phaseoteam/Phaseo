import { Hono } from "hono";
import { oauthClientWriteRefused } from "@/auth/oauthClientWrites";
import { hasOAuthClientToken, requireUser } from "@/auth/requireUser";
import { getDataClient } from "@/data/supabase";
import type { Env } from "@/env";
import { PRIVATE_NO_STORE_HEADERS } from "@/http/cache";
import { normaliseCountryCode } from "@/lib/countryCodes";
import {
	DISPLAY_PREFERENCE_SELECT,
	displayPreferencesFromRow,
} from "@/lib/displayPreferences";
import { providerAccountWorkspaceId } from "./provider-account";

function cookieValue(request: Request, name: string): string | null {
	for (const segment of (request.headers.get("cookie") ?? "").split(";")) {
		const separator = segment.indexOf("=");
		if (separator < 0 || segment.slice(0, separator).trim() !== name) continue;
		const value = segment.slice(separator + 1).trim();
		try { return decodeURIComponent(value) || null; } catch { return value || null; }
	}
	return null;
}

function metadataString(metadata: Record<string, unknown>, keys: string[]): string | null {
	for (const key of keys) {
		const value = metadata[key];
		if (typeof value === "string" && value.trim()) return value.trim();
	}
	return null;
}

function normalizeBetaFeatures(value: unknown): Record<string, boolean> {
	if (!value || typeof value !== "object" || Array.isArray(value)) return {};
	return Object.fromEntries(
		Object.entries(value).filter((entry): entry is [string, boolean] =>
			typeof entry[1] === "boolean",
		),
	);
}

function isMissingCountryColumn(error: unknown) {
	const value = error && typeof error === "object" ? error as Record<string, unknown> : {};
	const message = String(value.message ?? "").toLowerCase();
	return ["declared_country_code", "country_declared_at"].some((column) => message.includes(column));
}

type WorkspaceMembershipRow = {
	workspace_id?: string | null;
	workspaces?: { id?: string | null; name?: string | null } | Array<{ id?: string | null; name?: string | null }> | null;
};

function workspaceFromMembership(row: WorkspaceMembershipRow): { id: string; name: string } | null {
	const workspace = Array.isArray(row.workspaces) ? row.workspaces[0] : row.workspaces;
	const id = String(workspace?.id ?? row.workspace_id ?? "").trim();
	const name = String(workspace?.name ?? "").trim();
	return id && name ? { id, name } : null;
}

function escapeLikePattern(value: string): string {
	return value.replace(/[\\%_]/g, "\\$&");
}

// Gateway keys were renamed from the legacy `aistats` namespace to `phaseo`.
// Keep accepting both here so the test endpoint does not reject a key before
// the gateway gets a chance to authenticate it.
const GATEWAY_API_KEY_PATTERN = /^(?:phaseo_v1|aistats(?:_v\d+)?)_sk_[A-Za-z0-9_-]{16,}$/;

export const accountAuthRouter = new Hono<{ Bindings: Env }>();

accountAuthRouter.get("/status", async (c) => {
	const user = await requireUser(c.req.raw, c.env);
	if (!user) {
		return c.json({ isAdmin: false, role: null, signedIn: false }, 200, PRIVATE_NO_STORE_HEADERS);
	}
	const { data, error } = await getDataClient(c.env)
		.from("users")
		.select("role")
		.eq("user_id", user.id)
		.maybeSingle();
	if (error) {
		console.error("[web-api/account/auth] status failed", { userId: user.id, error });
		return c.json({ error: "auth_status_unavailable" }, 503, PRIVATE_NO_STORE_HEADERS);
	}
	return c.json({
		isAdmin: String(data?.role ?? "").toLowerCase() === "admin",
		role: data?.role ?? null,
		signedIn: true,
	}, 200, PRIVATE_NO_STORE_HEADERS);
});

accountAuthRouter.get("/onboarding", async (c) => {
	const user = await requireUser(c.req.raw, c.env);
	if (!user) return c.json({ signedIn: false, user: null, workspaces: [] }, 200, PRIVATE_NO_STORE_HEADERS);
	const client = getDataClient(c.env);
	const [countryUserResult, workspacesResult] = await Promise.all([
		client.from("users").select("onboarding_state,onboarding_completed_at,default_workspace_id,declared_country_code,country_declared_at").eq("user_id", user.id).maybeSingle(),
		client.from("workspace_members").select("workspace_id,role,workspaces(id,name)").eq("user_id", user.id).in("role", ["owner", "admin"]),
	]);
	let userResult = countryUserResult;
	let countryStorageAvailable = true;
	if (countryUserResult.error && isMissingCountryColumn(countryUserResult.error)) {
		countryStorageAvailable = false;
		userResult = await client.from("users").select("onboarding_state,onboarding_completed_at,default_workspace_id").eq("user_id", user.id).maybeSingle() as typeof countryUserResult;
	}
	if (userResult.error || workspacesResult.error) return c.json({ error: "onboarding_unavailable" }, 503, PRIVATE_NO_STORE_HEADERS);
	return c.json({ signedIn: true, user: userResult.data ?? null, workspaces: workspacesResult.data ?? [], countryStorageAvailable }, 200, PRIVATE_NO_STORE_HEADERS);
});

accountAuthRouter.get("/workspace", async (c) => {
	const user = await requireUser(c.req.raw, c.env);
	if (!user) return c.json({ signedIn: false, workspaceId: null }, 200, PRIVATE_NO_STORE_HEADERS);
	const client = getDataClient(c.env);
	const requested = String(c.req.query("requested") ?? "").trim();
	const requestedRoles = String(c.req.query("roles") ?? "").split(",").map((value) => value.trim().toLowerCase()).filter(Boolean);
	const [userResult, membershipsResult, ownedResult] = await Promise.all([
		client.from("users").select("default_workspace_id").eq("user_id", user.id).maybeSingle(),
		client.from("workspace_members").select("workspace_id,role").eq("user_id", user.id).order("workspace_id", { ascending: true }),
		client.from("workspaces").select("id").eq("owner_user_id", user.id).order("id", { ascending: true }),
	]);
	if (userResult.error || membershipsResult.error || ownedResult.error) return c.json({ error: "workspace_unavailable" }, 503, PRIVATE_NO_STORE_HEADERS);
	const roleAllowed = (role: string) => requestedRoles.length === 0 || requestedRoles.includes(role) || (role === "owner" && requestedRoles.includes("admin"));
	const accessible = new Set([
		...(membershipsResult.data ?? []).filter((row) => roleAllowed(String(row.role ?? "member").toLowerCase())).map((row) => String(row.workspace_id ?? "")),
		...((roleAllowed("owner") ? ownedResult.data : []) ?? []).map((row) => String(row.id ?? "")),
	].filter(Boolean));
	const defaultWorkspaceId = String(userResult.data?.default_workspace_id ?? "").trim();
	const workspaceId = (requested && accessible.has(requested) ? requested : null) ?? (defaultWorkspaceId && accessible.has(defaultWorkspaceId) ? defaultWorkspaceId : null) ?? [...accessible].sort()[0] ?? null;
	// Persisting moves the default workspace, which browser chat uses with none selected, so a token issued to
	// an app (the CLI and desktop app too) only resolves. The person's own sessions still persist.
	if (workspaceId && workspaceId !== defaultWorkspaceId && c.req.query("persist") === "1" && !hasOAuthClientToken(c.req.raw)) {
		const update = await client.from("users").update({ default_workspace_id: workspaceId }).eq("user_id", user.id);
		if (update.error) return c.json({ error: "workspace_unavailable" }, 503, PRIVATE_NO_STORE_HEADERS);
	}
	return c.json({ signedIn: true, userId: user.id, workspaceId }, 200, PRIVATE_NO_STORE_HEADERS);
});

// Restricted mode: whether the workspace the dashboard would open (the requested one when accessible, else the
// default, else the first) is restricted, so the web app can show the review page instead of the dashboard.
accountAuthRouter.get("/restriction", async (c) => {
	const user = await requireUser(c.req.raw, c.env);
	if (!user) return c.json({ signedIn: false, workspaceId: null, restricted: false }, 200, PRIVATE_NO_STORE_HEADERS);
	const client = getDataClient(c.env);
	const requested = String(c.req.query("requested") ?? "").trim();
	const [userResult, membershipsResult, ownedResult] = await Promise.all([
		client.from("users").select("default_workspace_id").eq("user_id", user.id).maybeSingle(),
		client.from("workspace_members").select("workspace_id,workspaces:workspaces!inner(restricted_at)").eq("user_id", user.id),
		client.from("workspaces").select("id,restricted_at").eq("owner_user_id", user.id),
	]);
	if (userResult.error || membershipsResult.error || ownedResult.error) return c.json({ error: "workspace_unavailable" }, 503, PRIVATE_NO_STORE_HEADERS);
	const restrictedById = new Map<string, boolean>();
	for (const row of (membershipsResult.data ?? []) as Array<{ workspace_id: string; workspaces: { restricted_at: string | null } | Array<{ restricted_at: string | null }> | null }>) {
		const workspace = Array.isArray(row.workspaces) ? row.workspaces[0] : row.workspaces;
		restrictedById.set(String(row.workspace_id), Boolean(workspace?.restricted_at));
	}
	for (const row of ownedResult.data ?? []) restrictedById.set(String(row.id), Boolean(row.restricted_at));
	const defaultWorkspaceId = String(userResult.data?.default_workspace_id ?? "").trim();
	const workspaceId = (requested && restrictedById.has(requested) ? requested : null)
		?? (defaultWorkspaceId && restrictedById.has(defaultWorkspaceId) ? defaultWorkspaceId : null)
		?? [...restrictedById.keys()].sort()[0] ?? null;
	return c.json({ signedIn: true, workspaceId, restricted: workspaceId ? restrictedById.get(workspaceId) === true : false }, 200, PRIVATE_NO_STORE_HEADERS);
});

accountAuthRouter.get("/workspace-access", async (c) => {
	const user = await requireUser(c.req.raw, c.env);
	if (!user) return c.json({ allowed: false, role: null, userId: null }, 401, PRIVATE_NO_STORE_HEADERS);
	const workspaceId = String(c.req.query("workspaceId") ?? "").trim();
	if (!workspaceId) return c.json({ allowed: false, role: null, userId: user.id }, 400, PRIVATE_NO_STORE_HEADERS);
	const client = getDataClient(c.env);
	const [membership, workspace] = await Promise.all([
		client.from("workspace_members").select("role").eq("user_id", user.id).eq("workspace_id", workspaceId).maybeSingle(),
		client.from("workspaces").select("owner_user_id").eq("id", workspaceId).maybeSingle(),
	]);
	if (membership.error || workspace.error) return c.json({ error: "workspace_unavailable" }, 503, PRIVATE_NO_STORE_HEADERS);
	const role = workspace.data?.owner_user_id === user.id ? "owner" : String(membership.data?.role ?? "").toLowerCase() || null;
	const requestedRoles = String(c.req.query("roles") ?? "").split(",").map((value) => value.trim().toLowerCase()).filter(Boolean);
	const allowed = Boolean(role) && (requestedRoles.length === 0 || requestedRoles.includes(role!) || (role === "owner" && requestedRoles.includes("admin")));
	return c.json({ allowed, role, userId: user.id }, allowed ? 200 : 403, PRIVATE_NO_STORE_HEADERS);
});

accountAuthRouter.post("/workspace-accessed", async (c) => {
	const user = await requireUser(c.req.raw, c.env);
	if (!user) return c.json({ error: "unauthorized" }, 401, PRIVATE_NO_STORE_HEADERS);
	const body: { workspaceId?: unknown } = await c.req.json<{ workspaceId?: unknown }>().catch(() => ({}));
	const workspaceId = typeof body.workspaceId === "string" ? body.workspaceId.trim() : "";
	if (!workspaceId || workspaceId.length > 128) {
		return c.json({ error: "invalid_workspace_id" }, 400, PRIVATE_NO_STORE_HEADERS);
	}

	const client = getDataClient(c.env);
	const membership = await client
		.from("workspace_members")
		.select("workspace_id")
		.eq("user_id", user.id)
		.eq("workspace_id", workspaceId)
		.maybeSingle();
	if (membership.error) return c.json({ error: "workspace_access_unavailable" }, 503, PRIVATE_NO_STORE_HEADERS);
	if (!membership.data) {
		const ownedWorkspace = await client
			.from("workspaces")
			.select("id")
			.eq("id", workspaceId)
			.eq("owner_user_id", user.id)
			.maybeSingle();
		if (ownedWorkspace.error) return c.json({ error: "workspace_access_unavailable" }, 503, PRIVATE_NO_STORE_HEADERS);
		if (!ownedWorkspace.data) return c.json({ error: "workspace_not_accessible" }, 403, PRIVATE_NO_STORE_HEADERS);
		return c.json({ ok: true }, 200, PRIVATE_NO_STORE_HEADERS);
	}

	const update = await client
		.from("workspace_members")
		.update({ last_accessed_at: new Date().toISOString() })
		.eq("user_id", user.id)
		.eq("workspace_id", workspaceId);
	if (update.error) return c.json({ error: "workspace_access_unavailable" }, 503, PRIVATE_NO_STORE_HEADERS);
	return c.json({ ok: true }, 200, PRIVATE_NO_STORE_HEADERS);
});

accountAuthRouter.get("/workspaces", async (c) => {
	const user = await requireUser(c.req.raw, c.env);
	if (!user) return c.json({ workspaces: [] }, 401, PRIVATE_NO_STORE_HEADERS);
	const result = await getDataClient(c.env).from("workspace_members").select("role,workspace_id,workspaces:workspaces(id,name,slug)").eq("user_id", user.id);
	if (result.error) return c.json({ error: "workspace_unavailable" }, 503, PRIVATE_NO_STORE_HEADERS);
	const workspaces = (result.data ?? []).flatMap((row) => {
		const workspace = Array.isArray(row.workspaces) ? row.workspaces[0] : row.workspaces;
		if (!workspace?.id) return [];
		return [{ id: String(workspace.id), name: String(workspace.name ?? workspace.slug ?? workspace.id), role: String(row.role ?? "member") }];
	});
	return c.json({ workspaces }, 200, PRIVATE_NO_STORE_HEADERS);
});

accountAuthRouter.post("/test-key", async (c) => {
	const user = await requireUser(c.req.raw, c.env);
	if (!user) return c.json({ ok: false, message: "Sign in to test API keys." }, 401, PRIVATE_NO_STORE_HEADERS);
	const body: { apiKey?: unknown } = await c.req.json().catch(() => ({}));
	const apiKey = typeof body.apiKey === "string" ? body.apiKey.trim() : "";
	if (!GATEWAY_API_KEY_PATTERN.test(apiKey)) return c.json({ ok: false, message: "This does not look like a Phaseo API key." }, 400, PRIVATE_NO_STORE_HEADERS);
	const raw = c.env.NEXT_PUBLIC_GATEWAY_API_URL ?? c.env.NEXT_PUBLIC_API_URL ?? c.env.AI_STATS_GATEWAY_URL ?? "https://api.phaseo.app";
	const base = raw.replace(/\/+$/, ""); const gateway = base.endsWith("/v1") ? base : `${base}/v1`;
	try {
		const response = await fetch(`${gateway}/models?endpoints=chat/completions`, { headers: { Authorization: `Bearer ${apiKey}` } });
		const payload: any = await response.json().catch(() => null);
		if (!response.ok) { const message = typeof payload?.error?.message === "string" ? payload.error.message : typeof payload?.message === "string" ? payload.message : response.status === 401 ? "The gateway rejected this key." : "The gateway could not verify this key."; return c.json({ ok: false, status: response.status, message }, 400, PRIVATE_NO_STORE_HEADERS); }
		const modelCount = Array.isArray(payload?.data) ? payload.data.length : Array.isArray(payload) ? payload.length : null;
		return c.json({ ok: true, status: response.status, modelCount }, 200, PRIVATE_NO_STORE_HEADERS);
	} catch { return c.json({ ok: false, message: "Could not reach the gateway to test this key." }, 502, PRIVATE_NO_STORE_HEADERS); }
});

/** What a consent screen shows about an app; never its secret hash, owner, workspace or redirect URIs. */
const OAUTH_CONSENT_APP_COLUMNS = "client_id,name,description,logo_url,homepage_url,privacy_policy_url,terms_of_service_url,allowed_scopes,is_first_party,beta_status,status";

accountAuthRouter.get("/oauth-consent", async (c) => {
	const user = await requireUser(c.req.raw, c.env);
	if (!user) return c.json({ error: "unauthorized" }, 401, PRIVATE_NO_STORE_HEADERS);
	const clientId = String(c.req.query("clientId") ?? "").trim();
	const client = getDataClient(c.env);
	const [metadata, firstParty, memberships] = await Promise.all([
		clientId ? client.from("oauth_app_metadata").select(OAUTH_CONSENT_APP_COLUMNS).eq("client_id", clientId).eq("status", "active").maybeSingle() : Promise.resolve({ data: null, error: null }),
		clientId ? client.from("oauth_clients").select("id,name,description,logo_url,homepage_url,redirect_uris,status").eq("id", clientId).eq("status", "active").maybeSingle() : Promise.resolve({ data: null, error: null }),
		client.from("workspace_members").select("workspace_id,teams:workspaces(id,name)").eq("user_id", user.id),
	]);
	if (metadata.error || firstParty.error || memberships.error) return c.json({ error: "oauth_consent_unavailable" }, 503, PRIVATE_NO_STORE_HEADERS);
	const workspaces = (memberships.data ?? []).flatMap((row) => { const team = Array.isArray(row.teams) ? row.teams[0] : row.teams; return team?.id ? [{ id: String(team.id), name: String(team.name ?? team.id) }] : []; });
	return c.json({ appMetadata: metadata.data ?? null, firstPartyClient: firstParty.data ?? null, workspaces }, 200, PRIVATE_NO_STORE_HEADERS);
});

accountAuthRouter.post("/oauth-consent/validate", async (c) => {
	const user = await requireUser(c.req.raw, c.env);
	if (!user) return c.json({ error: "Unauthorized" }, 401, PRIVATE_NO_STORE_HEADERS);
	const body: { clientId?: string; workspaceIds?: string[] } = await c.req.json<{ clientId?: string; workspaceIds?: string[] }>().catch(() => ({}));
	const clientId = String(body.clientId ?? "").trim();
	const workspaceIds = [...new Set((Array.isArray(body.workspaceIds) ? body.workspaceIds : []).map(String).map((value) => value.trim()).filter(Boolean))];
	if (!clientId || !workspaceIds.length) return c.json({ error: "Select at least one team to authorize" }, 400, PRIVATE_NO_STORE_HEADERS);
	const client = getDataClient(c.env);
	const membership = await client.from("workspace_members").select("workspace_id").eq("user_id", user.id).in("workspace_id", workspaceIds);
	if (membership.error || new Set((membership.data ?? []).map((row) => String(row.workspace_id))).size !== workspaceIds.length) return c.json({ error: "You don't have permission to authorize for one or more selected teams" }, 403, PRIVATE_NO_STORE_HEADERS);
	if (clientId !== "phaseo_cli") {
		const app = await client.from("oauth_app_metadata").select("id").eq("client_id", clientId).eq("status", "active").maybeSingle();
		if (app.error || !app.data) return c.json({ error: "OAuth application not found or inactive" }, 404, PRIVATE_NO_STORE_HEADERS);
	}
	return c.json({ valid: true }, 200, PRIVATE_NO_STORE_HEADERS);
});

const ONBOARDING_SELECTION_FIELDS = ["workspaceId", "selectedKeyId", "createdKeyId"] as const;

accountAuthRouter.put("/onboarding", async (c) => {
	const user = await requireUser(c.req.raw, c.env);
	if (!user) return c.json({ error: "unauthorized" }, 401, PRIVATE_NO_STORE_HEADERS);
	const body: Record<string, unknown> = await c.req.json<Record<string, unknown>>().catch(() => ({}));
	// The saved workspace and key pick where onboarding in the dashboard creates and uses a key, so an app's
	// token may record progress but not choose them.
	if (ONBOARDING_SELECTION_FIELDS.some((field) => Object.prototype.hasOwnProperty.call(body, field)) && hasOAuthClientToken(c.req.raw)) {
		return oauthClientWriteRefused(c);
	}
	const client = getDataClient(c.env);
	let existing = await client.from("users").select("onboarding_state,declared_country_code").eq("user_id", user.id).maybeSingle();
	let countryStorageAvailable = true;
	if (existing.error && isMissingCountryColumn(existing.error)) {
		countryStorageAvailable = false;
		existing = await client.from("users").select("onboarding_state").eq("user_id", user.id).maybeSingle() as typeof existing;
	}
	if (existing.error) return c.json({ error: "onboarding_unavailable" }, 503, PRIVATE_NO_STORE_HEADERS);
	const hasCountryInput = Object.prototype.hasOwnProperty.call(body, "countryCode");
	const countryCode = hasCountryInput ? normaliseCountryCode(body.countryCode) : null;
	if (hasCountryInput && !countryCode) {
		return c.json({ error: "invalid_country_code" }, 400, PRIVATE_NO_STORE_HEADERS);
	}
	const existingCountry = normaliseCountryCode(existing.data?.declared_country_code);
	if (
		countryStorageAvailable &&
		(body.status === "completed" || body.status === "skipped") &&
		!(countryCode ?? existingCountry)
	) {
		return c.json({ error: "country_required" }, 400, PRIVATE_NO_STORE_HEADERS);
	}
	const current = existing.data?.onboarding_state && typeof existing.data.onboarding_state === "object" && !Array.isArray(existing.data.onboarding_state) ? existing.data.onboarding_state as Record<string, unknown> : {};
	const next: Record<string, unknown> = { ...current, updatedAt: new Date().toISOString() };
	for (const key of ["workspaceId", "selectedModelId", "selectedKeyId", "createdKeyId", "keyPrefix"] as const) if (Object.prototype.hasOwnProperty.call(body, key)) next[key] = body[key];
	if (["started", "completed", "skipped"].includes(String(body.status))) next.status = body.status;
	if (Array.isArray(body.completedSteps)) next.completedSteps = Array.from(new Set([...(Array.isArray(current.completedSteps) ? current.completedSteps : []), ...body.completedSteps].map((value) => String(value ?? "").trim()).filter((value) => /^[a-z0-9_-]+$/i.test(value))));
	const update: Record<string, unknown> = { onboarding_state: next, updated_at: new Date().toISOString() };
	if (countryStorageAvailable && countryCode) {
		update.declared_country_code = countryCode;
		update.country_declared_at = new Date().toISOString();
	}
	if (body.status === "completed" || body.status === "skipped") update.onboarding_completed_at = new Date().toISOString();
	// The whole saved state is written back. For an app's token, only over the state it read: otherwise its
	// progress update could put back a workspace or key the person changed in the dashboard meanwhile. (The
	// dashboard's own overlapping saves of the same page keep last-write-wins.)
	if (hasOAuthClientToken(c.req.raw)) {
		const stored = existing.data?.onboarding_state ?? null;
		const guarded = client.from("users").update(update).eq("user_id", user.id);
		const result = await (stored === null ? guarded.is("onboarding_state", null) : guarded.eq("onboarding_state", JSON.stringify(stored))).select("user_id");
		if (result.error) return c.json({ error: "onboarding_unavailable" }, 503, PRIVATE_NO_STORE_HEADERS);
		if (!result.data?.length) return c.json({ error: "onboarding_changed", message: "Onboarding changed since it was read. Read it again and retry." }, 409, PRIVATE_NO_STORE_HEADERS);
		return c.json({ state: next }, 200, PRIVATE_NO_STORE_HEADERS);
	}
	const result = await client.from("users").update(update).eq("user_id", user.id);
	if (result.error) return c.json({ error: "onboarding_unavailable" }, 503, PRIVATE_NO_STORE_HEADERS);
	return c.json({ state: next }, 200, PRIVATE_NO_STORE_HEADERS);
});

accountAuthRouter.get("/statsig", async (c) => {
	const user = await requireUser(c.req.raw, c.env);
	if (!user) {
		return c.json({
			signedIn: false,
			profile: { betaOptIn: false, betaFeatures: {} },
		}, 200, PRIVATE_NO_STORE_HEADERS);
	}
	const { data, error } = await getDataClient(c.env)
		.from("users")
		.select("beta_opt_in,beta_features,role")
		.eq("user_id", user.id)
		.maybeSingle();
	if (error) {
		console.error("[web-api/account/auth] statsig failed", { userId: user.id, error });
		return c.json({ error: "auth_statsig_unavailable" }, 503, PRIVATE_NO_STORE_HEADERS);
	}
	const isAdmin = String(data?.role ?? "").toLowerCase() === "admin";
	const betaFeatures = normalizeBetaFeatures(data?.beta_features);
	if (isAdmin) betaFeatures.chat_realtime_voice = true;
	else delete betaFeatures.chat_realtime_voice;
	return c.json({
		signedIn: true,
		user: { id: user.id, email: user.email },
		profile: {
			betaOptIn: Boolean(data?.beta_opt_in) || isAdmin,
			betaFeatures,
		},
	}, 200, PRIVATE_NO_STORE_HEADERS);
});

accountAuthRouter.get("/header", async (c) => {
	const user = await requireUser(c.req.raw, c.env);
	if (!user) {
		return c.json({ isLoggedIn: false, teams: [] }, 200, PRIVATE_NO_STORE_HEADERS);
	}
	try {
		const client = getDataClient(c.env);
		const searchQuery = String(c.req.query("q") ?? "").trim().slice(0, 120);
		const limitParam = c.req.query("limit");
		const offsetParam = c.req.query("offset");
		const isPaged = limitParam !== undefined || offsetParam !== undefined || searchQuery.length > 0;
		const pageSize = isPaged
			? Math.min(50, Math.max(1, Math.floor(Number(limitParam) || 50)))
			: 0;
		const offset = isPaged
			? Math.min(1_000_000, Math.max(0, Math.floor(Number(offsetParam) || 0)))
			: 0;
		const userResult = await client.from("users")
			.select(`default_workspace_id,role,display_name,${DISPLAY_PREFERENCE_SELECT}`)
			.eq("user_id", user.id)
			.maybeSingle();
		if (userResult.error) throw userResult.error;
		const defaultWorkspaceId = String(userResult.data?.default_workspace_id ?? "").trim();
		const role = String(userResult.data?.role ?? "").trim();
		let teams: Array<{ id: string; name: string }> = [];
		let teamsHasMore: boolean | undefined;
		let providerWorkspaceId: string | null;

		if (isPaged) {
			const searchPattern = searchQuery ? `%${escapeLikePattern(searchQuery)}%` : null;
			let membershipsQuery = client
				.from("workspace_members")
				.select("workspace_id,last_accessed_at,workspaces:workspaces!inner(id,name)")
				.eq("user_id", user.id);
			if (searchPattern) membershipsQuery = membershipsQuery.ilike("workspaces.name", searchPattern);
			const [membershipPage, links] = await Promise.all([
				membershipsQuery
					.order("last_accessed_at", { ascending: false, nullsFirst: false })
					.order("workspace_id", { ascending: true })
					.range(offset, offset + pageSize),
				client.from("provider_account_links")
					.select("workspace_id,linked_by,status")
					.eq("linked_by", user.id)
					.eq("status", "active"),
			]);
			if (membershipPage.error || links.error) throw membershipPage.error ?? links.error;
			providerWorkspaceId = providerAccountWorkspaceId(user.id, role, links.data ?? []);
			const pageRows = (membershipPage.data ?? []) as WorkspaceMembershipRow[];
			teamsHasMore = pageRows.length > pageSize;
			teams = pageRows.slice(0, pageSize)
				.map(workspaceFromMembership)
				.filter((team): team is { id: string; name: string } => Boolean(team));

			if (!searchQuery && offset === 0) {
				const activeWorkspaceId = cookieValue(c.req.raw, "activeWorkspaceId") ?? defaultWorkspaceId;
				if (activeWorkspaceId) {
					const activeIndex = teams.findIndex((team) => team.id === activeWorkspaceId);
					if (activeIndex >= 0) {
						teams = [teams[activeIndex]!, ...teams.filter((_, index) => index !== activeIndex)];
					} else {
						const activeMembership = await client
							.from("workspace_members")
							.select("workspace_id,last_accessed_at,workspaces:workspaces!inner(id,name)")
							.eq("user_id", user.id)
							.eq("workspace_id", activeWorkspaceId)
							.maybeSingle();
						if (activeMembership.error) throw activeMembership.error;
						const activeTeam = activeMembership.data
							? workspaceFromMembership(activeMembership.data as WorkspaceMembershipRow)
							: null;
						if (activeTeam) {
							teams = [activeTeam, ...teams].slice(0, pageSize);
							teamsHasMore = true;
						}
					}
				}
			}

			if (teams.length === 0 && ["admin", "editor"].includes(role.toLowerCase())) {
				let workspacesQuery = client.from("workspaces").select("id,name");
				if (searchPattern) workspacesQuery = workspacesQuery.ilike("name", searchPattern);
				const workspacePage = await workspacesQuery
					.order("name", { ascending: true })
					.range(offset, offset + pageSize);
				if (workspacePage.error) throw workspacePage.error;
				const rows = workspacePage.data ?? [];
				teamsHasMore = rows.length > pageSize;
				teams = rows.slice(0, pageSize)
					.map((row) => ({ id: String(row.id ?? ""), name: String(row.name ?? "").trim() }))
					.filter((team) => team.id && team.name);
			}
		} else {
			const [membershipResult, ownedResult] = await Promise.all([
				client.from("workspace_members").select("workspace_id").eq("user_id", user.id),
				client.from("workspaces").select("id").eq("owner_user_id", user.id),
			]);
			if (membershipResult.error || ownedResult.error) throw membershipResult.error ?? ownedResult.error;
			const workspaceIds = Array.from(new Set([
				...(membershipResult.data ?? []).map((row) => String(row.workspace_id ?? "").trim()),
				...(ownedResult.data ?? []).map((row) => String(row.id ?? "").trim()),
				defaultWorkspaceId,
			].filter(Boolean)));
			const links = workspaceIds.length ? await client.from("provider_account_links")
				.select("workspace_id,linked_by,status").in("workspace_id", workspaceIds).eq("status", "active") : { data: [], error: null };
			if (links.error) throw links.error;
			providerWorkspaceId = providerAccountWorkspaceId(user.id, role, links.data ?? []);
			if (workspaceIds.length > 0) {
				const { data, error } = await client
					.from("workspaces")
					.select("id,name")
					.in("id", workspaceIds);
				if (error) throw error;
				teams = (data ?? [])
					.map((row) => ({ id: String(row.id ?? ""), name: String(row.name ?? "").trim() }))
					.filter((team) => team.id && team.name);
			}
			if (teams.length === 0 && ["admin", "editor"].includes(role.toLowerCase())) {
				const { data, error } = await client.from("workspaces").select("id,name");
				if (error) throw error;
				teams = (data ?? [])
					.map((row) => ({ id: String(row.id ?? ""), name: String(row.name ?? "").trim() }))
					.filter((team) => team.id && team.name);
			}
			teams.sort((left, right) => {
				if (left.id === defaultWorkspaceId) return -1;
				if (right.id === defaultWorkspaceId) return 1;
				return left.name.localeCompare(right.name);
			});
		}

		const providerMode = providerWorkspaceId !== null;
		const currentTeamId = providerMode ? (providerWorkspaceId || undefined) :
			cookieValue(c.req.raw, "activeWorkspaceId") ?? (defaultWorkspaceId || undefined);
		const displayName = String(userResult.data?.display_name ?? "").trim()
			|| metadataString(user.userMetadata, ["full_name", "name"]);
		return c.json({
			isLoggedIn: true,
			providerMode,
			user: {
				id: user.id,
				email: user.email,
				displayName,
				avatarUrl: metadataString(user.userMetadata, ["avatar_url", "picture", "picture_url"]),
				createdAt: user.createdAt || null,
			},
			teams,
			...(teamsHasMore !== undefined ? { teamsHasMore } : {}),
			displayPreferences: displayPreferencesFromRow(userResult.data),
			...(currentTeamId ? { currentTeamId } : {}),
			...(role ? { userRole: role } : {}),
		}, 200, PRIVATE_NO_STORE_HEADERS);
	} catch (error) {
		console.error("[web-api/account/auth] header failed", { userId: user.id, error });
		return c.json({ error: "auth_header_unavailable" }, 503, PRIVATE_NO_STORE_HEADERS);
	}
});
