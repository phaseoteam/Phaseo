import type { Context } from "hono";
import { describe, expect, it, vi } from "vitest";
import { getSupabaseAdmin } from "@/runtime/env";
import { createClient } from "@/runtime/supabase-client";
import { organisationsRoutes } from "./organisations";
import { providersRoutes } from "./providers";

vi.mock("@/runtime/env", () => ({ getSupabaseAdmin: vi.fn() }));
vi.mock("@pipeline/before/guards", () => ({
    guardAuth: async () => ({ ok: true, value: { workspaceId: "workspace" } }),
}));
vi.mock("./route-helpers", () => ({ requireCapability: () => null }));
vi.mock("@/routes/utils", () => ({
    withRuntime: (handler: (request: Request) => Promise<Response>) => (c: Context) => handler(c.req.raw),
    json: (data: unknown, status: number) => Response.json(data, { status }),
    cacheHeaders: () => ({}),
    cacheResponse: (_request: Request, response: Response) => response,
}));

describe.each([
    { key: "providers", route: providersRoutes, row: { api_provider_id: "example" } },
    { key: "organisations", route: organisationsRoutes, row: { organisation_id: "example" } },
])("$key pagination", ({ key, route, row }) => {
    it("returns the first page and exact total with one PostgREST request", async () => {
        const methods: string[] = [];
        const transport: typeof fetch = async (_input, init) => {
            methods.push(init?.method ?? "GET");
            const counted = new Headers(init?.headers).get("prefer") === "count=exact";
            return new Response(init?.method === "HEAD" ? null : JSON.stringify([row]), {
                status: 206,
                headers: { "Content-Range": counted ? "0-0/7" : "0-0/*" },
            });
        };
        vi.mocked(getSupabaseAdmin).mockReturnValue(createClient("https://example.test", "test", { global: { fetch: transport } }));
        const response = await route.request("/?limit=1");
        expect(response.status).toBe(200);
        expect(await response.json()).toMatchObject({ offset: 0, limit: 1, total: 7, [key]: [row] });
        expect(methods).toEqual(["GET"]);
    });

    it("returns an empty page and total when the offset exceeds the count", async () => {
        const transport: typeof fetch = async (_input, init) => {
            if (init?.method === "HEAD") return new Response(null, { headers: { "Content-Range": "0-6/7" } });
            if (new Headers(init?.headers).get("prefer") === "count=exact") {
                return Response.json({ code: "PGRST103", message: "Invalid range" }, { status: 416 });
            }
            return Response.json([]);
        };
        vi.mocked(getSupabaseAdmin).mockReturnValue(createClient("https://example.test", "test", { global: { fetch: transport } }));
        const response = await route.request("/?offset=8");
        expect(response.status).toBe(200);
        expect(await response.json()).toMatchObject({ offset: 8, total: 7, [key]: [] });
    });
});
