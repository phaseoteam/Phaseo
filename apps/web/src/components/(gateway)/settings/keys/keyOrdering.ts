export type KeyState = "active" | "disabled" | "limited" | "expired";

export function getKeyState(k: any): KeyState {
	const expiresRaw = typeof k?.expires_at === "string" ? k.expires_at : "";
	if (expiresRaw) {
		const expiresAtMs = Date.parse(expiresRaw);
		if (Number.isFinite(expiresAtMs) && expiresAtMs <= Date.now()) {
			return "expired";
		}
	}

	const status = String(k?.status ?? "").toLowerCase();
	const isDisabled = status === "paused" || status === "disabled" || status === "revoked";
	if (isDisabled) return "disabled";

	const limits = [
		[Number(k?.current_usage_daily ?? 0) || 0, Number(k?.daily_limit_requests ?? 0) || 0],
		[Number(k?.current_usage_weekly ?? 0) || 0, Number(k?.weekly_limit_requests ?? 0) || 0],
		[Number(k?.current_usage_monthly ?? 0) || 0, Number(k?.monthly_limit_requests ?? 0) || 0],
		[Number(k?.current_usage_daily_cost_nanos ?? 0) || 0, Number(k?.daily_limit_cost_nanos ?? 0) || 0],
		[Number(k?.current_usage_weekly_cost_nanos ?? 0) || 0, Number(k?.weekly_limit_cost_nanos ?? 0) || 0],
		[Number(k?.current_usage_monthly_cost_nanos ?? 0) || 0, Number(k?.monthly_limit_cost_nanos ?? 0) || 0],
	] as const;
	const hasReachedLimit = limits.some(([used, limit]) => limit > 0 && used >= limit);
	if (hasReachedLimit) return "limited";

	return "active";
}

const rank = { active: 0, limited: 0, disabled: 1, expired: 2 };

export function organiseKeys(keys: any[], filter: string) {
	const states = filter.split("-");
	return keys
		.map((key, index) => {
			const used = typeof key?.last_used_at === "string" ? Date.parse(key.last_used_at) : NaN;
			return { key, index, rank: rank[getKeyState(key)], used: Number.isFinite(used) ? used : -Infinity };
		})
		.sort((a, b) => a.rank - b.rank || b.used - a.used || a.index - b.index)
		.filter(({ key }) => {
			if (filter === "all") return true;
			// A key can expire while a large list is being sorted.
			const state = getKeyState(key);
			return states.includes(state === "active" || state === "limited" ? "enabled" : state);
		})
		.map(({ key }) => key);
}
