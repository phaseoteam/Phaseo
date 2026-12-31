import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { clearRuntime, configureRuntime } from "@/runtime/env";
import {
	getConfiguredSigningAlgorithms,
	getLocalJwks,
	issueMcpUpstreamToken,
	validateLocalAccessToken,
} from "./service";
import { decodeJWT } from "./jwt";
import type { Jwk } from "./jws";

const baseBindings = {
	SUPABASE_URL: "https://example.supabase.co",
	SUPABASE_SERVICE_ROLE_KEY: "test-service-role-key",
	GATEWAY_CACHE: {} as KVNamespace,
	KEY_PEPPER_ACTIVE: "test-key-pepper",
	PHASEO_OAUTH_TOKEN_PEPPER_ACTIVE: "test-oauth-pepper",
	GATEWAY_PUBLIC_BASE_URL: "https://api.phaseo.app",
};

const input = {
	userId: "user_1",
	workspaceId: "ws_1",
	clientId: "phaseo_cli",
	scopes: ["models:read", "pricing:read"],
};

async function generateRsaKey(kid: string): Promise<Jwk> {
	const pair = await crypto.subtle.generateKey(
		{
			name: "RSASSA-PKCS1-v1_5",
			modulusLength: 2048,
			publicExponent: new Uint8Array([1, 0, 1]),
			hash: "SHA-256",
		},
		true,
		["sign", "verify"],
	) as CryptoKeyPair;
	return { ...(await crypto.subtle.exportKey("jwk", pair.privateKey)), kid, alg: "RS256" } as Jwk;
}

async function generateRsaPssKey(kid: string): Promise<Jwk> {
	const pair = await crypto.subtle.generateKey(
		{
			name: "RSA-PSS",
			modulusLength: 2048,
			publicExponent: new Uint8Array([1, 0, 1]),
			hash: "SHA-256",
		},
		true,
		["sign", "verify"],
	) as CryptoKeyPair;
	return { ...(await crypto.subtle.exportKey("jwk", pair.privateKey)), kid, alg: "PS256" } as Jwk;
}

async function generateEcKey(kid: string, alg: "ES384" | "ES512"): Promise<Jwk> {
	const namedCurve = alg === "ES384" ? "P-384" : "P-521";
	const pair = await crypto.subtle.generateKey(
		{ name: "ECDSA", namedCurve },
		true,
		["sign", "verify"],
	) as CryptoKeyPair;
	return { ...(await crypto.subtle.exportKey("jwk", pair.privateKey)), kid, alg } as Jwk;
}

function configure(overrides: Record<string, unknown>): void {
	clearRuntime();
	configureRuntime({ ...baseBindings, ...overrides } as never);
}

let rsaKey: Jwk;
let ecKey: Jwk;
let psKey: Jwk;
let ec512Key: Jwk;

beforeAll(async () => {
	[rsaKey, ecKey, psKey, ec512Key] = await Promise.all([
		generateRsaKey("rsa-1"),
		generateEcKey("ec-1", "ES384"),
		generateRsaPssKey("ps-1"),
		generateEcKey("ec-512", "ES512"),
	]);
});

afterEach(() => {
	clearRuntime();
});

