import { describe, expect, it } from "vitest";
import { getProviderLogoId } from "./providerLogoId";

describe("getProviderLogoId", () => {
	it("trims and lower-cases provider ids", () => {
		expect(getProviderLogoId("OpenAI")).toBe("openai");
		expect(getProviderLogoId("  google-vertex ")).toBe("google-vertex");
	});

	it("shows any Bedrock id as Amazon Bedrock", () => {
		expect(getProviderLogoId("bedrock")).toBe("amazon-bedrock");
		expect(getProviderLogoId("AWS-Bedrock-US")).toBe("amazon-bedrock");
	});

	it("falls back for empty ids", () => {
		expect(getProviderLogoId("")).toBe("cloudflare");
		expect(getProviderLogoId("   ")).toBe("cloudflare");
		expect(getProviderLogoId(undefined as unknown as string)).toBe("cloudflare");
		expect(getProviderLogoId("", "phaseo")).toBe("phaseo");
	});
});
