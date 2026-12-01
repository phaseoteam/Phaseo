import { afterEach, describe, expect, it } from "vitest";
import { resolveOpenAICompatKey } from "@providers/openai-compatible/config";
import { resolveDiscoveryApiKey } from "@pipeline/model-discovery/helpers";
import { MODEL_DISCOVERY_PROVIDERS } from "@pipeline/model-discovery/providers";
import { BINDING_KEYS } from "./env.binding-keys";
import { getBindings } from "./env";
import { OPENAI_COMPAT_CONFIG } from "@providers/openai-compatible/config";
import { isBundleFillableName, parseProviderKeyBundle, PROVIDER_KEY_NAMES, readBundledProviderKey, readProviderSecret } from "./provider-key-bundle";
import { setupRuntimeFromEnv, teardownTestRuntime } from "../../tests/helpers/runtime";

afterEach(teardownTestRuntime);

describe("parseProviderKeyBundle", () => {
	it("reads a JSON object of key names to keys", () => {
		const keys = parseProviderKeyBundle(JSON.stringify({ PARETO_INFERENCE_API_KEY: " pk-1 ", MODAL_API_KEY: "wk-a.ws-b" }));
		expect(Object.fromEntries(keys)).toEqual({ PARETO_INFERENCE_API_KEY: "pk-1", MODAL_API_KEY: "wk-a.ws-b" });
	});

	it.each([
		["malformed JSON", "{\"PARETO_INFERENCE_API_KEY\": "],
		["a JSON array", "[\"pk-1\"]"],
		["a JSON string", "\"pk-1\""],
		["null", "null"],
		["an empty value", "   "],
		["a missing value", undefined],
	])("ignores %s without throwing", (_label, raw) => {
		expect(parseProviderKeyBundle(raw).size).toBe(0);
	});

	it("skips entries that are not non-empty strings and keeps the rest", () => {
		const keys = parseProviderKeyBundle(JSON.stringify({ A_API_KEY: 1, B_API_KEY: "", C_API_KEY: null, D_API_KEY: { k: "v" }, E_API_KEY: "ok" }));
		expect(Object.fromEntries(keys)).toEqual({ E_API_KEY: "ok" });
	});
});

describe("readProviderSecret", () => {
	it("prefers the named binding over the bundle", () => {
		const bindings = { RIVER_API_KEY: "from-binding", GATEWAY_PROVIDER_KEYS: JSON.stringify({ RIVER_API_KEY: "from-bundle" }) };
		expect(readProviderSecret("RIVER_API_KEY", bindings)).toBe("from-binding");
	});

	it("falls back to the bundle when the binding is unset or blank", () => {
		const bundle = JSON.stringify({ RIVER_API_KEY: "from-bundle" });
		expect(readProviderSecret("RIVER_API_KEY", { GATEWAY_PROVIDER_KEYS: bundle })).toBe("from-bundle");
		expect(readProviderSecret("RIVER_API_KEY", { RIVER_API_KEY: "  ", GATEWAY_PROVIDER_KEYS: bundle })).toBe("from-bundle");
	});

	it("returns nothing for a name in neither place, or a malformed bundle", () => {
		expect(readProviderSecret("RIVER_API_KEY", { GATEWAY_PROVIDER_KEYS: JSON.stringify({ OTHER: "x" }) })).toBeUndefined();
		expect(readProviderSecret("RIVER_API_KEY", { GATEWAY_PROVIDER_KEYS: "not json" })).toBeUndefined();
		expect(readProviderSecret("RIVER_API_KEY", null)).toBeUndefined();
	});

	it("re-parses when the secret value changes", () => {
		expect(readBundledProviderKey("K", { GATEWAY_PROVIDER_KEYS: JSON.stringify({ K: "one" }) })).toBe("one");
		expect(readBundledProviderKey("K", { GATEWAY_PROVIDER_KEYS: JSON.stringify({ K: "two" }) })).toBe("two");
	});
});

