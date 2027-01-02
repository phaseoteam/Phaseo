import { describe, expect, it, vi } from "vitest";
import { buildCredentialAttemptPlan, MAX_BYOK_CREDENTIAL_ATTEMPTS, preferPinnedCredential } from "./index";

const saturated = vi.hoisted(() => new Map<string, number>());
vi.mock("@core/provider-rate-limits", async (importOriginal) => ({
	...(await importOriginal<typeof import("@core/provider-rate-limits")>()),
	providerQuotaPressure: (providerId: string) => saturated.get(providerId) ?? 0,
}));

function key(id: string, routingMode: "priority" | "fallback", sortOrder: number) {
	return {
		id,
		providerId: "provider-a",
		fingerprintSha256: id,
		keyVersion: "1",
		alwaysUse: routingMode === "priority",
		routingMode,
		sortOrder,
		key: `secret-${id}`,
	};
}

describe("credential attempt plan", () => {
	it("keeps balanced private credentials in ranked provider order", () => {
		const managed = { candidate: { providerId: "managed", byokMeta: [] } };
		const privateRoute = {
			candidate: {
				providerId: "private-model",
				byokMeta: [{ ...key("private", "fallback", 0), routingMode: "balanced" as const }],
			},
		};
		const plan = buildCredentialAttemptPlan([managed, privateRoute]);
		expect(plan.map((attempt) => [attempt.routed.candidate.providerId, attempt.phase])).toEqual([
			["managed", "gateway"],
			["private-model", "balanced_byok"],
		]);
	});

	it("keeps the executable limit aligned with the stored per-provider capacity", () => {
		expect(MAX_BYOK_CREDENTIAL_ATTEMPTS).toBe(32);
	});

	it("tries ordered priority keys, ranked managed providers, then ordered fallback keys", () => {
		const providerA = {
			candidate: {
				providerId: "provider-a",
				byokMeta: [key("a-fallback", "fallback", 0), key("a-priority-2", "priority", 2), key("a-priority-1", "priority", 1)],
			},
		};
		const providerB = {
			candidate: {
				providerId: "provider-b",
				byokMeta: [key("b-fallback", "fallback", 0)],
			},
		};

		const plan = buildCredentialAttemptPlan([providerA, providerB], { allowManagedFallback: true });
		expect(plan.map((attempt) => attempt.phase)).toEqual([
			"priority_byok",
			"priority_byok",
			"gateway",
			"gateway",
			"fallback_byok",
			"fallback_byok",
		]);
		expect(plan.map((attempt) =>
			attempt.credential.kind === "gateway"
				? `${attempt.routed.candidate.providerId}:gateway`
				: `${attempt.routed.candidate.providerId}:${attempt.credential.key.id}`,
		)).toEqual([
			"provider-a:a-priority-1",
			"provider-a:a-priority-2",
			"provider-a:gateway",
			"provider-b:gateway",
			"provider-a:a-fallback",
			"provider-b:b-fallback",
		]);
	});

	it("tries a saturated managed credential after every other managed attempt", () => {
		const providerA = { candidate: { providerId: "provider-a", byokMeta: [key("a-priority", "priority", 0)] } };
		const providerB = { candidate: { providerId: "provider-b", byokMeta: [] } };
		saturated.set("provider-a", 1.2);
		try {
			const plan = buildCredentialAttemptPlan([providerA, providerB], { allowManagedFallback: true });
			expect(plan.map((attempt) =>
				`${attempt.routed.candidate.providerId}:${attempt.credential.kind === "gateway" ? "gateway" : attempt.credential.key.id}`,
			)).toEqual(["provider-a:a-priority", "provider-b:gateway", "provider-a:gateway"]);
		} finally {
			saturated.clear();
		}
	});

	it("tries the saturated managed credential least over its limit first", () => {
		const providers = ["provider-a", "provider-b", "provider-c"].map((providerId) => ({ candidate: { providerId, byokMeta: [] } }));
		saturated.set("provider-a", 3).set("provider-b", 1.1);
		try {
			const plan = buildCredentialAttemptPlan(providers, { allowManagedFallback: true });
			expect(plan.map((attempt) => attempt.routed.candidate.providerId)).toEqual(["provider-c", "provider-b", "provider-a"]);
		} finally {
			saturated.clear();
		}
	});

	it("omits fallback BYOK keys when requested", () => {
		const provider = {
			candidate: {
				providerId: "provider-a",
				byokMeta: [key("priority", "priority", 0), key("fallback", "fallback", 0)],
			},
		};

		const plan = buildCredentialAttemptPlan([provider], { includeFallbackByok: false, allowManagedFallback: true });
		expect(plan.map((attempt) => attempt.phase)).toEqual(["priority_byok", "gateway"]);
	});

	it("does not use managed capacity after priority credentials unless enabled", () => {
		const provider = {
			candidate: {
				providerId: "provider-a",
				byokMeta: [key("priority", "priority", 0), key("fallback", "fallback", 0)],
			},
		};

		const plan = buildCredentialAttemptPlan([provider]);
		expect(plan.map((attempt) => attempt.phase)).toEqual(["priority_byok", "fallback_byok"]);
	});

	it("never creates a managed attempt for a BYOK-only provider", () => {
		const provider = {
			candidate: {
				providerId: "provider-a",
				credentialMode: "byok_only",
				byokMeta: [key("fallback", "fallback", 0)],
			},
		};
		const plan = buildCredentialAttemptPlan([provider], { allowManagedFallback: true });
		expect(plan.map((attempt) => attempt.phase)).toEqual(["fallback_byok"]);
		expect(buildCredentialAttemptPlan([{ candidate: { ...provider.candidate, byokMeta: [] } }], { allowManagedFallback: true })).toEqual([]);
	});

	it("never adds a managed fallback attempt for a BYOK-only Grok 5 beta route", () => {
		const provider = {
			candidate: {
				providerId: "x-ai",
				providerModelSlug: "grok-5-beta",
				credentialMode: "byok_only",
				byokMeta: [
					key("grok-priority", "priority", 0),
					key("grok-fallback", "fallback", 0),
				],
			},
		};
		const plan = buildCredentialAttemptPlan([provider], {
			allowManagedFallback: true,
			canUseManagedCredential: () => true,
		});
		expect(plan.map((attempt) => [
			attempt.phase,
			attempt.credential.kind,
		])).toEqual([
			["priority_byok", "byok"],
			["fallback_byok", "byok"],
		]);
		expect(plan.some((attempt) => attempt.credential.kind === "gateway")).toBe(false);
	});

	it("caps total BYOK attempts without removing the managed provider attempt", () => {
		const provider = {
			candidate: {
				providerId: "provider-a",
				byokMeta: Array.from({ length: 2_400 }, (_, index) =>
					key(`key-${String(index).padStart(4, "0")}`, index < 1_200 ? "priority" : "fallback", index)
				),
			},
		};

		const plan = buildCredentialAttemptPlan([provider], { allowManagedFallback: true });

		expect(plan).toHaveLength(MAX_BYOK_CREDENTIAL_ATTEMPTS + 1);
		expect(plan.filter((attempt) => attempt.credential.kind === "byok")).toHaveLength(
			MAX_BYOK_CREDENTIAL_ATTEMPTS,
		);
		expect(plan.filter((attempt) => attempt.credential.kind === "gateway")).toHaveLength(1);
	});

	it("uses remaining BYOK budget for fallback keys", () => {
		const provider = {
			candidate: {
				providerId: "provider-a",
				byokMeta: [
					...Array.from({ length: 3 }, (_, index) => key(`priority-${index}`, "priority", index)),
					...Array.from({ length: 20 }, (_, index) => key(`fallback-${index}`, "fallback", index)),
				],
			},
		};

		const plan = buildCredentialAttemptPlan([provider]);

		expect(plan.filter((attempt) => attempt.phase === "priority_byok")).toHaveLength(3);
		expect(plan.filter((attempt) => attempt.phase === "fallback_byok")).toHaveLength(
			Math.min(20, MAX_BYOK_CREDENTIAL_ATTEMPTS - 3),
		);
	});

	it("tries the pinned credential first for the pinned route, keeping the rest as failover", () => {
		const providerA = {
			candidate: {
				providerId: "provider-a",
				providerModelSlug: "model-a",
				byokMeta: [key("a-priority-1", "priority", 1), key("a-priority-2", "priority", 2)],
			},
		};
		const providerB = { candidate: { providerId: "provider-b", byokMeta: [] } };
		const plan = buildCredentialAttemptPlan([providerA, providerB], { allowManagedFallback: true });
		const describe = (attempts: typeof plan) => attempts.map((attempt) => [
			attempt.routed.candidate.providerId,
			attempt.credential.kind === "byok" ? attempt.credential.key.id : "gateway",
		]);
		expect(describe(preferPinnedCredential(plan, {
			hintedProvider: "provider-a",
			hintedProviderModelSlug: "model-a",
			hintedKeySource: "byok",
			hintedByokKeyId: "a-priority-2",
		}))).toEqual([
			["provider-a", "a-priority-2"],
			["provider-a", "a-priority-1"],
			["provider-a", "gateway"],
			["provider-b", "gateway"],
		]);
		expect(describe(preferPinnedCredential(plan, {
			hintedProvider: "provider-a",
			hintedKeySource: "gateway",
		}))).toEqual([
			["provider-a", "gateway"],
			["provider-a", "a-priority-1"],
			["provider-a", "a-priority-2"],
			["provider-b", "gateway"],
		]);
		// A pinned credential that is no longer in the plan changes nothing.
		expect(preferPinnedCredential(plan, { hintedProvider: "provider-a", hintedKeySource: "byok", hintedByokKeyId: "gone" })).toBe(plan);
		expect(preferPinnedCredential(plan, null)).toBe(plan);
	});
});
