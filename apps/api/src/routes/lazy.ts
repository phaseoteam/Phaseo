import { recordAdmission } from "@pipeline/telemetry/request-receipt";
import { Hono, type Context, type Handler } from "hono";
import type { Env } from "@/runtime/types";

/** Defer route/schema initialization until that surface is used. Only the
 * initialized router is retained beyond each request. */
export function lazyRouter(prefix: string | null, load: () => Promise<Hono<Env>>): Handler<Env> {
    let initialized: Promise<Hono<Env>> | undefined;
    const mounts = new Map<string, Hono<Env>>();
    const parents = new WeakMap<Request, { context: Context<Env>; unmatched: boolean }>();
    return async (c, next) => {
        const start = initialized ? null : performance.now();
        initialized ??= load().catch(error => { initialized = undefined; throw error; });
        const router = await initialized;
        if (start !== null) recordAdmission(c.req.raw, "route_init", performance.now() - start);
        const base = prefix ?? (c.req.routePath.replace(/\/?\*$/, "") || "/");
        let mounted = mounts.get(base);
        if (!mounted) {
            mounted = new Hono<Env>();
            mounted.use("*", async (child, next) => {
                const parent = parents.get(child.req.raw)?.context;
                if (parent) {
                    child.set("requestId", parent.get("requestId"));
                    child.set("ctx", parent.get("ctx"));
                }
                await next();
                if (parent) {
                    parent.set("requestId", child.get("requestId"));
                    parent.set("ctx", child.get("ctx"));
                }
            });
            mounted.route(base, router);
            // Hono rewraps HEAD responses. Record fall-through on the request
            // so an explicit 404 from a handler stays terminal.
            mounted.all("*", child => {
                const state = parents.get(child.req.raw);
                if (state) state.unmatched = true;
                return child.notFound();
            });
            mounted.onError(error => { throw error; });
            mounts.set(base, mounted);
        }
        let execution: typeof c.executionCtx | undefined;
        try { execution = c.executionCtx; } catch { /* Unit tests may have no Worker context. */ }
        const state = { context: c, unmatched: false };
        parents.set(c.req.raw, state);
        let response: Response;
        try { response = await mounted.fetch(c.req.raw, c.env, execution); }
        finally { parents.delete(c.req.raw); }
        if (!state.unmatched) return response;
        await next();
        return c.res;
    };
}
