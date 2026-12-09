import { requireUser } from "@/auth/requireUser";
import { mcpConnectionsEnabled } from "@/lib/mcp-connections-access";
import { getDataClient } from "@/data/supabase";
import { WORKSPACE_RESTRICTED_MESSAGE, WORKSPACE_RESTRICTED_REASON } from "@/auth/restrictedWorkspace";
import type { Env } from "@/env";
import { traceContext } from "../../../../packages/shared/observability/index.mjs";
import { PRIVATE_NO_STORE_HEADERS } from "@/http/cache";

export type ChatProxyEnvelope = {
	baseUrl?: string;
	requestBody?: Record<string, unknown>;
	appHeaders?: Record<string, string>;
	debug?: boolean;
};

export type GatewayKeys = { apiKey: string; userId: string; workspaceId: string };
export type GatewayKeyError = { status: number; code: string; message: string };
type PreviewInferenceAccess =
	| { ok: true; preview: boolean }
	| { ok: false; status: number; code: string; message: string };
const BASE62 = "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789";
const PUBLIC_GATEWAY_BASE_URL = "https://api.phaseo.app/v1";
const ALLOWED_APP_HEADERS = new Set([
	"x-title",
	"http-referer",
	"x-app-id",
	"x-app-name",
]);
export const CANONICAL_CHAT_APP_HEADERS = {
	"x-app-id": "phaseo-chat",
	"x-app-name": "Phaseo Chat",
	"x-title": "Phaseo Chat",
	"http-referer": "https://phaseo.app/chat",
};

function cookieValue(request: Request, name: string): string {
	for (const segment of (request.headers.get("cookie") ?? "").split(";")) {
		const separator = segment.indexOf("=");
		if (separator < 0 || segment.slice(0, separator).trim() !== name) continue;
		const value = segment.slice(separator + 1).trim();
		try { return decodeURIComponent(value); } catch { return value; }
	}
	return "";
}

async function deterministicBase62(seed: string, length: number): Promise<string> {
	let output = "";
	for (let counter = 0; output.length < length; counter += 1) {
		const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(`${seed}:${counter}`)));
		for (const byte of digest) { output += BASE62[byte % BASE62.length]; if (output.length >= length) break; }
	}
	return output.slice(0, length);
}

export async function deriveChatGatewayKey(seed: string, workspaceId: string, userId: string): Promise<{ kid: string; secret: string }> {
	return {
		kid: await deterministicBase62(`${seed}:kid:${workspaceId}:${userId}`, 12),
		secret: await deterministicBase62(`${seed}:secret:${workspaceId}:${userId}`, 40),
	};
}

async function keyHash(pepper: string, secret: string): Promise<string> {
	const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(pepper), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
	const digest = new Uint8Array(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(secret)));
	return [...digest].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

function truthy(value: unknown): boolean { return ["1", "true", "yes", "on"].includes(String(value ?? "").trim().toLowerCase()); }

async function invalidateGatewayKey(env: Env, keyId: string): Promise<boolean> {
	const key = env.PHASEO_MANAGEMENT_KEY ?? env.PHASEO_CONTROL_KEY;
	if (!key || !env.PHASEO_CONTROL_SECRET) return false;
	const response = await fetch(`${(env.GATEWAY_API_ORIGIN ?? "http://localhost:8787").replace(/\/+$/, "")}/v1/keys/${encodeURIComponent(keyId)}/invalidate`, { method: "POST", headers: { Authorization: `Bearer ${key}`, "x-control-secret": env.PHASEO_CONTROL_SECRET } }).catch(() => null);
	return response?.ok === true;
}

/**
 * Whether a chat request names the person's connections (`phaseo:mcp` tools). Chat is the person's own
 * session, and picking connections in the composer is their choice for that chat, so the managed chat key
 * gets "Use my connections" (keys.connections_enabled) the first time they do, if the Statsig gate
 * mcp_connections is on for them (ensureChatGatewayKey). The gateway still checks the gate and that each
 * connection belongs to them, in this workspace.
 */
