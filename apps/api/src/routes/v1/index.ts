// src/routes/v1/index.ts
// Purpose: Aggregate v1 route groups (inference + platform).
// Why: Centralizes API version routing.
// How: Wires HTTP routes to pipeline entrypoints and response helpers.

import { Hono } from "hono";
import type { Env } from "@/runtime/types";

import { lazyRouter } from "@/routes/lazy";
import { EXPOSED_UPSTREAM_RATE_LIMIT_HEADERS } from "@/pipeline/upstream-rate-limit-headers";
import { RATE_LIMIT_POLICY_HEADERS } from "@core/rate-limit-policies";
import { DROPPED_PARAMS_HEADER } from "@/pipeline/execute/unsupportedParams";
import { SPEND_WARNING_HEADER } from "@core/spend-blocks";

export const v1Router = new Hono<Env>();

// CORS for everything under /v1
const CORS_HEADERS: Record<string, string> = {
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Methods": "GET, POST, PUT, PATCH, DELETE, OPTIONS",
    "Access-Control-Allow-Headers":
        "Authorization, Content-Type, traceparent, tracestate, x-title, http-referer, x-app-id, x-app-name, x-app-categories, x-phaseo-client, x-phaseo-client-version, x-phaseo-metadata, x-gateway-debug, x-phaseo-debug, X-Phaseo-Strictness, x-phaseo-cache-revalidate, X-Msh-Request-Nonce",
	"Access-Control-Expose-Headers": [
		...EXPOSED_UPSTREAM_RATE_LIMIT_HEADERS,
		"Msh-Request-Signature", "Msh-Request-Timestamp",
		...RATE_LIMIT_POLICY_HEADERS,
		DROPPED_PARAMS_HEADER,
		SPEND_WARNING_HEADER,
		"X-Request-Id",
	].join(", "),
    "Access-Control-Max-Age": "86400",
};

v1Router.use(
    "*",
    async (c, next) => {
        if (c.req.method === "OPTIONS") {
            return new Response(null, {
                status: 204,
                headers: CORS_HEADERS,
            });
        }
        await next();
        if (c.res.status === 101) return;
        // Some upstream/proxied responses expose immutable headers.
        // Rebuild the response with a mutable Headers object before applying CORS.
        const headers = new Headers(c.res.headers);
        for (const [key, value] of Object.entries(CORS_HEADERS)) {
            headers.set(key, value);
        }
        c.res = new Response(c.res.body, {
            status: c.res.status,
            statusText: c.res.statusText,
            headers,
        });
    },
);

// Keep liveness checks independent of inference and platform initialization.
v1Router.get("/health", c => c.json({ status: "ok" }));
v1Router.all("*", lazyRouter(null, async () => (await import("./data")).inferenceRouter));
v1Router.all("*", lazyRouter(null, async () => {
    const [{ platformRouter }, { experimentsRoutes }] = await Promise.all([
        import("./control"), import("./experiments"),
    ]);
    return new Hono<Env>().route("/", platformRouter).route("/", experimentsRoutes);
}));



