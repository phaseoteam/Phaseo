import { describe, it, expect } from "vitest";
import { builtInLogoData, resolveLogo } from "@phaseo/app-kit/logos";
import { logoManifestResponse } from "./manifest";

describe("/logos/manifest.json", () => {
	it.each([
		["mistral-zdr", "mistral"],
		["mistral-eu", "mistral"],
		["wafer-zdr", "wafer"],
		["moonshotai-turbo", "moonshotai"],
		["google-vertex-us", "google-vertex"],
		["amazon-bedrock-jp", "amazon-bedrock"],
		["anthropic-aws-us", "aws"],
	])("uses the base logo for %s in both themes", (variant, base) => {
		for (const theme of ["light", "dark"] as const) {
			const expected = resolveLogo(base, { theme }).src;
			expect(expected).toBeTruthy();
			expect(resolveLogo(variant, { theme }).src).toBe(expected);
		}
	});

	it("publishes the built-in logo data with public CDN caching", async () => {
		const response = logoManifestResponse();
		expect(response.headers.get("cache-control")).toContain("s-maxage=");
		const body = await response.json();
		expect(body).toEqual(JSON.parse(JSON.stringify(builtInLogoData)));
		expect(body.logos.baselabs).toEqual({ color: "/logos/baselabs.svg" });
		expect(body.aliases.xai).toBe("spacex-ai");
		expect(body.labels.baselabs).toBe("Base Labs");
	});
});
