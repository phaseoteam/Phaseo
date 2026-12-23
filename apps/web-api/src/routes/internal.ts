import { Hono } from "hono";
import type { Env } from "@/env";
import { PRIVATE_NO_STORE_HEADERS } from "@/http/cache";
import { readLimitedText } from "@/http/readLimitedText";
import { requireUser } from "@/auth/requireUser";
import { getDataClient } from "@/data/supabase";
import { validateCompatibility, type CompatibilityTarget } from "@/compatibility/validators";
import { internalGatewayBenchmarkRouter } from "@/routes/internal-gateway-benchmark";
import { providerCatalogWebhookRouter } from "@/routes/provider-catalog-webhook";
import { internalProviderCatalogReviewRouter } from "@/routes/internal-provider-catalog-review";
import { internalRealtimeBillingRouter } from "@/routes/internal-realtime-billing";
import { internalKeyIncidentsRouter } from "@/routes/internal-key-incidents";
import { internalWorkspaceRestrictionsRouter } from "@/routes/internal-workspace-restrictions";
import { internalSlackAgentRouter } from "@/routes/internal-slack-agent";
import {
	LEGACY_ALLOWED_CACHE_TAGS,
	isCacheScopeId,
	listCacheScopes,
	resolveCacheScope,
} from "@/cache/scopes";

const ALLOWED_TAGS = LEGACY_ALLOWED_CACHE_TAGS;

type RevalidateRequest = {
	tags?: unknown;
};

type WorkersCacheContext = {
	purge(options: { tags: string[] }): Promise<{
		success: boolean;
		errors?: unknown;
	}>;
};

async function getAdminUser(request: Request, env: Env) {
	const user = await requireUser(request, env);
	if (!user) return null;
	const role = await getDataClient(env)
		.from("users")
		.select("role")
		.eq("user_id", user.id)
		.maybeSingle();
	if (role.error || String(role.data?.role ?? "").toLowerCase() !== "admin") return null;
	return user;
}

function isCrossSiteBrowserRequest(request: Request) {
	return request.headers.get("sec-fetch-site")?.toLowerCase() === "cross-site";
}

export const internalRouter = new Hono<{ Bindings: Env }>();

internalRouter.route("/", providerCatalogWebhookRouter);
internalRouter.route("/", internalProviderCatalogReviewRouter);
internalRouter.route("/", internalGatewayBenchmarkRouter);
internalRouter.route("/", internalRealtimeBillingRouter);
internalRouter.route("/", internalKeyIncidentsRouter);
internalRouter.route("/", internalWorkspaceRestrictionsRouter);
internalRouter.route("/", internalSlackAgentRouter);

// Use the operator-configured gateway only. No catalogue, credentials, routing
// preferences, user headers or redirects may choose a simulation destination.
internalRouter.on("POST", ["/fake-provider/chat/completions", "/fake-provider/simulate"], async (c) => {
	const request = c.req.raw;
	const admin = isCrossSiteBrowserRequest(request) ? null : await getAdminUser(request, c.env);
	if (!admin) {
		return c.json({ error: "forbidden" }, 403, PRIVATE_NO_STORE_HEADERS);
	}
	const origin = c.env.GATEWAY_API_ORIGIN?.trim();
	const token = c.env.GATEWAY_INTERNAL_TEST_TOKEN?.trim();
	if (!origin || !token || token.length < 32) return c.json({ error: "simulation_unavailable" }, 503, PRIVATE_NO_STORE_HEADERS);
	const body = await readLimitedText(request, 32768).catch(() => null);
	if (body == null) return c.json({ error: "payload_too_large" }, 413, PRIVATE_NO_STORE_HEADERS);
	try {
		const path = c.req.path.endsWith("/simulate") ? "/simulate" : "/chat/completions";
		const upstream = await fetch(new URL("/internal/fake-provider" + path, origin), {
			method: "POST",
			redirect: "manual",
			headers: { "Content-Type": "application/json", Authorization: "Bearer " + token, "x-simulator-user": admin.id },
			body,
			signal: request.signal,
		});
		if (upstream.status >= 300 && upstream.status < 400) {
			return c.json({ error: "simulation_unavailable" }, 502, PRIVATE_NO_STORE_HEADERS);
		}
		const headers = new Headers(PRIVATE_NO_STORE_HEADERS);
		for (const name of ["content-type", "retry-after", "x-sample-bytes"]) {
			const value = upstream.headers.get(name);
			if (value) headers.set(name, value);
		}
		return new Response(upstream.body, { status: upstream.status, headers });
	} catch {
		return c.json({ error: "simulation_unavailable" }, 502, PRIVATE_NO_STORE_HEADERS);
	}
});

