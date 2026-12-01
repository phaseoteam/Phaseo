// Purpose: Provider API keys bundled into one Worker secret.
// Why: Cloudflare caps a Worker at 200 text bindings (vars + secrets) and phaseo-gateway is at that
// limit, so new providers cannot each add an <X>_API_KEY secret.
// How: GATEWAY_PROVIDER_KEYS holds a JSON object of key name -> value. It is parsed once per isolate
// (re-parsed only if the secret's value changes) and read as a fallback after the named binding.

import { getBindingsIfConfigured } from "./env";

export const GATEWAY_PROVIDER_KEYS_BINDING = "GATEWAY_PROVIDER_KEYS";

const EMPTY: ReadonlyMap<string, string> = new Map();

let cached: { raw: string; keys: ReadonlyMap<string, string> } | null = null;

/**
 * Parses the bundle. Anything other than a JSON object of non-empty strings is ignored: a malformed
 * secret yields no keys (so providers report their usual `<provider>_key_missing`), and a bad entry
 * is skipped without affecting the others. Values are never logged.
 */
export function parseProviderKeyBundle(raw: unknown): ReadonlyMap<string, string> {
	if (typeof raw !== "string" || !raw.trim()) return EMPTY;
	let parsed: unknown;
	try {
		parsed = JSON.parse(raw);
	} catch {
		return EMPTY;
	}
	if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return EMPTY;
	const keys = new Map<string, string>();
	for (const [name, value] of Object.entries(parsed as Record<string, unknown>)) {
		if (typeof value !== "string") continue;
		const trimmed = value.trim();
		if (trimmed) keys.set(name.trim(), trimmed);
	}
	return keys;
}

function bundleFrom(bindings: Record<string, unknown> | null | undefined): ReadonlyMap<string, string> {
	const raw = bindings?.[GATEWAY_PROVIDER_KEYS_BINDING];
	if (typeof raw !== "string" || !raw) return EMPTY;
	if (cached?.raw !== raw) {
		cached = { raw, keys: parseProviderKeyBundle(raw) };
	}
	return cached.keys;
}

/** A key from the GATEWAY_PROVIDER_KEYS bundle only. */
export function readBundledProviderKey(
	name: string,
	bindings: Record<string, unknown> | null | undefined = getBindingsIfConfigured() as Record<string, unknown> | null,
): string | undefined {
	return bundleFrom(bindings).get(name);
}

/**
 * A provider secret by name: the binding of that name wins when it is set, otherwise the entry of
 * the same name in GATEWAY_PROVIDER_KEYS.
 */
export function readProviderSecret(
	name: string,
	bindings: Record<string, unknown> | null | undefined = getBindingsIfConfigured() as Record<string, unknown> | null,
): string | undefined {
	const direct = bindings?.[name];
	if (typeof direct === "string" && direct.trim().length > 0) return direct;
	return readBundledProviderKey(name, bindings);
}
