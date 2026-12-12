import { resolveDefaultGatewayStatuses } from "@/lib/models/defaultGatewayStatuses";
import type { GatewayStatusFilter, ModelsPageModel } from "./modelsDisplay.types";

/** Preserve the catalogue's creation-time order within each UTC calendar day. */
export function compareModelsByNewest(
	left: ModelsPageModel,
	right: ModelsPageModel,
): number {
	const day = (timestamp: number | null) =>
		timestamp == null || !Number.isFinite(timestamp)
			? Number.NEGATIVE_INFINITY
			: Math.floor(timestamp / 86_400_000);
	const leftDay = day(left.primary_timestamp);
	const rightDay = day(right.primary_timestamp);
	return leftDay === rightDay ? 0 : rightDay - leftDay;
}

export function getGatewayStatusBucket(
	status: ModelsPageModel["gateway_status"] | null | undefined,
): GatewayStatusFilter {
	if (status === "active") return "active";
	if (status === "coming_soon") return "coming_soon";
	if (status === "deprecated") return "deprecated";
	if (status === "retired") return "retired";
	return "not_active";
}

/**
 * The first `count` models of the page's default view (default statuses, no
 * other filters, newest first), in the order the page shows them. The sort is
 * stable, so these match the top of the list once the whole catalogue loads.
 */
export function firstModelsOfDefaultView<T extends ModelsPageModel>(models: readonly T[], count: number): T[] {
	const statuses = new Set<GatewayStatusFilter>(resolveDefaultGatewayStatuses<GatewayStatusFilter>([], false));
	return models
		.filter((model) => statuses.has(getGatewayStatusBucket(model.gateway_status)))
		.sort(compareModelsByNewest)
		.slice(0, count);
}
