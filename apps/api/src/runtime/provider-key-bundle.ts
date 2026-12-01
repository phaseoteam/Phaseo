// Purpose: Provider API keys bundled into one Worker secret.
// Why: Cloudflare caps a Worker at 200 text bindings (vars + secrets) and phaseo-gateway is at that
// limit, so new providers cannot each add an <X>_API_KEY secret.
// How: GATEWAY_PROVIDER_KEYS holds a JSON object of key name -> value. It is parsed once per isolate
// (re-parsed only if the secret's value changes). The runtime snapshot (env.ts) fills every unset
// key-like binding from it, so every provider's existing key lookup reads it; a real binding wins.
// PROVIDER_KEY_NAMES (provider-key-names.json) is the list the deploy job loads from the secret store.

import PROVIDER_KEY_NAME_LIST from "./provider-key-names.json";

export const GATEWAY_PROVIDER_KEYS_BINDING = "GATEWAY_PROVIDER_KEYS";

/** Key names the deploy job collects into GATEWAY_PROVIDER_KEYS. Add a provider's key name here. */
export const PROVIDER_KEY_NAMES: readonly string[] = PROVIDER_KEY_NAME_LIST;

/** Only credential-shaped names are filled from the bundle; flags and config never are. */
const BUNDLE_FILLABLE_NAME = /^[A-Z][A-Z0-9_]*_(?:API_KEY|ACCESS_TOKEN|TOKEN|KEY)$/;

export function isBundleFillableName(name: string): boolean {
	return BUNDLE_FILLABLE_NAME.test(name) && name !== GATEWAY_PROVIDER_KEYS_BINDING;
}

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
export function readBundledProviderKey(name: string, bindings: Record<string, unknown> | null | undefined): string | undefined {
	return bundleFrom(bindings).get(name);
}

/**
 * A provider secret by name: the binding of that name wins when it is set, otherwise the entry of
 * the same name in GATEWAY_PROVIDER_KEYS.
 */
export function readProviderSecret(name: string, bindings: Record<string, unknown> | null | undefined): string | undefined {
	const direct = bindings?.[name];
	if (typeof direct === "string" && direct.trim().length > 0) return direct;
	return readBundledProviderKey(name, bindings);
}

/**
 * Bundle entries to add to a bindings snapshot: credential-shaped names whose binding is unset or blank.
 * A binding that is set always wins.
 */
export function bundledBindingsToFill(bindings: Record<string, unknown>): Array<[string, string]> {
	const fill: Array<[string, string]> = [];
	for (const [name, value] of bundleFrom(bindings)) {
		if (!isBundleFillableName(name)) continue;
		const current = bindings[name];
		if (typeof current === "string" && current.trim()) continue;
		if (current !== undefined && typeof current !== "string") continue;
		fill.push([name, value]);
	}
	return fill;
}
