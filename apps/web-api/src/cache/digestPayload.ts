import { sharedPayload } from "@/cache/sharedPayload";
import { getDataClient } from "@/data/supabase";
import type { Env } from "@/env";

/** Use separate keys for each shape, even when the invalidation inputs overlap. */
export type PayloadDigestKind =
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
 * Bound retention for superseded copies. Changes rotate the revision key.
 */
const DIGEST_PAYLOAD_TTL_SECONDS = 24 * 60 * 60;

function domain(kind: PayloadDigestKind) {
	if (kind === "subscription_catalogue") return "subscriptions";
	return kind.includes("benchmark") ? "benchmarks" : "pricing";
}

async function readDigest(env: Env, kind: PayloadDigestKind): Promise<string> {
	const { data, error } = await getDataClient(env).rpc("get_public_read_revision", { p_kind: domain(kind) });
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

/** Share the cheap source revision across models. Recheck before publishing a cache miss. */
export async function digestValidatedPayload<T>(
	env: Env,
	kind: PayloadDigestKind,
	args: Record<string, unknown>,
	load: () => Promise<T>,
): Promise<T> {
	const key = argsKey(args);
	let digest: string;
	try {
		digest = await sharedPayload(`payload-digest/v2/${domain(kind)}`, DIGEST_TTL_SECONDS, () => readDigest(env, kind));
	} catch (error) {
		console.warn("[web-api/digest] digest unavailable, sharing for a minute", { kind, error: error instanceof Error ? error.message : String(error) });
		return sharedPayload(`digest-fallback/v1/${kind}/${key}`, DIGEST_TTL_SECONDS, load);
	}
	try {
		return await sharedPayload(`digest-payload/v2/${kind}/${key}/${digest}`, DIGEST_PAYLOAD_TTL_SECONDS, async () => {
			const payload = await load();
			// The digest may be up to a minute old. Store the payload under it only if the database
			// still reports that digest after the download; otherwise serve it without storing.
			const current = await readDigest(env, kind).catch(() => null);
			if (current !== digest) throw new UnconfirmedPayload(payload);
			return payload;
		});
	} catch (error) {
		if (error instanceof UnconfirmedPayload) return error.payload as T;
		throw error;
	}
}
