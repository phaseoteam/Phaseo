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

	it("only counts routes inside their effective window", () => {
		const now = Date.parse("2026-12-09T12:00:00Z");
		// An expired managed route no longer hides the BYOK-only status.
		expect(byokOnlyModelIds([
			route("anthropic/claude-mythos-5", "anthropic", { credential_mode: "byok_only", effective_from: "2026-06-09T00:00:00Z" }),
			route("anthropic/claude-mythos-5", "anthropic-aws", { effective_to: "2026-06-30T00:00:00Z" }),
		], new Set(), now).has("anthropic/claude-mythos-5")).toBe(true);
		// A BYOK-only route that has not started, or has ended, does not advertise the model.
		expect(byokOnlyModelIds([
			route("openai/gpt-6.2-cyber", "openai", { credential_mode: "byok_only", effective_from: "2027-01-01T00:00:00Z" }),
			route("openai/gpt-5.4-cyber", "openai", { credential_mode: "byok_only", effective_to: "2026-11-01T00:00:00Z" }),
		], new Set(), now).size).toBe(0);
	});

	it("does not flag a model with no live route", () => {
		const ids = byokOnlyModelIds([
			route("openai/daybreak-red-latest", "openai", { credential_mode: "byok_only", status: "disabled" }),
		], new Set());
		expect(ids.size).toBe(0);
	});
});