export function chatRequestUsesConnections(requestBody: Record<string, unknown> | undefined): boolean {
	const tools = requestBody?.tools;
	return Array.isArray(tools) && tools.some((tool) => Boolean(tool) && typeof tool === "object" && (tool as Record<string, unknown>).type === "phaseo:mcp");
}

export async function resolveChatWorkspace(request: Request, env: Env) {
	const user = await requireUser(request, env);
	if (!user) return { status: 401, code: "unauthorized", message: "Sign in is required to use chat" };
	const client = getDataClient(env);
	const [profile, memberships, owned] = await Promise.all([
		client.from("users").select("default_workspace_id").eq("user_id", user.id).maybeSingle(),
		client.from("workspace_members").select("workspace_id").eq("user_id", user.id).order("workspace_id", { ascending: true }),
		client.from("workspaces").select("id").eq("owner_user_id", user.id).order("id", { ascending: true }),
	]);
	if (profile.error || memberships.error || owned.error) return { status: 503, code: "workspace_unavailable", message: "Unable to resolve a workspace for chat" };
	const accessible = new Set([...(memberships.data ?? []).map((row) => String(row.workspace_id ?? "")), ...(owned.data ?? []).map((row) => String(row.id ?? ""))].filter(Boolean));
	const requested = cookieValue(request, "activeWorkspaceId").trim();
	// Chat runs in the workspace picked in the header. If that one can't be used (the user left it, or it was
	// deleted), say so rather than quietly sending under another workspace's rules and billing.
	if (requested && !accessible.has(requested)) return { status: 409, code: "active_workspace_unavailable", message: "The workspace picked in the header is not available. Pick another workspace to use chat" };
	const fallback = String(profile.data?.default_workspace_id ?? "").trim();
	// No workspace picked yet (the session normally sets the default one): the default, else the first available.
	const workspaceId = requested || (fallback && accessible.has(fallback) ? fallback : "") || [...accessible][0] || "";
	if (!workspaceId) return { status: 403, code: "no_workspace_membership", message: "A workspace is required to use chat" };
	return { user, client, workspaceId };
}

export async function resolveGatewayKeys(request: Request, env: Env, waitUntil: (promise: Promise<unknown>) => void, options: { connections?: boolean } = {}): Promise<GatewayKeys | GatewayKeyError> {
	const workspace = await resolveChatWorkspace(request, env);
	if ("status" in workspace) return workspace as GatewayKeyError;
	return ensureChatGatewayKey(env, workspace, waitUntil, options);
}

