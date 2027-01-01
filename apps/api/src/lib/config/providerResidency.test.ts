import { describe, expect, it } from "vitest";
import {
	getProviderResidencyMetadata,
	getRouteResidencyOverride,
	providerMeetsResidencyRequirement,
} from "./providerResidency";

const bedrock = (providerModelSlug: string) =>
	getProviderResidencyMetadata({ providerId: "amazon-bedrock", providerModelSlug });

describe("Amazon Bedrock inference-profile residency", () => {
	it("keeps a US geographic profile inside the US", () => {
		const residency = bedrock("us.amazon.ergo-1.0");
		expect(residency.executionRegions).toEqual(["us"]);
		expect(residency.dataRegions).toEqual(["us"]);
		expect(providerMeetsResidencyRequirement(residency, { requiredExecutionRegion: "us" }).ok).toBe(true);
		expect(providerMeetsResidencyRequirement(residency, { requiredExecutionRegion: "eu" }).ok).toBe(false);
	});

	it("maps each geographic prefix to its region", () => {
		expect(bedrock("eu.anthropic.claude-sonnet-4-6").executionRegions).toEqual(["eu"]);
		expect(bedrock("apac.anthropic.claude-sonnet-4-6").executionRegions).toEqual(["apac"]);
		expect(bedrock("jp.anthropic.claude-sonnet-4-6").executionRegions).toEqual(["jp"]);
		expect(bedrock("au.anthropic.claude-sonnet-4-6").executionRegions).toEqual(["au"]);
		expect(bedrock("us-gov.anthropic.claude-sonnet-4-6").executionRegions).toEqual(["us"]);
		expect(bedrock("US.Amazon.Ergo-1.0").executionRegions).toEqual(["us"]);
	});

	it("never lets a global profile satisfy a regional requirement", () => {
		const residency = bedrock("global.amazon.ergo-1.0");
		for (const region of ["us", "eu", "apac", "jp", "au"]) {
			expect(providerMeetsResidencyRequirement(residency, { requiredExecutionRegion: region }).ok).toBe(false);
			expect(providerMeetsResidencyRequirement(residency, { requiredDataRegion: region }).ok).toBe(false);
		}
		expect(providerMeetsResidencyRequirement(residency, {}).ok).toBe(true);
	});

	it("leaves plain Mantle and In-Region model IDs on the provider defaults", () => {
		expect(getRouteResidencyOverride({ providerId: "amazon-bedrock", providerModelSlug: "moonshotai.kimi-k2.5" })).toBeNull();
		expect(getRouteResidencyOverride({ providerId: "amazon-bedrock", providerModelSlug: "anthropic.claude-opus-5-5" })).toBeNull();
		expect(getRouteResidencyOverride({ providerId: "amazon-bedrock", providerModelSlug: null })).toBeNull();
	});

	it("only reads profile prefixes for Amazon Bedrock", () => {
		expect(getRouteResidencyOverride({ providerId: "openrouter", providerModelSlug: "us.amazon.ergo-1.0" })).toBeNull();
		expect(getProviderResidencyMetadata({ providerId: "anthropic-aws-us", providerModelSlug: "global.x" }).executionRegions).toEqual(["us"]);
	});
});
