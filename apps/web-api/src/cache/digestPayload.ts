import { sharedPayload } from "@/cache/sharedPayload";
import { getDataClient } from "@/data/supabase";
import type { Env } from "@/env";

/** Payloads public.get_public_payload_digest can fingerprint. */
export type PayloadDigestKind =
	| "model_pricing"
	| "subscription_catalogue"
	| "model_benchmarks"
	| "model_benchmark_profile"
	| "model_pricing_sources";

/**
 * How long a digest is reused before the database is asked again. A change shows up on the
 * site within this window.
 */
const DIGEST_TTL_SECONDS = 60;

/**
 * Shared copies are keyed by their content digest, so they never go stale: a change produces a
 * new digest and a new copy. The lifetime only bounds how long an unused copy is kept.
 */
const DIGEST_PAYLOAD_TTL_SECONDS = 24 * 60 * 60;

function argsKey(args: Record<string, unknown>): string {
	return Object.keys(args).sort()
		.map((key) => `${encodeURIComponent(key)}=${encodeURIComponent(JSON.stringify(args[key] ?? null))}`)
		.join("&");
}

/**
 * A heavy public read that is downloaded from Supabase only when its content changed.
 *
 * Supabase bills egress per byte sent to our Workers, and crawlers request each model page
 * many times a day from many colos. A 32-byte digest decides whether the shared copy (Cache
 * API, per colo) still matches the database; only a new digest downloads the payload. If the
 * digest cannot be read, the payload is shared for a minute instead.
 */
export async function digestValidatedPayload<T>(
	env: Env,
	kind: PayloadDigestKind,
	args: Record<string, unknown>,
	load: () => Promise<T>,
): Promise<T> {
	const key = argsKey(args);
	let digest: string;
	try {
		digest = await sharedPayload(`payload-digest/v1/${kind}/${key}`, DIGEST_TTL_SECONDS, async () => {
			const { data, error } = await getDataClient(env).rpc("get_public_payload_digest", { p_kind: kind, p_args: args });
			if (error) throw error;
			const value = String(data ?? "").trim();
			if (!/^[0-9a-f]{32}$/.test(value)) throw new Error("Invalid payload digest");
			return value;
		});
	} catch (error) {
		console.warn("[web-api/digest] digest unavailable, sharing for a minute", { kind, error: error instanceof Error ? error.message : String(error) });
		return sharedPayload(`digest-fallback/v1/${kind}/${key}`, DIGEST_TTL_SECONDS, load);
	}
	return sharedPayload(`digest-payload/v1/${kind}/${key}/${digest}`, DIGEST_PAYLOAD_TTL_SECONDS, load);
}