/** The signed-in member's managed gateway key for a workspace they belong to, created on first use. */
export async function ensureChatGatewayKey(
	env: Env,
	{ user, client, workspaceId }: { user: { id: string; email?: string | null; appMetadata: Record<string, unknown> }; client: ReturnType<typeof getDataClient>; workspaceId: string },
	waitUntil: (promise: Promise<unknown>) => void,
	options: { connections?: boolean } = {},
): Promise<GatewayKeys | GatewayKeyError> {
	const seed = String(env.CHAT_ROUTE_KEY_SEED ?? env.KEY_PEPPER_ACTIVE ?? "").trim();
	const pepper = String(env.KEY_PEPPER_ACTIVE ?? "").trim();
	if (!seed || !pepper) return { status: 503, code: "chat_key_configuration_missing", message: "Chat authentication is not configured" };
	const { kid, secret } = await deriveChatGatewayKey(seed, workspaceId, user.id);
	const apiKey = `phaseo_v1_sk_${kid}_${secret}`;
	const expectedHash = await keyHash(pepper, secret);
	// Restricted mode: a workspace under review can't generate. The gateway refuses its keys too; checking here
	// as well means chat (and the dashboard's classifier test) never sends the request or creates the key.
	// Chat asking for connections turns them on for its key only where the mcp_connections gate is on for this person.
	const [existing, workspace, connections] = await Promise.all([
		client.from("keys").select("id,workspace_id,status,hash,connections_enabled").eq("kid", kid).maybeSingle(),
		client.from("workspaces").select("restricted_at").eq("id", workspaceId).maybeSingle(),
		options.connections ? mcpConnectionsEnabled(env, client, { userId: user.id, email: user.email ?? null, workspaceId }) : Promise.resolve(false),
	]);
	if (workspace.error) return { status: 503, code: "workspace_status_unavailable", message: "Could not confirm this workspace's status. Retry shortly." };
	if (workspace.data?.restricted_at) return { status: 403, code: WORKSPACE_RESTRICTED_REASON, message: WORKSPACE_RESTRICTED_MESSAGE };
	if (existing.error) return { status: 503, code: "chat_key_lookup_failed", message: "Unable to prepare chat authentication" };
	if (!existing.data) {
		const inserted = await client.from("keys").insert({ workspace_id: workspaceId, name: "__chat_route_managed_key__", kid, hash: expectedHash, prefix: kid.slice(0, 6), status: "active", scopes: "[]", created_by: user.id, ...(connections ? { connections_enabled: true } : {}), daily_limit_requests: 0, weekly_limit_requests: 0, monthly_limit_requests: 0, daily_limit_cost_nanos: 0, weekly_limit_cost_nanos: 0, monthly_limit_cost_nanos: 0 });
		if (inserted.error && String(inserted.error.code ?? "") !== "23505") return { status: 503, code: "chat_key_create_failed", message: "Unable to prepare chat authentication" };
	} else {
		if (String(existing.data.workspace_id) !== workspaceId) return { status: 500, code: "chat_key_collision", message: "Unable to prepare chat authentication" };
		if (String(existing.data.status) !== "active") return { status: 403, code: "chat_key_inactive", message: "Chat authentication has been disabled" };
		const update: Record<string, unknown> = {};
		if (truthy(env.CHAT_ROUTE_FORCE_HASH_SYNC) && String(existing.data.hash ?? "").toLowerCase().trim() !== expectedHash) update.hash = expectedHash;
		if (connections && existing.data.connections_enabled !== true) update.connections_enabled = true;
		if (Object.keys(update).length) {
			const updated = await client.from("keys").update(update).eq("id", existing.data.id).eq("workspace_id", workspaceId);
			if (updated.error) return { status: 503, code: "chat_key_update_failed", message: "Unable to prepare chat authentication" };
			// The gateway caches the key's policy: refresh it before this request needs the new setting.
			if ("connections_enabled" in update) {
				if (!await invalidateGatewayKey(env, String(existing.data.id))) return { status: 503, code: "chat_key_sync_failed", message: "Chat couldn't turn on your connections. Try again." };
			} else waitUntil(invalidateGatewayKey(env, String(existing.data.id)));
		}
	}
	return { apiKey, userId: user.id, workspaceId };
}

