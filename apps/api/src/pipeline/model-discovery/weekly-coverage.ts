import { getSupabaseAdmin } from "@/runtime/env";
import { canonicalCoverageModelId, canonicalProviderId } from "./helpers";
import { catalogueProviderId } from "./first-party-models";
import type { ProviderCheckOutcome } from "./provider-health";

export function weeklySlot(iso: string | undefined): boolean {
	if (!iso) return false;
	const date = new Date(iso);
	return date.getUTCDay() === 1 && date.getUTCHours() === 9 && date.getUTCMinutes() === 0;
}

export async function activeRouteProviders(): Promise<Set<string>> {
	const providers = new Set<string>();
	const pageSize = 500;
	for (let from = 0; ; from += pageSize) {
		const { data, error } = await getSupabaseAdmin().from("v2_model_provider_routes")
			.select("provider_slug").eq("status", "active").eq("routing_enabled", true)
			.order("provider_model_id").range(from, from + pageSize - 1);
		if (error) throw new Error("Could not read active provider routes");
		for (const row of data ?? []) providers.add(row.provider_slug);
		if (!data || data.length < pageSize) return providers;
	}
}

export function weeklyCoverage(
	outcomes: ProviderCheckOutcome[],
	discovered: Map<string, string[]>,
	configured: Map<string, Set<string>> | null,
	active: Set<string> | null,
): string {
	const watched = new Set(outcomes.map((row) => canonicalProviderId(row.providerId)));
	const lines = ["Weekly model discovery: " + outcomes.filter((row) => row.status === "ok").length +
		"/" + outcomes.length + " checks succeeded"];
	for (const status of ["error", "skipped"] as const) {
		const ids = outcomes.filter((row) => row.status === status).map((row) => row.providerId).sort();
		if (ids.length) lines.push(status + " (" + ids.length + "): " + ids.join(", "));
	}
	const publicFeeds = outcomes.filter((row) => row.status === "ok" &&
		catalogueProviderId(row.providerId) !== row.providerId).map((row) => catalogueProviderId(row.providerId));
	if (publicFeeds.length) lines.push("Independent public feeds: " + publicFeeds.sort().join(", "));
	if (active) {
		const missing = [...active].filter((id) => !watched.has(canonicalProviderId(id))).sort();
		if (missing.length) lines.push("Active providers without a dedicated check (may share a feed): " + missing.join(", "));
	} else lines.push("Active provider lookup unavailable");

	if (configured) {
		const gaps = [...discovered].map(([provider, ids]) => {
			const known = configured.get(canonicalProviderId(catalogueProviderId(provider)));
			const unmatched = ids.filter((id) => !known?.has(canonicalCoverageModelId(id)));
			return { provider, unmatched };
		}).filter((row) => row.unmatched.length).sort((a, b) => b.unmatched.length - a.unmatched.length);
		lines.push("Upstream IDs without a matching catalogue ID (review aliases): " +
			gaps.reduce((total, row) => total + row.unmatched.length, 0) + " across " + gaps.length + " providers");
		for (const { provider, unmatched } of gaps) {
			const sample = unmatched[0].replace(/[^a-zA-Z0-9._:/ -]/g, "").slice(0, 70);
			lines.push(provider + " (" + unmatched.length + ") " + sample);
		}
	} else lines.push("Catalogue comparison unavailable");
	const text = lines.join("\n");
	return text.length > 1850 ? text.slice(0, 1847) + "..." : text;
}
