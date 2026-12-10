type RetentionPolicy = { retentionDays?: number | null; retentionMode?: string | null; tier?: string | null };

export type RetentionSummary =
	| { kind: "days"; days: number }
	| { kind: "none" | "notStated" | "conditional" | "unknown" };

function policyDays(policy: RetentionPolicy | null | undefined): number | null {
	if (typeof policy?.retentionDays === "number") return policy.retentionDays;
	return policy?.retentionMode === "none" ? 0 : null;
}

/**
 * A tier or route policy that states retention wins over the provider default.
 * A route rated differently from its provider does not inherit the provider's retention.
 * Routes in scope that disagree leave retention unknown rather than picking one.
 */
export function resolveRetention(
	provider: { days?: number | null; status?: string | null; tier?: string | null },
	policies: Array<RetentionPolicy | null | undefined>,
	tierPolicy?: RetentionPolicy | null,
): RetentionSummary {
	const providerDays = typeof provider.days === "number" ? provider.days : null;
	const tierDays = policyDays(tierPolicy);
	const routeValues = policies.map((policy): number | "unknown" | null => {
		const days = policyDays(policy);
		if (days !== null) return days;
		if (policy?.tier && provider.tier && policy.tier !== provider.tier) return "unknown";
		return providerDays;
	});
	if (tierDays === null) {
		if (routeValues.some((value) => value !== routeValues[0])) return { kind: "unknown" };
		if (routeValues[0] === "unknown") return { kind: "unknown" };
	}
	const routeDays = routeValues[0] === "unknown" ? null : routeValues[0];
	const days = tierDays ?? routeDays ?? providerDays;
	if (days === 0) return { kind: "none" };
	if (days !== null && days > 0) return { kind: "days", days };
	switch (provider.status) {
		case "none":
			return { kind: "none" };
		case "not_stated":
			return { kind: "notStated" };
		case "conditional":
			return { kind: "conditional" };
		default:
			return { kind: "unknown" };
	}
}
