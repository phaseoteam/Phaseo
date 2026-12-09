import { describe, expect, it } from "vitest";
import { byokOnlyModelIds, type ByokRouteFacts } from "./byok-only";

const route = (model: string, provider: string, overrides: Partial<ByokRouteFacts> = {}): ByokRouteFacts => ({
	model_slug: model,
	provider_slug: provider,
	credential_mode: "managed_and_byok",
	status: "active",
	access_scope: "public",
	...overrides,
});

describe("byokOnlyModelIds", () => {
	it("flags a model whose every live route is BYOK-only", () => {
		const ids = byokOnlyModelIds([
			route("anthropic/claude-mythos-5.2", "anthropic", { credential_mode: "byok_only" }),
		], new Set());
		expect([...ids]).toEqual(["anthropic/claude-mythos-5.2"]);
	});

	it("does not flag a model that also has a managed route", () => {
		const ids = byokOnlyModelIds([
			route("openai/gpt-6-cyber", "openai", { credential_mode: "byok_only" }),
			route("openai/gpt-6-cyber", "azure"),
		], new Set());
		expect(ids.size).toBe(0);
	});

	it("treats routes of a BYOK-only provider as BYOK-only", () => {
		const ids = byokOnlyModelIds([route("acme/model", "byok-cloud")], new Set(["byok-cloud"]));
		expect(ids.has("acme/model")).toBe(true);
	});

	it("ignores retired, disabled and internal routes", () => {
		const ids = byokOnlyModelIds([
			route("google/gemini-3.8-flash-cyber", "google-vertex", { credential_mode: "byok_only" }),
			route("google/gemini-3.8-flash-cyber", "venice", { status: "retired" }),
			route("google/gemini-3.8-flash-cyber", "internal-host", { access_scope: "internal" }),
		], new Set());
		expect(ids.has("google/gemini-3.8-flash-cyber")).toBe(true);
	});

	it("does not flag a model with no live route", () => {
		const ids = byokOnlyModelIds([
			route("openai/daybreak-red-latest", "openai", { credential_mode: "byok_only", status: "disabled" }),
		], new Set());
		expect(ids.size).toBe(0);
	});
});
