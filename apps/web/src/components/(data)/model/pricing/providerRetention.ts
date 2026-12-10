type RetentionPolicy = { retentionDays?: number | null; retentionMode?: string | null; tier?: string | null };

export type RetentionSummary =
	| { kind: "days"; days: number }
	| { kind: "none" | "untilDeleted" | "notStated" | "conditional" | "unknown" };

type RetentionValue = number | "untilDeleted";

function policyValue(policy: RetentionPolicy | null | undefined): RetentionValue | null {
	// Stored state (batches, files, stored responses) outlives any day count the policy carries.
	if (policy?.retentionMode === "until_deleted") return "untilDeleted";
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
	const tierValue = policyValue(tierPolicy);
	const routeValues = policies.map((policy): RetentionValue | "unknown" | null => {
		const value = policyValue(policy);
		if (value !== null) return value;
		if (policy?.tier && provider.tier && policy.tier !== provider.tier) return "unknown";
		return providerDays;
	});
	if (tierValue === null) {
		if (routeValues.some((value) => value !== routeValues[0])) return { kind: "unknown" };
		if (routeValues[0] === "unknown") return { kind: "unknown" };
	}
	const routeValue = routeValues[0] === "unknown" ? null : routeValues[0];
	const value = tierValue ?? routeValue ?? providerDays;
	if (value === "untilDeleted") return { kind: "untilDeleted" };
	if (value === 0) return { kind: "none" };
	if (value !== null && value !== undefined && value > 0) return { kind: "days", days: value };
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
