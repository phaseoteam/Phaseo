import { describe, expect, it } from "vitest";
import { modelIndexabilityProviderSignals } from "./modelProviderSignals";
import { analyseModelIndexability } from "@/lib/seo/modelIndexability";

const gatewayMetadata = {
	providers: [{ api_provider_id: "edenai" }, { api_provider_id: "nano-gpt" }],
	activeProviders: [],
};

describe("modelIndexabilityProviderSignals", () => {
	it("uses the live availability count when gateway metadata omits an override route", () => {
		const signals = modelIndexabilityProviderSignals(gatewayMetadata, { activeProviderCount: 1 });
		expect(signals).toEqual({ providerCount: 2, activeProviderCount: 1 });

		const analysis = analyseModelIndexability({
			modelId: "qwen/qwen-plus",
			name: "Qwen Plus",
			organisationName: "Qwen",
			description: "Qwen Plus is Alibaba Cloud's mid-tier Qwen model, balancing performance, speed and cost.",
			status: "Available",
			releaseDate: "2025-02-01T11:37:20+00:00",
			inputTypes: "text",
			providerCount: signals.providerCount,
			activeProviderCount: signals.activeProviderCount,
			benchmarkCount: 2,
			pricingRuleCount: 2,
		});
		expect(analysis.indexable).toBe(true);
	});

	it("falls back to gateway metadata when availability could not be read", () => {
		expect(modelIndexabilityProviderSignals(gatewayMetadata, null)).toEqual({ providerCount: 2, activeProviderCount: 0 });
		expect(modelIndexabilityProviderSignals(null, null)).toEqual({ providerCount: undefined, activeProviderCount: undefined });
	});
});
