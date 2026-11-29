// Reading and writing the /models filter state in the URL.

import type {
	GatewayStatusFilter,
} from "./modelsDisplay.types";

export function parseCsvParam(value: string | null): string[] {
	if (!value) return [];
	return value
		.split(",")
		.map((part) => part.trim())
		.filter(Boolean);
}

function toGatewayStatusFilter(value: string): GatewayStatusFilter | null {
	const normalized = value.trim().toLowerCase();
	if (normalized === "active") return "active";
	if (normalized === "coming_soon" || normalized === "comingsoon") {
		return "coming_soon";
	}
	if (normalized === "deprecated") return "deprecated";
	if (normalized === "retired") return "retired";
	if (
		normalized === "not_active" ||
		normalized === "inactive" ||
		normalized === "not_listed"
	) {
		return "not_active";
	}
	return null;
}

export function parseGatewayStatusParam(value: string | null): string[] {
	if (!value) return [];
	const normalized = value
		.split(",")
		.map((part) => toGatewayStatusFilter(part))
		.filter((part): part is GatewayStatusFilter => Boolean(part));
	return Array.from(new Set(normalized));
}

export function serializeCsvParam(values: string[]): string {
	return Array.from(
		new Set(values.map((value) => value.trim()).filter(Boolean)),
	).join(",");
}