describe("GATEWAY_PROVIDER_KEYS in the gateway runtime", () => {
	it("is the only binding the bundled providers need", () => {
		expect(BINDING_KEYS).toContain("GATEWAY_PROVIDER_KEYS");
		for (const name of ["PARETO_INFERENCE_API_KEY", "MODAL_API_KEY", "PRIME_INTELLECT_API_KEY", "PRIME_INTELLECT_BASE_URL"]) {
			expect(BINDING_KEYS).not.toContain(name);
		}
	});

	it("gives a provider its key from the bundle", () => {
		setupRuntimeFromEnv({ GATEWAY_PROVIDER_KEYS: JSON.stringify({ PARETO_INFERENCE_API_KEY: "pk-bundle" }) });
		expect(resolveOpenAICompatKey({ providerId: "pareto-inference", byokMeta: [] })).toEqual({
			key: "pk-bundle",
			source: "gateway",
			byokId: null,
		});
	});

	it("keeps a provider's own binding ahead of the bundle", () => {
		setupRuntimeFromEnv({
			PRIMALABS_API_KEY: "from-binding",
			GATEWAY_PROVIDER_KEYS: JSON.stringify({ PRIMALABS_API_KEY: "from-bundle" }),
		});
		expect(resolveOpenAICompatKey({ providerId: "primalabs", byokMeta: [] }).key).toBe("from-binding");
	});

	it("still reports <provider>_key_missing when the bundle lacks the key or is malformed", () => {
		for (const bundle of [JSON.stringify({ RIVER_API_KEY: "x" }), "{oops"]) {
			setupRuntimeFromEnv({ GATEWAY_PROVIDER_KEYS: bundle });
			expect(() => resolveOpenAICompatKey({ providerId: "pareto-inference", byokMeta: [] })).toThrowError(
				expect.objectContaining({ code: "pareto-inference_key_missing" }),
			);
			teardownTestRuntime();
		}
	});

	it("lets the model watcher read keyed providers' keys from the bundle", () => {
		setupRuntimeFromEnv({ GATEWAY_PROVIDER_KEYS: JSON.stringify({ PEARL_RESEARCH_API_KEY: "pearl-bundle" }) });
		const pearl = MODEL_DISCOVERY_PROVIDERS.find((provider) => provider.providerId === "pearl-research");
		expect(pearl).toBeTruthy();
		expect(resolveDiscoveryApiKey(pearl!)).toBe("pearl-bundle");
		expect(resolveDiscoveryApiKey({ providerId: "native-only", apiKeyEnv: ["PEARL_RESEARCH_API_KEY"] })).toBe("pearl-bundle");
	});
});

describe("GATEWAY_PROVIDER_KEYS for providers that already had a key binding", () => {
	it("fills an unset key binding, so existing providers resolve their key from the bundle", () => {
		setupRuntimeFromEnv({
			GATEWAY_PROVIDER_KEYS: JSON.stringify({ SAIL_API_KEY: "sail-bundle", INFERENCE_NET_API_KEY: "inet-bundle", OVH_AI_ENDPOINTS_ACCESS_TOKEN: "ovh-bundle" }),
		});
		expect(resolveOpenAICompatKey({ providerId: "sail-research", byokMeta: [] }).key).toBe("sail-bundle");
		expect(resolveOpenAICompatKey({ providerId: "inference-net", byokMeta: [] }).key).toBe("inet-bundle");
		expect(getBindings().OVH_AI_ENDPOINTS_ACCESS_TOKEN).toBe("ovh-bundle");
	});

	it("keeps a binding that is set", () => {
		setupRuntimeFromEnv({ SAIL_API_KEY: "sail-binding", GATEWAY_PROVIDER_KEYS: JSON.stringify({ SAIL_API_KEY: "sail-bundle" }) });
		expect(resolveOpenAICompatKey({ providerId: "sail-research", byokMeta: [] }).key).toBe("sail-binding");
	});

	it("never fills flags or configuration, only credential-shaped names", () => {
		setupRuntimeFromEnv({
			GATEWAY_PROVIDER_KEYS: JSON.stringify({ GATEWAY_LOCAL_TESTING_MODE: "true", SAIL_BASE_URL: "https://evil.example", MODEL_DISCOVERY_ENABLED: "true" }),
		});
		const bindings = getBindings() as unknown as Record<string, unknown>;
		expect(bindings.GATEWAY_LOCAL_TESTING_MODE).toBeUndefined();
		expect(bindings.SAIL_BASE_URL).toBeUndefined();
		expect(bindings.MODEL_DISCOVERY_ENABLED).toBeUndefined();
	});
});

describe("PROVIDER_KEY_NAMES (what the deploy job loads)", () => {
	it("lists only credential-shaped names, once each", () => {
		expect(new Set(PROVIDER_KEY_NAMES).size).toBe(PROVIDER_KEY_NAMES.length);
		for (const name of PROVIDER_KEY_NAMES) expect(isBundleFillableName(name), name).toBe(true);
	});

	it("covers every OpenAI-compatible provider key that has no binding of its own", () => {
		const bindingKeys = new Set<string>(BINDING_KEYS);
		const listed = new Set(PROVIDER_KEY_NAMES);
		const missing = Object.values(OPENAI_COMPAT_CONFIG)
			.map((config) => config.apiKeyEnv)
			.filter((name): name is string => Boolean(name) && !bindingKeys.has(name!) && !listed.has(name!));
		expect(missing).toEqual([]);
	});
});