internalRouter.get("/cache", async (c) => {
	if (isCrossSiteBrowserRequest(c.req.raw)) {
		return c.json({ error: "cross_site_request_blocked" }, 403, PRIVATE_NO_STORE_HEADERS);
	}
	const user = await getAdminUser(c.req.raw, c.env);
	if (!user) return c.json({ error: "unauthorized" }, 401, PRIVATE_NO_STORE_HEADERS);

	const db = getDataClient(c.env);
	const eventsResult = await db
		.from("web_cache_purge_events")
		.select("id,scope,target_id,tags,actor_user_id,purge_succeeded,purge_error,created_at")
		.order("created_at", { ascending: false })
		.limit(25);
	if (eventsResult.error) {
		console.error("cache_control_state_failed", {
			eventsError: eventsResult.error,
		});
		return c.json({ error: "cache_control_state_unavailable" }, 503, PRIVATE_NO_STORE_HEADERS);
	}

	return c.json({
		scopes: listCacheScopes().map((scope) => ({
			...scope,
			tagCount: new Set(scope.tags).size,
		})),
		events: eventsResult.data ?? [],
	}, 200, PRIVATE_NO_STORE_HEADERS);
});

internalRouter.post("/cache/purge", async (c) => {
	if (isCrossSiteBrowserRequest(c.req.raw)) {
		return c.json({ error: "cross_site_request_blocked" }, 403, PRIVATE_NO_STORE_HEADERS);
	}
	const user = await getAdminUser(c.req.raw, c.env);
	if (!user) return c.json({ error: "unauthorized" }, 401, PRIVATE_NO_STORE_HEADERS);
	const body = await c.req.json<{
		scope?: unknown;
		targetId?: unknown;
	}>().catch(() => ({})) as {
		scope?: unknown;
		targetId?: unknown;
	};
	const scope = String(body.scope ?? "");
	if (!isCacheScopeId(scope)) {
		return c.json({ error: "invalid_cache_scope" }, 400, PRIVATE_NO_STORE_HEADERS);
	}

	let resolved: ReturnType<typeof resolveCacheScope>;
	try {
		resolved = resolveCacheScope(
			scope,
			typeof body.targetId === "string" ? body.targetId : null,
		);
	} catch (error) {
		return c.json({
			error: "invalid_cache_target",
			details: error instanceof Error ? error.message : String(error),
		}, 400, PRIVATE_NO_STORE_HEADERS);
	}

	const workersCache = (c.executionCtx as ExecutionContext & {
		cache?: WorkersCacheContext;
	}).cache;
	if (!workersCache) {
		return c.json({ error: "workers_cache_unavailable" }, 503, PRIVATE_NO_STORE_HEADERS);
	}

	const db = getDataClient(c.env);
	let purgeResult: Awaited<ReturnType<WorkersCacheContext["purge"]>>;
	try {
		purgeResult = await workersCache.purge({ tags: resolved.tags });
	} catch (error) {
		purgeResult = { success: false, errors: error instanceof Error ? error.message : String(error) };
	}

	const auditError = purgeResult.success ? null : JSON.parse(JSON.stringify(purgeResult.errors ?? "unknown"));
	const auditResult = await db.from("web_cache_purge_events").insert({
		scope,
		target_id: resolved.targetId,
		tags: resolved.tags,
		actor_user_id: user.id,
		purge_succeeded: purgeResult.success,
		purge_error: auditError,
	});
	if (auditResult.error) console.error("cache_purge_audit_failed", auditResult.error);

	if (!purgeResult.success) {
		return c.json({ error: "cache_purge_failed", details: purgeResult.errors }, 502, PRIVATE_NO_STORE_HEADERS);
	}

	return c.json({
		success: true,
		scope,
		targetId: resolved.targetId,
		tags: resolved.tags,
		purgedAt: new Date().toISOString(),
	}, 200, PRIVATE_NO_STORE_HEADERS);
});