describe("OAuth signing key sets", () => {
	it("signs with the active key and publishes every verification key", async () => {
		configure({
			PHASEO_OAUTH_PRIVATE_JWKS: JSON.stringify([rsaKey, ecKey]),
			PHASEO_OAUTH_ACTIVE_KID: "ec-1",
		});

		const token = await issueMcpUpstreamToken(input);
		const header = decodeJWT(token.access_token)?.header;
		expect(header).toMatchObject({ alg: "ES384", kid: "ec-1" });
		expect((await validateLocalAccessToken(token.access_token)).valid).toBe(true);

		const jwks = await getLocalJwks();
		expect(jwks.keys.map((key) => [key.kid, key.alg])).toEqual([
			["rsa-1", "RS256"],
			["ec-1", "ES384"],
		]);
		for (const key of jwks.keys) expect(key.d).toBeUndefined();
		expect(getConfiguredSigningAlgorithms()).toEqual(["ES384", "RS256"]);
	});

	it("keeps accepting tokens signed by a previous key during rotation", async () => {
		const keys = JSON.stringify([rsaKey, ecKey]);
		configure({ PHASEO_OAUTH_PRIVATE_JWKS: keys, PHASEO_OAUTH_ACTIVE_KID: "rsa-1" });
		const oldToken = await issueMcpUpstreamToken(input);
		expect(decodeJWT(oldToken.access_token)?.header).toMatchObject({ alg: "RS256", kid: "rsa-1" });

		configure({ PHASEO_OAUTH_PRIVATE_JWKS: keys, PHASEO_OAUTH_ACTIVE_KID: "ec-1" });
		const newToken = await issueMcpUpstreamToken(input);
		expect(decodeJWT(newToken.access_token)?.header).toMatchObject({ alg: "ES384", kid: "ec-1" });

		expect((await validateLocalAccessToken(oldToken.access_token)).valid).toBe(true);
		expect((await validateLocalAccessToken(newToken.access_token)).valid).toBe(true);
	});

	it("round-trips RSA-PSS and ES512 signing keys", async () => {
		configure({ PHASEO_OAUTH_PRIVATE_JWKS: JSON.stringify([psKey]), PHASEO_OAUTH_ACTIVE_KID: "ps-1" });
		const psToken = await issueMcpUpstreamToken(input);
		expect(decodeJWT(psToken.access_token)?.header).toMatchObject({ alg: "PS256", kid: "ps-1" });
		expect((await validateLocalAccessToken(psToken.access_token)).valid).toBe(true);
		expect(getConfiguredSigningAlgorithms()).toEqual(["PS256"]);

		configure({ PHASEO_OAUTH_PRIVATE_JWKS: JSON.stringify([ec512Key]), PHASEO_OAUTH_ACTIVE_KID: "ec-512" });
		const ecToken = await issueMcpUpstreamToken(input);
		expect(decodeJWT(ecToken.access_token)?.header).toMatchObject({ alg: "ES512", kid: "ec-512" });
		expect((await validateLocalAccessToken(ecToken.access_token)).valid).toBe(true);
		expect(getConfiguredSigningAlgorithms()).toEqual(["ES512"]);
	});

	it("supports the legacy single-key configuration and its default kid", async () => {
		const { kid: _kid, ...withoutKid } = rsaKey;
		configure({ PHASEO_OAUTH_PRIVATE_JWK: JSON.stringify(withoutKid) });

		const token = await issueMcpUpstreamToken(input);
		expect(decodeJWT(token.access_token)?.header).toMatchObject({ alg: "RS256", kid: "phaseo-oauth-v1" });
		expect((await validateLocalAccessToken(token.access_token)).valid).toBe(true);
		expect((await getLocalJwks()).keys.map((key) => [key.kid, key.alg])).toEqual([["phaseo-oauth-v1", "RS256"]]);
		expect(getConfiguredSigningAlgorithms()).toEqual(["RS256"]);
	});

	it("keeps verifying a legacy single-key token after migrating to a key set", async () => {
		configure({ PHASEO_OAUTH_PRIVATE_JWK: JSON.stringify(rsaKey) });
		const legacyToken = await issueMcpUpstreamToken(input);

		configure({
			PHASEO_OAUTH_PRIVATE_JWKS: JSON.stringify([ecKey, rsaKey]),
			PHASEO_OAUTH_ACTIVE_KID: "ec-1",
		});
		expect((await validateLocalAccessToken(legacyToken.access_token)).valid).toBe(true);
		const newToken = await issueMcpUpstreamToken(input);
		expect(decodeJWT(newToken.access_token)?.header).toMatchObject({ alg: "ES384", kid: "ec-1" });
		expect((await validateLocalAccessToken(newToken.access_token)).valid).toBe(true);
	});

	it("keeps the legacy default kid when a key without kid moves into a key set", async () => {
		const { kid: _kid, ...legacyKey } = rsaKey;
		configure({ PHASEO_OAUTH_PRIVATE_JWK: JSON.stringify(legacyKey) });
		const legacyToken = await issueMcpUpstreamToken(input);
		expect(decodeJWT(legacyToken.access_token)?.header).toMatchObject({ kid: "phaseo-oauth-v1" });

		configure({
			PHASEO_OAUTH_PRIVATE_JWKS: JSON.stringify([{ ...legacyKey, kid: "phaseo-oauth-v1" }, ecKey]),
			PHASEO_OAUTH_ACTIVE_KID: "ec-1",
		});
		expect((await validateLocalAccessToken(legacyToken.access_token)).valid).toBe(true);
	});

	it("preserves kid whitespace verbatim", async () => {
		const spacedKey = await generateRsaKey(" rsa-1 ");
		configure({ PHASEO_OAUTH_PRIVATE_JWK: JSON.stringify(spacedKey) });
		const token = await issueMcpUpstreamToken(input);
		expect(decodeJWT(token.access_token)?.header).toMatchObject({ kid: " rsa-1 " });
		expect((await validateLocalAccessToken(token.access_token)).valid).toBe(true);
		expect((await getLocalJwks()).keys.map((key) => key.kid)).toEqual([" rsa-1 "]);
	});

	it("rejects tokens signed by a key removed from the JWKS", async () => {
		configure({ PHASEO_OAUTH_PRIVATE_JWKS: JSON.stringify([rsaKey, ecKey]), PHASEO_OAUTH_ACTIVE_KID: "rsa-1" });
		const retiredToken = await issueMcpUpstreamToken(input);

		configure({ PHASEO_OAUTH_PRIVATE_JWKS: JSON.stringify([ecKey]), PHASEO_OAUTH_ACTIVE_KID: "ec-1" });
		const retiredResult = await validateLocalAccessToken(retiredToken.access_token);
		expect(retiredResult.valid).toBe(false);
		expect(retiredResult.error).toBe("Public key not found in JWKS");
	});

	it("round-trips a non-ASCII kid", async () => {
		const unicodeKey = await generateRsaKey("clé-1");
		configure({ PHASEO_OAUTH_PRIVATE_JWK: JSON.stringify(unicodeKey) });
		const token = await issueMcpUpstreamToken(input);
		expect(decodeJWT(token.access_token)?.header).toMatchObject({ alg: "RS256", kid: "clé-1" });
		expect((await validateLocalAccessToken(token.access_token)).valid).toBe(true);
	});

	it("does not leak private key material in malformed JSON errors", async () => {
		const secretFragment = "super-secret-fragment";
		for (const [binding, value] of [
			["PHASEO_OAUTH_PRIVATE_JWKS", `[{"kty":"RSA","d":"${secretFragment}"`],
			["PHASEO_OAUTH_PRIVATE_JWK", `{"kty":"RSA","d":"${secretFragment}"`],
		] as const) {
			configure({ [binding]: value });
			const error = await issueMcpUpstreamToken(input).catch((caught: unknown) => caught);
			expect(error).toBeInstanceOf(Error);
			expect((error as Error).message).toBe(`${binding} must be valid JSON`);
			expect((error as Error).message).not.toContain(secretFragment);
		}
	});

	it("fails loudly on misconfigured key sets", async () => {
		configure({ PHASEO_OAUTH_PRIVATE_JWKS: JSON.stringify([rsaKey, { ...rsaKey, kid: "rsa-1" }]) });
		await expect(issueMcpUpstreamToken(input)).rejects.toThrow("Duplicate kid");
		expect(() => getConfiguredSigningAlgorithms()).toThrow("Duplicate kid");

		configure({ PHASEO_OAUTH_PRIVATE_JWKS: JSON.stringify([{ ...rsaKey, alg: "ML-DSA-44" }]) });
		await expect(issueMcpUpstreamToken(input)).rejects.toThrow('Unsupported JWS algorithm "ML-DSA-44"');

		configure({ PHASEO_OAUTH_PRIVATE_JWKS: JSON.stringify([rsaKey]), PHASEO_OAUTH_ACTIVE_KID: "missing" });
		await expect(issueMcpUpstreamToken(input)).rejects.toThrow("does not match any configured OAuth signing key");
		expect(() => getConfiguredSigningAlgorithms()).toThrow("does not match any configured OAuth signing key");

		configure({ PHASEO_OAUTH_PRIVATE_JWKS: JSON.stringify([rsaKey, ecKey]), PHASEO_OAUTH_ACTIVE_KID: " ec-1 " });
		await expect(issueMcpUpstreamToken(input)).rejects.toThrow("does not match any configured OAuth signing key");

		configure({ PHASEO_OAUTH_PRIVATE_JWKS: JSON.stringify([{ ...rsaKey, key_ops: "sign" }]) });
		await expect(issueMcpUpstreamToken(input)).rejects.toThrow("JWK key_ops does not allow signing with RS256");

		configure({ PHASEO_OAUTH_PRIVATE_JWKS: JSON.stringify([{ ...rsaKey, key_ops: ["verify"] }]) });
		await expect(issueMcpUpstreamToken(input)).rejects.toThrow("JWK key_ops does not allow signing with RS256");
	});
});
