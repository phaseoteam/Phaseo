import { afterEach, describe, expect, it } from "vitest";
import { resolveMistralRealtimeKey } from "@core/mistral-realtime";
import { resolveOpenAICompatKey } from "@providers/openai-compatible/config";
import { setupRuntimeFromEnv, teardownTestRuntime } from "../../../tests/helpers/runtime";

const managed = (providerId: string) => resolveOpenAICompatKey({ providerId, byokMeta: [] }).key;

describe("Mistral account isolation", () => {
	afterEach(() => teardownTestRuntime());

	it("selects the logged account for EU, global and realtime, and the separate ZDR account", () => {
		setupRuntimeFromEnv({
			MISTRAL_AI_API_KEY: "legacy",
			MISTRAL_NON_ZDR_API_KEY: "standard",
			MISTRAL_ZDR_API_KEY: "private",
		});
		expect(managed("mistral")).toBe("standard");
		expect(managed("mistral-eu")).toBe("standard");
		expect(resolveMistralRealtimeKey("mistral")).toBe("standard");
		expect(managed("mistral-zdr")).toBe("private");
		expect(resolveMistralRealtimeKey("mistral-zdr")).toBe("private");
	});

	it("never falls back to logged credentials for ZDR", () => {
		setupRuntimeFromEnv({ MISTRAL_AI_API_KEY: "legacy" });
		expect(managed("mistral")).toBe("legacy");
		expect(resolveMistralRealtimeKey("mistral-zdr")).toBe("");
		expect(() => managed("mistral-zdr")).toThrow("mistral-zdr_key_missing");
	});

	it("never uses a ZDR credential for standard requests", () => {
		setupRuntimeFromEnv({ MISTRAL_ZDR_API_KEY: "private" });
		expect(() => managed("mistral")).toThrow("mistral_key_missing");
		expect(resolveMistralRealtimeKey("mistral")).toBe("");
	});
});