internalRouter.post("/compatibility/validate", async (c) => {
	const user = await requireUser(c.req.raw, c.env);
	if (!user) return c.json({ error: "Unauthorized" }, 401, PRIVATE_NO_STORE_HEADERS);
	const role = await getDataClient(c.env).from("users").select("role").eq("user_id", user.id).maybeSingle();
	if (role.error || String(role.data?.role ?? "").toLowerCase() !== "admin") return c.json({ error: "Unauthorized" }, 403, PRIVATE_NO_STORE_HEADERS);
	const body: { target?: unknown; payload?: unknown } = await c.req.json().catch(() => ({}));
	const target = body.target as CompatibilityTarget;
	if (!["openai.responses", "openai.chat.completions", "anthropic.messages"].includes(String(target))) return c.json({ error: "Invalid target" }, 400, PRIVATE_NO_STORE_HEADERS);
	try { return c.json(await validateCompatibility(target, body.payload, { openai: c.env.COMPATIBILITY_OPENAI_SPEC_URL, anthropic: c.env.COMPATIBILITY_ANTHROPIC_SPEC_URL }), 200, PRIVATE_NO_STORE_HEADERS); }
	catch (error) { return c.json({ error: "Failed to validate payload", details: error instanceof Error ? error.message : String(error) }, 500, PRIVATE_NO_STORE_HEADERS); }
});

// Compares SHA-256 digests byte by byte without an early exit, so the time
// taken does not reveal how much of the secret a caller guessed.
async function bearerMatchesSecret(authorization: string, secret: string): Promise<boolean> {
	const encoder = new TextEncoder();
	const [actual, expected] = await Promise.all([
		crypto.subtle.digest("SHA-256", encoder.encode(authorization)),
		crypto.subtle.digest("SHA-256", encoder.encode(`Bearer ${secret}`)),
	]);
	const left = new Uint8Array(actual);
	const right = new Uint8Array(expected);
	let difference = 0;
	for (let index = 0; index < left.length; index += 1) difference |= left[index] ^ right[index];
	return difference === 0;
}

/**
 * Operational-only cache invalidation. Call this after a model catalogue write
 * or import completes; public callers cannot choose arbitrary cache tags.
 */
internalRouter.post("/revalidate", async (c) => {
	const secret = c.env.REVALIDATION_SECRET;
	const authorization = c.req.header("authorization");
	let authorized = Boolean(secret && authorization && await bearerMatchesSecret(authorization, secret));
	if (!authorized) {
		const user = await requireUser(c.req.raw, c.env);
		if (user) {
			const role = await getDataClient(c.env).from("users").select("role").eq("user_id", user.id).maybeSingle();
			authorized = !role.error && String(role.data?.role ?? "").toLowerCase() === "admin";
		}
	}
	if (!authorized) {
		return c.json({ error: "unauthorized" }, 401, {
			"Cache-Control": "private, no-store",
		});
	}

	const body = (await c.req.json().catch(() => ({}))) as RevalidateRequest;
	const tags = Array.from(
		new Set(
			(Array.isArray(body.tags) ? body.tags : [])
				.map((tag) => String(tag).trim())
				.filter((tag) => ALLOWED_TAGS.has(tag)),
		),
	);
	if (tags.length === 0) {
		return c.json({ error: "invalid_tags", allowedTags: [...ALLOWED_TAGS] }, 400, {
			"Cache-Control": "private, no-store",
		});
	}

	// The installed Worker type package predates this recently added context API.
	const workersCache = (c.executionCtx as ExecutionContext & {
		cache?: WorkersCacheContext;
	}).cache;
	if (!workersCache) {
		return c.json({ error: "workers_cache_unavailable" }, 503, {
			"Cache-Control": "private, no-store",
		});
	}

	const result = await workersCache.purge({ tags });
	if (!result.success) {
		return c.json({ error: "cache_purge_failed", details: result.errors }, 502, {
			"Cache-Control": "private, no-store",
		});
	}

	return c.json({ revalidated: tags }, 200, {
		"Cache-Control": "private, no-store",
	});
});
