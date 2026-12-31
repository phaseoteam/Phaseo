import { afterEach, describe, expect, it } from "vitest";
import { resolveOpenAICompatKey } from "@providers/openai-compatible/config";
import { resolveDiscoveryApiKey } from "@pipeline/model-discovery/helpers";
import { MODEL_DISCOVERY_PROVIDERS } from "@pipeline/model-discovery/providers";
import { BINDING_KEYS } from "./env.binding-keys";
import { getBindings } from "./env";
import { OPENAI_COMPAT_CONFIG } from "@providers/openai-compatible/config";
import {
	GATEWAY_PROVIDER_KEYS_PART_BINDINGS,
	GLOBAL_PROVIDER_KEY_NAMES,
	isBundleFillableName,
	parseProviderKeyBundle,
	PROVIDER_KEY_NAMES,
	readBundledProviderKey,
	readProviderSecret,
} from "./provider-key-bundle";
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

describe("GATEWAY_PROVIDER_KEYS parts (_2, _3)", () => {
	it("reads keys from every part, and an earlier part wins a name clash", () => {
		const bindings = {
			GATEWAY_PROVIDER_KEYS: JSON.stringify({ A_API_KEY: "a1", SHARED_API_KEY: "first" }),
			GATEWAY_PROVIDER_KEYS_2: JSON.stringify({ B_API_KEY: "b2", SHARED_API_KEY: "second" }),
			GATEWAY_PROVIDER_KEYS_3: JSON.stringify({ C_API_KEY: "c3" }),
		};
		expect(readBundledProviderKey("A_API_KEY", bindings)).toBe("a1");
		expect(readBundledProviderKey("B_API_KEY", bindings)).toBe("b2");
		expect(readBundledProviderKey("C_API_KEY", bindings)).toBe("c3");
		expect(readBundledProviderKey("SHARED_API_KEY", bindings)).toBe("first");
	});

	it("works with only a later part set, and a malformed part drops only its own keys", () => {
		expect(readBundledProviderKey("B_API_KEY", { GATEWAY_PROVIDER_KEYS_2: JSON.stringify({ B_API_KEY: "b2" }) })).toBe("b2");
		const bindings = { GATEWAY_PROVIDER_KEYS: "{oops", GATEWAY_PROVIDER_KEYS_2: JSON.stringify({ B_API_KEY: "b2" }) };
		expect(readBundledProviderKey("B_API_KEY", bindings)).toBe("b2");
	});

	it("fills unset bindings from a later part in the gateway runtime, and a binding still wins", () => {
		setupRuntimeFromEnv({
			OPENAI_API_KEY: "from-binding",
			GATEWAY_PROVIDER_KEYS: JSON.stringify({ SAIL_API_KEY: "sail-1" }),
			GATEWAY_PROVIDER_KEYS_2: JSON.stringify({ X_AI_API_KEY: "xai-2", OPENAI_API_KEY: "from-bundle" }),
		});
		const bindings = getBindings() as unknown as Record<string, unknown>;
		expect(bindings.SAIL_API_KEY).toBe("sail-1");
		expect(bindings.X_AI_API_KEY).toBe("xai-2");
		expect(bindings.OPENAI_API_KEY).toBe("from-binding");
	});

	it("never treats a part binding as a key to fill", () => {
		for (const name of GATEWAY_PROVIDER_KEYS_PART_BINDINGS) {
			expect(BINDING_KEYS).toContain(name);
			expect(isBundleFillableName(name)).toBe(false);
		}
	});
});

describe("GLOBAL_PROVIDER_KEY_NAMES (bundled for the global Worker only)", () => {
	it("lists only credential-shaped names, once each, none already in the shared list", () => {
		expect(new Set(GLOBAL_PROVIDER_KEY_NAMES).size).toBe(GLOBAL_PROVIDER_KEY_NAMES.length);
		const shared = new Set(PROVIDER_KEY_NAMES);
		for (const name of GLOBAL_PROVIDER_KEY_NAMES) {
			expect(isBundleFillableName(name), name).toBe(true);
			expect(shared.has(name), name).toBe(false);
		}
	});
});

describe("build-provider-key-bundle.mjs", () => {
	// A variable path keeps tsc from resolving the untyped .mjs module.
	const scriptPath: string = "../../scripts/build-provider-key-bundle.mjs";
	const load = () => import(/* @vite-ignore */ scriptPath);

	it("isolates gateway discovery credentials from inference and regional deployments", async () => {
		const { discoveryKeys } = await load();
		const env = { ANTHROPIC_API_KEY: "team", MODEL_API_KEY: "meta", ANTHROPIC_PERSONAL_API_KEY: "personal" };
		expect(discoveryKeys("regional", env)).toEqual({});
		const discovery = discoveryKeys("global", env);
		expect(discovery).toEqual({ DISCOVERY_ANTHROPIC_KEY: "team", DISCOVERY_META_KEY: "meta" });
		setupRuntimeFromEnv({ ANTHROPIC_API_KEY: "original", GATEWAY_PROVIDER_KEYS: JSON.stringify(discovery) } as any);
		expect(getBindings()).toMatchObject({ ...discovery, ANTHROPIC_API_KEY: "original" });
	});

	it("packs keys into parts under the byte limit, first fit, and reports what did not fit", async () => {
		const { packParts } = await load();
		const bundle = { A_API_KEY: "a".repeat(40), B_API_KEY: "b".repeat(40), C_API_KEY: "c".repeat(10) };
		const { parts, skipped } = packParts(bundle, { maxParts: 2, maxBytes: 90 });
		expect(parts.map((part: Record<string, string>) => Object.keys(part))).toEqual([["A_API_KEY", "C_API_KEY"], ["B_API_KEY"]]);
		expect(skipped).toEqual([]);
		for (const part of parts) expect(JSON.stringify(part).length).toBeLessThanOrEqual(90);

		const capped = packParts(bundle, { maxParts: 1, maxBytes: 90 });
		expect(capped.parts).toHaveLength(1);
		expect(capped.skipped).toEqual(["B_API_KEY"]);
	});

	it("bundles the global-only names for the global Worker and never for the regional ones", async () => {
		const { namesForTarget } = await load();
		expect(namesForTarget("regional")).toEqual([...PROVIDER_KEY_NAMES]);
		expect(namesForTarget("global")).toEqual([...PROVIDER_KEY_NAMES, ...GLOBAL_PROVIDER_KEY_NAMES]);
		expect(() => namesForTarget("eu")).toThrow();
	});

	it("keeps each part under Cloudflare's 5 KB secret limit and uses no more parts than there are bindings", async () => {
		const { MAX_PART_BYTES, DISCOVERY_PART_BYTES, MAX_PARTS, PART_BINDINGS } = await load();
		expect(MAX_PART_BYTES).toBeLessThan(5000);
		expect(DISCOVERY_PART_BYTES).toBeLessThan(5000);
		expect(PART_BINDINGS).toEqual([...GATEWAY_PROVIDER_KEYS_PART_BINDINGS]);
		for (const max of Object.values(MAX_PARTS) as number[]) expect(max).toBeLessThanOrEqual(PART_BINDINGS.length);
	});
});
