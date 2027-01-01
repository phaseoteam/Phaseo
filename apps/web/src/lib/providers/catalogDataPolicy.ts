/** Expiry is enforced after reading cached responses, as well as in database projections. */
export function currentCatalogDataPolicy<T extends { catalogManaged?: boolean; validUntil?: string | null; zeroDataRetention?: boolean | null }>(policy: T | null | undefined): T | null | undefined {
	if (policy?.catalogManaged !== true) return policy;
	const deadline = typeof policy.validUntil === "string" ? Date.parse(policy.validUntil) : NaN;
	if (Number.isFinite(deadline) && deadline > Date.now()) return policy;
	return { ...policy, tier: "unknown", confidence: "unknown", zeroDataRetention: false, zdrEligibility: "ineligible", retentionMode: "unknown", retentionDays: null, trainingPolicy: "unknown" };
}

type RouteContractSource = { contractMode?: string | null; requirements?: { contract_mode?: string | null } | null };

/**
 * The contract a route needs. A route policy that names its own contract wins over the provider's,
 * and the provider's contract notes are dropped when they describe a different contract.
 */
export function resolveRouteContract(
	policy: RouteContractSource | null | undefined,
	provider: { contractMode: string | null | undefined; contractNotes: string | null | undefined },
): { contractMode: string | null; contractNotes: string | null } {
	const providerMode = provider.contractMode ?? null;
	const providerNotes = provider.contractNotes ?? null;
	const routeMode = policy?.contractMode ?? policy?.requirements?.contract_mode ?? null;
	if (!routeMode || routeMode === providerMode) return { contractMode: providerMode, contractNotes: providerNotes };
	return { contractMode: routeMode, contractNotes: null };
}
