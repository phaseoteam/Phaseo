// Purpose: Route handler module.
// Why: Keeps HTTP wiring separate from pipeline logic.
// How: Maps requests to pipeline entrypoints and responses.

import { Hono } from "hono";
import type { Env } from "@/runtime/types";
import { getSupabaseAdmin } from "@/runtime/env";
import { guardAuth, type GuardErr } from "@pipeline/before/guards";
import { CAPABILITIES } from "@/lib/authz/capabilities";
import { json, withRuntime, cacheHeaders, cacheResponse } from "@/routes/utils";
import { requireCapability } from "./route-helpers";

const DEFAULT_LIMIT = 50;
const MAX_LIMIT = 250;

function parsePaginationParam(raw: string | null, fallback: number, max: number): number {
    if (!raw) return fallback;
    const parsed = Number(raw);
    if (!Number.isFinite(parsed)) return fallback;
    const normalized = Math.floor(parsed);
    if (normalized <= 0) return fallback;
    if (normalized > max) return max;
    return normalized;
}

function parseOffsetParam(raw: string | null): number {
    if (!raw) return 0;
    const parsed = Number(raw);
    if (!Number.isFinite(parsed) || parsed < 0) return 0;
    return Math.floor(parsed);
}

type Provider = {
    api_provider_id: string;
    api_provider_name: string | null;
    description: string | null;
    link: string | null;
    country_code: string | null;
    subdivision_code: string | null;
};

async function handleProviders(req: Request) {
    const auth = await guardAuth(req, { allowOAuthJwt: true });
    if (!auth.ok) {
        return (auth as GuardErr).response;
    }
    const scopeError = requireCapability(auth.value, CAPABILITIES.PROVIDERS_READ);
    if (scopeError) return scopeError;

    const url = new URL(req.url);
    const limit = parsePaginationParam(url.searchParams.get("limit"), DEFAULT_LIMIT, MAX_LIMIT);
    const offset = parseOffsetParam(url.searchParams.get("offset"));

    try {
        const supabase = getSupabaseAdmin();

        // PostgREST can return 416 instead of an empty page when a counted offset exceeds the total.
        const separateCount = offset > 0
            ? await supabase.from("v2_providers").select("*", { count: "exact", head: true })
            : null;
        if (separateCount?.error) {
            throw new Error(separateCount.error.message || "Failed to count providers");
        }

        const { data: providers, count, error: dataError } = await supabase
            .from("v2_providers")
            .select(
                "api_provider_id:provider_slug, api_provider_name:name, metadata, country_code, subdivision_code",
                offset === 0 ? { count: "exact" } : undefined,
            )
            .order("name", { ascending: true })
            .range(offset, offset + limit - 1);

        if (dataError) {
            throw new Error(dataError.message || "Failed to load providers");
        }

        const mapped: Provider[] = (providers ?? []).map((provider) => ({
            api_provider_id: provider.api_provider_id,
            api_provider_name: provider.api_provider_name ?? null,
            description: typeof provider.metadata?.description === "string" ? provider.metadata.description : null,
            link: typeof provider.metadata?.link === "string" ? provider.metadata.link : null,
            country_code: provider.country_code ?? null,
            subdivision_code: provider.subdivision_code ?? null,
        }));

        const cacheOptions = {
            scope: `providers:${auth.value.workspaceId}`,
            ttlSeconds: 300,
            staleSeconds: 600,
        };
        const response = json(
            {
                ok: true,
                limit,
                offset,
                total: separateCount?.count ?? count ?? 0,
                providers: mapped,
            },
            200,
            cacheHeaders(cacheOptions)
        );
        return cacheResponse(req, response, cacheOptions);
    } catch (error: any) {
        return json(
            { ok: false, error: "failed", message: String(error?.message ?? error) },
            500,
            { "Cache-Control": "no-store" }
        );
    }
}

export const providersRoutes = new Hono<Env>();

providersRoutes.get("/", withRuntime(handleProviders));