function normalizeGatewayBaseUrl(value: string | undefined): string | undefined {
	const trimmed = value?.trim().replace(/^['"]|['"]$/g, "");
	if (!trimmed) return undefined;
	const base = trimmed.replace(/\/+$/, "");
	return base.endsWith("/v1") ? base : `${base}/v1`;
}

function isDevelopmentLocalGatewayBaseUrl(baseUrl: string, environment: string): boolean {
	if (environment === "production") return false;
	try { const url = new URL(baseUrl); return url.protocol === "http:" && ["127.0.0.1", "localhost"].includes(url.hostname) && url.port === "8787" && url.pathname.replace(/\/+$/, "") === "/v1"; } catch { return false; }
}

export function resolveGatewayBaseUrlForEnvironment(args: { configuredBaseUrl?: string; stagingBaseUrl?: string; requestedBaseUrl?: string; environment: string }): string | null {
	const configured = normalizeGatewayBaseUrl(args.configuredBaseUrl);
	const staging = normalizeGatewayBaseUrl(args.stagingBaseUrl);
	const requested = normalizeGatewayBaseUrl(args.requestedBaseUrl);
	if (args.environment === "production") {
		return configured ?? null;
	}
	if (requested && (requested === PUBLIC_GATEWAY_BASE_URL || requested === configured || requested === staging || isDevelopmentLocalGatewayBaseUrl(requested, args.environment))) return requested;
	return configured ?? PUBLIC_GATEWAY_BASE_URL;
}

function privateResponse(response: Response): Response {
	const headers = new Headers(response.headers);
	for (const [name, value] of Object.entries(PRIVATE_NO_STORE_HEADERS)) headers.set(name, value);
	return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
}

function jsonError(status: number, code: string, message: string): Response {
	return new Response(JSON.stringify({ error: code, message }), { status, headers: { "Content-Type": "application/json", ...PRIVATE_NO_STORE_HEADERS } });
}

type PreviewModelRow = {
	provider_slug?: unknown;
	model_slug?: unknown;
	canonical_model_slug?: unknown;
	provider_model_slug?: unknown;
	availability?: unknown;
	decision?: unknown;
	route_projection_status?: unknown;
};

type PreviewProviderRow = {
	base_url?: unknown;
	metadata?: unknown;
};

type PreviewRouteRow = {
	provider_slug?: unknown;
	model_slug?: unknown;
	provider_model_slug?: unknown;
	status?: unknown;
	provider_availability_status?: unknown;
	phaseo_status?: unknown;
	access_scope?: unknown;
};

export function parsePreviewModelTarget(value: unknown): { providerSlug: string; modelSlug: string } | null {
	if (typeof value !== "string") return null;
	const model = value.trim();
	const separator = model.indexOf(":");
	if (separator <= 0 || separator === model.length - 1) return null;
	const providerSlug = model.slice(0, separator).trim().toLowerCase();
	const modelSlug = model.slice(separator + 1).trim();
	if (!/^[a-z0-9][a-z0-9._-]*$/.test(providerSlug) || !modelSlug || modelSlug.length > 240) return null;
	return { providerSlug, modelSlug };
}

function previewModelCandidates(modelSlug: string): string[] {
	return [...new Set([modelSlug, modelSlug.split("/").at(-1) ?? ""].map((value) => value.trim()).filter(Boolean))];
}

function isPreviewModelRow(row: PreviewModelRow, candidates: Set<string>): boolean {
	if (String(row.decision ?? "pending").toLowerCase() === "rejected") return false;
	if (String(row.route_projection_status ?? "not_projected").toLowerCase() === "enabled") return false;
	return [row.model_slug, row.canonical_model_slug, row.provider_model_slug]
		.map((value) => String(value ?? "").trim())
		.some((value) => candidates.has(value));
}

function previewRouteMatches(row: PreviewModelRow, route: PreviewRouteRow): boolean {
	if (String(route.provider_slug ?? "").trim() !== String(row.provider_slug ?? "").trim()) return false;
	const modelCandidates = new Set([
		row.model_slug,
		row.canonical_model_slug,
		row.provider_model_slug,
	].map((value) => String(value ?? "").trim()).filter(Boolean));
	if (![route.model_slug, route.provider_model_slug]
		.map((value) => String(value ?? "").trim())
		.some((value) => modelCandidates.has(value))) return false;
	if (String(route.access_scope ?? "").trim().toLowerCase() !== "internal") return false;
	if (!["testing", "enabled"].includes(String(route.phaseo_status ?? "").trim().toLowerCase())) return false;
	if (!["active", "degraded", "disabled"].includes(String(route.status ?? "").trim().toLowerCase())) return false;
	return ["coming_soon", "preview", "available", "limited_access"]
		.includes(String(route.provider_availability_status ?? "").trim().toLowerCase());
}

async function previewTestingReadiness(
	client: ReturnType<typeof getDataClient>,
	preview: PreviewModelRow,
	): Promise<"ready" | "not_ready"> {
	const availability = String(preview.availability ?? "").trim().toLowerCase();
	if (["deprecated", "retired", "removed"].includes(availability)) return "not_ready";
	const provider = await client
		.from("v2_providers")
		.select("base_url,metadata")
		.eq("provider_slug", String(preview.provider_slug ?? "").trim())
		.maybeSingle();
	if (provider.error || !provider.data) return "not_ready";
	if (!String((provider.data as PreviewProviderRow).base_url ?? "").trim()) return "not_ready";
	const metadata = (provider.data as PreviewProviderRow).metadata;
	if (!metadata || typeof metadata !== "object" || Array.isArray(metadata)) return "not_ready";
	if ((metadata as Record<string, unknown>).adapter_ready !== true || (metadata as Record<string, unknown>).credentials_ready !== true) return "not_ready";
	const routes = await client
		.from("v2_model_provider_routes")
		.select("provider_slug,model_slug,provider_model_slug,status,provider_availability_status,phaseo_status,access_scope")
		.eq("provider_slug", String(preview.provider_slug ?? "").trim());
	if (routes.error) return "not_ready";
	return (routes.data ?? []).some((route: PreviewRouteRow) => previewRouteMatches(preview, route)) ? "ready" : "not_ready";
}

// Request fields that could send an internal (unbilled, unlimited) preview request to other models
// or switch on gateway debugging. Preview requests go to the one preview model only.
const PREVIEW_STRIPPED_FIELDS = ["models", "fallbacks", "fallback_models", "debug", "testing_mode", "testingMode"];

export function previewRequestBody(body: Record<string, unknown> | undefined): Record<string, unknown> {
	const next: Record<string, unknown> = { ...(body ?? {}) };
	for (const field of PREVIEW_STRIPPED_FIELDS) delete next[field];
	if (next.provider && typeof next.provider === "object" && !Array.isArray(next.provider)) {
		next.provider = { ...(next.provider as Record<string, unknown>), allow_fallbacks: false };
	}
	return next;
}

export async function hasPreviewInferenceAccess(
	requestBody: Record<string, unknown> | undefined,
	auth: GatewayKeys,
	env: Env,
): Promise<PreviewInferenceAccess> {
	const target = parsePreviewModelTarget(requestBody?.model);
	if (!target) return { ok: true, preview: false };

	const internalToken = String(env.GATEWAY_INTERNAL_TEST_TOKEN ?? "").trim();
	const client = getDataClient(env);
	const candidates = new Set(previewModelCandidates(target.modelSlug));
	const latestRun = await client
		.from("provider_catalog_sync_runs")
		.select("id")
		.eq("provider_slug", target.providerSlug)
		.eq("status", "applied")
		.order("created_at", { ascending: false })
		.limit(1)
		.maybeSingle();
	if (latestRun.error) {
		return {
			ok: false,
			status: 503,
			code: "preview_testing_unavailable",
			message: "Unable to verify access to this internal model.",
		};
	}
	if (!latestRun.data?.id) return { ok: true, preview: false };
	const previews = await client
		.from("provider_catalog_sync_models")
		.select("provider_slug,model_slug,canonical_model_slug,provider_model_slug,availability,decision,route_projection_status")
		.eq("run_id", latestRun.data.id)
		.eq("provider_slug", target.providerSlug)
		.in("model_slug", [...candidates])
		.limit(50);
	if (previews.error) {
		return {
			ok: false,
			status: 503,
			code: "preview_testing_unavailable",
			message: "Unable to verify access to this internal model.",
		};
	}
	const matchingPreview = (previews.data ?? []).find((row: PreviewModelRow) => isPreviewModelRow(row, candidates));
	if (!matchingPreview) {
		return { ok: true, preview: false };
	}
	if (internalToken.length < 128) {
		return {
			ok: false,
			status: 503,
			code: "preview_testing_unavailable",
			message: "Internal model testing is not configured on this environment.",
		};
	}

	const role = await client.from("users").select("role").eq("user_id", auth.userId).maybeSingle();
	if (role.error) {
		return {
			ok: false,
			status: 503,
			code: "preview_testing_unavailable",
			message: "Unable to verify internal model permissions.",
		};
	}
	if (String(role.data?.role ?? "").toLowerCase() !== "admin") {
		// The internal token skips credit, spend-limit and rate-limit checks, so within the submitting
		// provider workspace only its owners and admins may test, not every member.
		const [link, membership, workspace] = await Promise.all([
			client
				.from("provider_account_links")
				.select("provider_slug")
				.eq("provider_slug", target.providerSlug)
				.eq("workspace_id", auth.workspaceId)
				.in("status", ["pending", "active"])
				.maybeSingle(),
			client
				.from("workspace_members")
				.select("role")
				.eq("workspace_id", auth.workspaceId)
				.eq("user_id", auth.userId)
				.maybeSingle(),
			client
				.from("workspaces")
				.select("owner_user_id")
				.eq("id", auth.workspaceId)
				.maybeSingle(),
		]);
		if (link.error || membership.error || workspace.error) {
			return {
				ok: false,
				status: 503,
				code: "preview_testing_unavailable",
				message: "Unable to verify internal model permissions.",
			};
		}
		const isWorkspaceAdmin =
			String(workspace.data?.owner_user_id ?? "") === auth.userId ||
			["owner", "admin"].includes(String(membership.data?.role ?? "").toLowerCase());
		if (!link.data || !isWorkspaceAdmin) {
			return {
				ok: false,
				status: 403,
				code: "preview_model_forbidden",
				message: "Only owners and admins of the submitting provider workspace, or a Phaseo administrator, can test this model.",
			};
		}
	}
	if (await previewTestingReadiness(client, matchingPreview) !== "ready") {
		return {
			ok: false,
			status: 409,
			code: "preview_route_not_ready",
			message: "This unreleased model is visible for review, but its provider endpoint, credentials, adapter, or internal route is not ready for testing.",
		};
	}
	return { ok: true, preview: true };
}

export function sanitizeAppHeaders(input: unknown): Record<string, string> {
	if (!input || typeof input !== "object" || Array.isArray(input)) return {};
	return Object.fromEntries(Object.entries(input).flatMap(([rawKey, rawValue]) => {
		const key = rawKey.trim().toLowerCase();
		return ALLOWED_APP_HEADERS.has(key) && typeof rawValue === "string" ? [[key, rawValue]] : [];
	}));
}

export async function proxyGateway(request: Request, env: Env, waitUntil: (promise: Promise<unknown>) => void, args: { path: string; method?: "GET" | "POST"; requestBody?: Record<string, unknown>; appHeaders?: unknown; debug?: boolean; stream?: boolean; baseUrl?: string }): Promise<Response> {
	const auth = await resolveGatewayKeys(request, env, waitUntil, { connections: chatRequestUsesConnections(args.requestBody) });
	if (!("apiKey" in auth)) return jsonError(auth.status, auth.code, auth.message);
	const baseUrl = resolveGatewayBaseUrlForEnvironment({ configuredBaseUrl: env.AI_STATS_GATEWAY_URL ?? env.PHASEO_GATEWAY_URL, stagingBaseUrl: env.STAGING_GATEWAY_BASE_URL, requestedBaseUrl: args.baseUrl, environment: env.ENV });
	if (!baseUrl) return jsonError(500, "gateway_not_configured", "Missing AI_STATS_GATEWAY_URL for chat gateway proxy.");
	const previewAccess = await hasPreviewInferenceAccess(args.requestBody, auth, env);
	if (previewAccess.ok === false) return jsonError(previewAccess.status, previewAccess.code, previewAccess.message);
	const previewHeaders = previewAccess.preview
		? { "x-phaseo-internal-token": String(env.GATEWAY_INTERNAL_TEST_TOKEN), "x-phaseo-testing-mode": "true" }
		: {};
	const requestBody = previewAccess.preview ? previewRequestBody(args.requestBody) : args.requestBody;
	const parent = traceContext(request.headers.get("traceparent"));
	const traceHeaders = parent ? { traceparent: `00-${parent.traceId}-${parent.parentSpanId}-${parent.traceFlags.toString(16).padStart(2, "0")}` } : {};
	const debug = args.debug && !previewAccess.preview;
	try {
		const upstream = await fetch(`${baseUrl}${args.path}`, {
			method: args.method ?? "POST",
			headers: { ...(args.method === "GET" ? {} : { "Content-Type": "application/json" }), ...CANONICAL_CHAT_APP_HEADERS, ...sanitizeAppHeaders(args.appHeaders), ...previewHeaders, ...traceHeaders, Authorization: `Bearer ${auth.apiKey}`, ...(debug ? { "x-gateway-debug": "true" } : {}), ...(args.stream ? { Accept: "text/event-stream" } : {}) },
			...(args.method === "GET" ? {} : { body: JSON.stringify(requestBody ?? {}) }),
		});
		return privateResponse(upstream);
	} catch {
		return jsonError(502, "gateway_unreachable", "The gateway is temporarily unavailable. Please try again.");
	}
}
