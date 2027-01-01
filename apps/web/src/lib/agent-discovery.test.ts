import { describe, it, expect } from "vitest";
import {
	buildOAuthAuthorizationServerMetadata,
	buildOAuthProtectedResourceMetadata,
	buildOpenIdConfiguration,
	normalizeGatewayApiBaseUrl,
} from "./agent-discovery";

describe("normalizeGatewayApiBaseUrl", () => {
	it.each([
		["https://api.phaseo.app", "https://api.phaseo.app/v1"],
		["https://api.phaseo.app/", "https://api.phaseo.app/v1"],
		["https://api.phaseo.app/v1", "https://api.phaseo.app/v1"],
		["https://api.phaseo.app/v1/", "https://api.phaseo.app/v1"],
	])("normalizes %s to the versioned API base", (input, expected) => {
		expect(normalizeGatewayApiBaseUrl(input)).toBe(expected);
	});
});

describe("Phaseo OAuth discovery", () => {
	it("advertises the API-owned authorization server and dynamic registration", () => {
		expect(buildOAuthAuthorizationServerMetadata()).toMatchObject({
			issuer: "https://api.phaseo.app/oauth",
			authorization_endpoint: "https://api.phaseo.app/oauth/authorize",
			token_endpoint: "https://api.phaseo.app/oauth/token",
			registration_endpoint: "https://api.phaseo.app/oauth/register",
			code_challenge_methods_supported: ["S256"],
		});
	});

	it("points protected resources at the same authorization server", () => {
		expect(buildOAuthProtectedResourceMetadata()).toMatchObject({
			resource: "https://api.phaseo.app/v1",
			authorization_servers: ["https://api.phaseo.app/oauth"],
		});
	});

	it("publishes the configured access-token signing algorithms", () => {
		const previous = process.env.PHASEO_OAUTH_SIGNING_ALGS;
		try {
			delete process.env.PHASEO_OAUTH_SIGNING_ALGS;
			expect(buildOAuthAuthorizationServerMetadata().access_token_signing_alg_values_supported).toEqual(["RS256"]);
			expect(buildOpenIdConfiguration().access_token_signing_alg_values_supported).toEqual(["RS256"]);
			process.env.PHASEO_OAUTH_SIGNING_ALGS = "ES384, ML-DSA-44, RS256, ES384";
			expect(buildOAuthAuthorizationServerMetadata().access_token_signing_alg_values_supported).toEqual([
				"ES384",
				"ML-DSA-44",
				"RS256",
			]);
			expect(buildOpenIdConfiguration().access_token_signing_alg_values_supported).toEqual([
				"ES384",
				"ML-DSA-44",
				"RS256",
			]);
		} finally {
			if (previous === undefined) delete process.env.PHASEO_OAUTH_SIGNING_ALGS;
			else process.env.PHASEO_OAUTH_SIGNING_ALGS = previous;
		}
	});
});
