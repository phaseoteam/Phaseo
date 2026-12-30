import { countCacheEvent } from "./metrics";
import { sharedPayload } from "@/cache/sharedPayload";
import { getDataClient } from "@/data/supabase";
import type { Env } from "@/env";

/** Use separate keys for each shape, even when the invalidation inputs overlap. */
export type PayloadDigestKind =
	| "monitor_compact"
	| "model_pricing"
	| "subscription_catalogue"
	| "model_benchmarks"
	| "model_benchmark_profile"
	| "model_pricing_sources"
	| "compare_benchmarks";

/**
 * Recheck revisions once a minute per location. Public response caches have separate TTLs.
 */
const DIGEST_TTL_SECONDS = 60;

/**
 * Bound retention for superseded copies. Each entry carries the revision it was built against.
 */
const DIGEST_PAYLOAD_TTL_SECONDS = 24 * 60 * 60;

function domain(kind: PayloadDigestKind) {
	if (kind === "monitor_compact") return "monitor";
	if (kind === "subscription_catalogue") return "subscriptions";
	return kind.includes("benchmark") ? "benchmarks" : "pricing";
}

async function readDigest(env: Env, kind: PayloadDigestKind, model?: string): Promise<string> {
	const request = getDataClient(env).rpc("get_public_read_revision", { p_kind: domain(kind), ...(model ? { p_model_slug: model } : {}) });
	const { data, error } = await (kind === "monitor_compact" ? request.abortSignal(AbortSignal.timeout(3_000)) : request);
	if (error) throw error;
	const value = String(data ?? "").trim();
	if (!/^[0-9a-f]{32}$/.test(value)) throw new Error("Invalid payload digest");
	return value;
}

/** A payload that may not match its digest key: returned to the caller, never stored. */
class UnconfirmedPayload<T> extends Error {
	constructor(readonly payload: T) {
		super("payload_digest_moved");
	}
}

function argsKey(args: Record<string, unknown>): string {
	return Object.keys(args).sort()
		.map((key) => `${encodeURIComponent(key)}=${encodeURIComponent(JSON.stringify(args[key] ?? null))}`)
		.join("&");
}

/** Share revisions across shapes with identical dependencies. Recheck before publishing a cache miss. */
export async function digestValidatedPayload<T>(
	env: Env,
	kind: PayloadDigestKind,
	args: Record<string, unknown>,
	load: () => Promise<T>,
): Promise<T> {
	const key = argsKey(args);
	const retention = kind === "monitor_compact" ? 15 * 60 : DIGEST_PAYLOAD_TTL_SECONDS;
	const model = kind === "model_pricing" ? String(args.model_slug).trim().toLowerCase() : undefined;
	const scope = model ? `/${encodeURIComponent(model)}` : "";
	let digest: string;
	try {
		digest = await sharedPayload(`payload-digest/v3/${domain(kind)}${scope}`, DIGEST_TTL_SECONDS, () => readDigest(env, kind, model));
	} catch (error) {
		countCacheEvent("fallback");
		console.warn("[web-api/digest] digest unavailable, sharing for a minute", { kind, error: error instanceof Error ? error.message : String(error) });
		return sharedPayload(`digest-fallback/v1/${kind}/${key}`, DIGEST_TTL_SECONDS, load);
	}
	try {
		return await sharedPayload(`digest-payload/v3/${kind}/${key}`, retention, async () => {
			const payload = await load();
			// The digest may be up to a minute old. Store the payload under it only if the database
			// still reports that digest after the download; otherwise serve it without storing.
			const current = await readDigest(env, kind, model).catch(() => null);
			if (current !== digest) {
				countCacheEvent("unconfirmed");
				throw new UnconfirmedPayload(payload);
			}
			return payload;
		}, digest);
	} catch (error) {
		if (error instanceof UnconfirmedPayload) return error.payload as T;
		throw error;
	}
}
