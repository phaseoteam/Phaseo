import type { ByokKeyMeta, ProviderCandidate } from "../before/types";
import { BYOK_KEYS_PER_PROVIDER_LIMIT } from "@/core/byok";
import { providerLimitModel, providerQuotaPressure } from "@core/provider-rate-limits";

// Match the database limit so every stored credential can be attempted.
export const MAX_BYOK_CREDENTIAL_ATTEMPTS = BYOK_KEYS_PER_PROVIDER_LIMIT;

export type CredentialAttemptPhase = "priority_byok" | "balanced_byok" | "gateway" | "fallback_byok";

export function buildCredentialAttemptPlan(
	rankedProviders: any[],
	options: {
		includeFallbackByok?: boolean;
		allowManagedFallback?: boolean;
		/** False for a candidate whose managed key is missing or whose account is out of credit. */
		canUseManagedCredential?: (candidate: ProviderCandidate) => boolean;
	} = {},
): Array<{
	routed: any;
	phase: CredentialAttemptPhase;
	credential: { kind: "gateway" } | { kind: "byok"; key: ByokKeyMeta };
}> {
	const modeForKey = (key: ByokKeyMeta): "priority" | "balanced" | "fallback" =>
		key.routingMode ?? (key.alwaysUse ? "priority" : "fallback");
	const keysForMode = (routed: any, mode: "priority" | "balanced" | "fallback") =>
		(routed.candidate.byokMeta ?? [])
			.filter((key: ByokKeyMeta) => modeForKey(key) === mode)
			.sort((a: ByokKeyMeta, b: ByokKeyMeta) =>
				(a.sortOrder ?? 0) - (b.sortOrder ?? 0) || a.id.localeCompare(b.id),
			)
			.map((key: ByokKeyMeta) => ({
				routed,
				phase: mode === "priority"
					? "priority_byok" as const
					: mode === "balanced" ? "balanced_byok" as const : "fallback_byok" as const,
				credential: { kind: "byok" as const, key },
			}));

	const priorityAttempts = rankedProviders.flatMap((routed) => keysForMode(routed, "priority"));
	const limitedPriorityAttempts = priorityAttempts.slice(0, MAX_BYOK_CREDENTIAL_ATTEMPTS);
	const remainingByokAttempts = MAX_BYOK_CREDENTIAL_ATTEMPTS - limitedPriorityAttempts.length;
	const fallbackAttempts = options.includeFallbackByok === false
		? []
		: rankedProviders
			.flatMap((routed) => keysForMode(routed, "fallback"))
			.slice(0, remainingByokAttempts);

	const balancedAttempts = rankedProviders.flatMap((routed) => {
		const keys = keysForMode(routed, "balanced");
		if (keys.length) return keys;
		if (routed.candidate.credentialMode === "byok_only") return [];
		if (options.canUseManagedCredential && !options.canUseManagedCredential(routed.candidate)) return [];
		return [{
			routed,
			phase: "gateway" as const,
			credential: { kind: "gateway" as const },
		}];
	});
	// Routing exempts candidates tried first with the customer's own key from quota deranking,
	// so their managed attempts are reordered here: saturated ones after every other one, least
	// over their limit first.
	const pressure = new Map(balancedAttempts.map((attempt) => [attempt, attempt.credential.kind === "gateway"
		? providerQuotaPressure(attempt.routed.candidate.providerId, providerLimitModel(attempt.routed.candidate))
		: 0]));
	const gatewayAttempts = limitedPriorityAttempts.length === 0 || options.allowManagedFallback === true
		? [...balancedAttempts].sort((a, b) => {
			const left = pressure.get(a)!, right = pressure.get(b)!;
			return Math.sign(left) - Math.sign(right) || left - right;
		})
		: [];

	return [
		...limitedPriorityAttempts,
		...gatewayAttempts,
		...fallbackAttempts,
	];
}
