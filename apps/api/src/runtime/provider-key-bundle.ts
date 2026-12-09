// Purpose: Provider API keys bundled into a few Worker secrets.
// Why: Cloudflare caps a Worker at 200 text bindings (vars + secrets) and phaseo-gateway is at that
// limit, so new providers cannot each add an <X>_API_KEY secret.
// How: GATEWAY_PROVIDER_KEYS (and, when one secret's 5 KB limit is not enough, GATEWAY_PROVIDER_KEYS_2
// and _3) each hold a JSON object of key name -> value. They are parsed once per isolate (re-parsed
// only if a value changes). The runtime snapshot (env.ts) fills every unset key-like binding from
// them, so every provider's existing key lookup reads them; a real binding wins.
// The deploy job loads PROVIDER_KEY_NAMES (provider-key-names.json) for every gateway Worker, and
// GLOBAL_PROVIDER_KEY_NAMES (provider-key-names.global.json) for the global Worker only.

import PROVIDER_KEY_NAME_LIST from "./provider-key-names.json";
import GLOBAL_PROVIDER_KEY_NAME_LIST from "./provider-key-names.global.json";

export const GATEWAY_PROVIDER_KEYS_BINDING = "GATEWAY_PROVIDER_KEYS";

/** Every binding a bundle part can arrive in, in order. A name in an earlier part wins. */
export const GATEWAY_PROVIDER_KEYS_PART_BINDINGS = [
	GATEWAY_PROVIDER_KEYS_BINDING,
	"GATEWAY_PROVIDER_KEYS_2",
	"GATEWAY_PROVIDER_KEYS_3",
] as const;

/** Key names the deploy job bundles for every gateway Worker (global, EU, US). Add a new provider's key name here. */
export const PROVIDER_KEY_NAMES: readonly string[] = PROVIDER_KEY_NAME_LIST;

/**
 * Key names bundled for the global Worker only. These providers used to have a secret of their own
 * on phaseo-gateway; the regional Workers never had them, so they stay out of the regional bundle.
 */
export const GLOBAL_PROVIDER_KEY_NAMES: readonly string[] = GLOBAL_PROVIDER_KEY_NAME_LIST;

/** Only credential-shaped names are filled from the bundle; flags and config never are. */
const BUNDLE_FILLABLE_NAME = /^[A-Z][A-Z0-9_]*_(?:API_KEY|ACCESS_TOKEN|TOKEN|KEY)$/;

const PART_BINDING_NAMES: ReadonlySet<string> = new Set(GATEWAY_PROVIDER_KEYS_PART_BINDINGS);

export function isBundleFillableName(name: string): boolean {
	return BUNDLE_FILLABLE_NAME.test(name) && !PART_BINDING_NAMES.has(name);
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
	const parts = GATEWAY_PROVIDER_KEYS_PART_BINDINGS.map((name) => {
		const value = bindings?.[name];
		return typeof value === "string" ? value : "";
	});
	if (parts.every((part) => !part)) return EMPTY;
	// NUL never appears in a JSON secret, so joining on it can't make two different sets of parts look alike.
	const raw = parts.join("\u0000");
	if (cached?.raw !== raw) {
		const keys = new Map<string, string>();
		// Each part is parsed on its own, so a malformed part drops only its own keys.
		for (const part of parts) {
			for (const [name, value] of parseProviderKeyBundle(part)) {
				if (!keys.has(name)) keys.set(name, value);
			}
		}
		cached = { raw, keys: keys.size ? keys : EMPTY };
	}
	return cached.keys;
}

/** A key from the GATEWAY_PROVIDER_KEYS bundle (any part) only. */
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
