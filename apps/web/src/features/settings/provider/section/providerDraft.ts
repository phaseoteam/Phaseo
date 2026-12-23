import { usdToNanos } from "@/lib/providerPricing";
import type {
	ProviderManagedCatalog as Catalog,
	ProviderManagedCatalogModel as Model,
} from "@/features/settings/account/providers/actions";
import type { Rates } from "./providerSimulation";

export type Service = NonNullable<Model["service_tiers"]>[number];
export const demoSlug = "fake-provider";
export function modelOffer(id: string, upstream: string, rates: Rates): Model {
	const pricing: Model["pricing"] = [];
	for (const key of ["input", "output", "cache"] as const) {
		const amount = rates[key];
		if (amount == null) continue;
		const nanos = usdToNanos(amount.toFixed(9));
		if (nanos === null || nanos / 1e9 !== amount) throw Error("provider_price_invalid");
		pricing.push({
			meter_key: key === "cache" ? "cached_read_text_tokens" : key + "_text_tokens",
			modality: "text",
			direction: key === "output" ? "output" : "input",
			unit: "token",
			unit_quantity: 1_000_000,
			price_nanos: nanos,
			display_label: key,
			display_unit: "1M tokens",
		});
	}
	return {
		id,
		name: id,
		provider_model_slug: upstream,
		description: null,
		availability: "not_ready",
		input_modalities: ["text"],
		output_modalities: ["text"],
		context_length: null,
		max_output_tokens: null,
		available_from: null,
		deprecated_at: null,
		shutdown_at: null,
		capabilities: [{ id: "text.generate", parameters: ["stream"] }],
		pricing,
	};
}

export function catalogDocument(models: Model[], version?: "1.1" | "1.2") {
	const v12 =
		version === "1.2" ||
		models.some((m) => "declarations" in m || m.service_tiers?.some((t) => "data_policy" in t || "declarations" in t));
	if (!v12 && version !== "1.1" && !models.some((model) => model.service_tiers?.length)) return { data: models };
	return {
		schema_version: v12 ? ("1.2" as const) : ("1.1" as const),
		data: models.map(({ pricing, provider_model_slug, ...model }) => ({
			...model,
			service_tiers: model.service_tiers?.length
				? model.service_tiers
				: [{ service_tier: "standard", provider_model_slug, pricing }],
		})),
	};
}

export function services(model: Model): Service[] {
	return (
		model.service_tiers ?? [
			{
				service_tier: "standard",
				pricing: model.pricing,
				provider_model_slug: model.provider_model_slug,
				availability: model.availability,
			},
		]
	);
}

export type ModelOption = { id: string; name: string; context?: number; output?: number; tokens?: number };
export type Validation = { ok: boolean; issues: { path: string; message: string }[] };
export function validateDraft(model: Model, existing: Model[], provider: string, known: boolean) {
	const errors: string[] = [];
	if (!known && (!/^[\w.-]+\/[\w./:+@-]+$/.test(model.id) || !model.id.startsWith(provider + "/")))
		errors.push("invalidModel");
	if (existing.some((row) => row.id === model.id)) errors.push("duplicate");
	if (!model.provider_model_slug.trim() || /\s|:\/\//.test(model.provider_model_slug)) errors.push("invalidDeployment");
	if (!model.capabilities.length) errors.push("missingCapability");
	if (!model.pricing.length || model.pricing.some((p) => !Number.isSafeInteger(p.price_nanos) || p.price_nanos < 0))
		errors.push("invalidPrice");
	return errors;
}

export type PriceEdit = { model: string; tier: string; before: Rates; after: Rates; version: string };
export type ScheduledPrice = PriceEdit & { at: number; until?: number };
export type Schedule = ScheduledPrice & {
	status: "scheduled" | "restoring" | "applied" | "pending" | "restoreFailed" | "failed" | "cancelled";
	id: string;
};
export type DemoState = {
	catalog: Catalog;
	now: number;
	incident: boolean;
	experiments: Record<string, import("./providerSimulation").ExperimentReport>;
	schedules: Schedule[];
	webhooks: number;
	revision: number;
};
