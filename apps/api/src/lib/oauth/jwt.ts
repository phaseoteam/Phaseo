/**
 * JWT Validation Utilities
 *
 * Provides functions for validating OAuth JWT access tokens in the API gateway.
 * Uses Web Crypto API for signature verification (compatible with Cloudflare Workers).
 *
 * Flow:
 * 1. Decode JWT header to get key ID (kid)
 * 2. Fetch JWKS (with caching) to get public key
 * 3. Verify JWT signature using public key
 * 4. Validate standard claims (exp, iat, iss, aud)
 * 5. Extract custom claims (user_id, workspace_id, client_id)
 */

import { importVerificationKey, isJwsAlg, resolveJwkAlg, verifyJws, type Jwk, type JwsAlg } from "./jws";

export interface JWTClaims {
	// Standard claims
	iss: string; // Issuer (Supabase project URL)
	sub: string; // Subject (user ID)
	aud: string | string[]; // Audience
	exp: number; // Expiration time
	iat: number; // Issued at
	jti?: string; // JWT ID

	// Custom claims
	user_id: string;
	workspace_id: string;
	client_id: string;
	scope?: string;

	// Email (from OIDC)
	email?: string;
	email_verified?: boolean;
}

export interface JWTValidationResult {
	valid: boolean;
	claims?: JWTClaims;
	error?: string;
}

function decodeJsonSegment(segment: string): any {
	const normalized = segment.replace(/-/g, "+").replace(/_/g, "/");
	const padded = normalized.padEnd(Math.ceil(normalized.length / 4) * 4, "=");
	const bytes = Uint8Array.from(atob(padded), (char) => char.charCodeAt(0));
	return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
}

/**
 * Decode JWT without verification (for extracting header/payload)
 */
export function decodeJWT(token: string): {
	header: any;
	payload: any;
	signature: string;
} | null {
	try {
		const parts = token.split(".");
		if (parts.length !== 3) {
			return null;
		}

		const [headerB64, payloadB64, signature] = parts;

		// Signing encodes JSON as UTF-8, so decode bytes as UTF-8 rather than
		// treating atob's Latin-1 string as the JSON text.
		const header = decodeJsonSegment(headerB64);
		const payload = decodeJsonSegment(payloadB64);

		return { header, payload, signature };
	} catch {
		return null;
	}
}

/**
 * Check if a string looks like a JWT (3 dot-separated parts)
 */
export function isJWT(token: string): boolean {
	return token.split(".").length === 3;
}

/**
 * Validate JWT claims (exp, iat, iss, aud)
 */
export function validateClaims(
	claims: any,
	expectedIssuer: string,
	expectedAudience?: string
): { valid: boolean; error?: string } {
	const now = Math.floor(Date.now() / 1000);

	// Check expiration
	if (!claims.exp || typeof claims.exp !== "number") {
		return { valid: false, error: "Missing or invalid exp claim" };
	}
	if (claims.exp <= now) {
		return { valid: false, error: "Token has expired" };
	}

	// Check issued at
	if (!claims.iat || typeof claims.iat !== "number") {
		return { valid: false, error: "Missing or invalid iat claim" };
	}
	if (claims.iat > now + 60) {
		// Allow 60s clock skew
		return { valid: false, error: "Token issued in the future" };
	}

	// Check issuer
	if (!claims.iss || claims.iss !== expectedIssuer) {
		return { valid: false, error: "Invalid issuer" };
	}

	// Check audience (optional)
	if (expectedAudience) {
		const audiences = Array.isArray(claims.aud) ? claims.aud : [claims.aud];
		if (!audiences.includes(expectedAudience)) {
			return { valid: false, error: "Invalid audience" };
		}
	}

	// Check required custom claims
	if (!claims.user_id || typeof claims.user_id !== "string") {
		return { valid: false, error: "Missing user_id claim" };
	}
	if (!claims.workspace_id || typeof claims.workspace_id !== "string") {
		return { valid: false, error: "Missing workspace_id claim" };
	}
	if (!claims.client_id || typeof claims.client_id !== "string") {
		return { valid: false, error: "Missing client_id claim" };
	}

	return { valid: true };
}

/**
 * Verify JWT signature using JWKS public key
 *
 * Note: This is a simplified implementation. In production, use a proper
 * JWT library like jose that handles all edge cases.
 */
export async function verifyJWTSignature(
	token: string,
	publicKey: CryptoKey,
	alg: JwsAlg = "RS256",
): Promise<boolean> {
	try {
		const parts = token.split(".");
		if (parts.length !== 3) {
			return false;
		}

		const [headerB64, payloadB64, signatureB64] = parts;

		// Decode signature from URL-safe base64
		const signature: Uint8Array<ArrayBuffer> = Uint8Array.from(
			atob(signatureB64.replace(/-/g, "+").replace(/_/g, "/")),
			(c) => c.charCodeAt(0)
		);

		return await verifyJws(`${headerB64}.${payloadB64}`, signature, publicKey, alg);
	} catch (error) {
		console.error("Error verifying JWT signature:", error);
		return false;
	}
}

/**
 * Import public key from JWK. The algorithm comes from the trusted JWK metadata
 * (or is inferred from its key type and curve), never from the token header.
 */
export async function importPublicKey(jwk: Jwk, alg?: JwsAlg): Promise<CryptoKey> {
	const resolved = alg ?? resolveJwkAlg(jwk);
	if (!resolved || !isJwsAlg(resolved)) {
		throw new Error("Unsupported JWK algorithm");
	}
	return await importVerificationKey(jwk, resolved);
}

/**
 * Validate OAuth JWT token
 *
 * This is the main entry point for token validation in the API gateway.
 */
export async function validateOAuthToken(
	token: string,
	jwks: Jwk[],
	expectedIssuer: string,
	expectedAudience?: string
): Promise<JWTValidationResult> {
	// Decode JWT to get header and payload
	const decoded = decodeJWT(token);
	if (!decoded) {
		return { valid: false, error: "Invalid JWT format" };
	}

	const { header, payload } = decoded;

	if (header.crit !== undefined) {
		return { valid: false, error: "Unsupported JWT critical header" };
	}

	const alg = header.alg;
	if (!isJwsAlg(alg)) {
		return { valid: false, error: "Unsupported JWT algorithm" };
	}

	// Get key ID from header
	const kid = header.kid;
	if (typeof kid !== "string" || kid.length === 0) {
		return { valid: false, error: "Missing kid in JWT header" };
	}

	// Find matching public key in JWKS
	const jwk = jwks.find((key) => key.kid === kid);
	if (!jwk) {
		return { valid: false, error: "Public key not found in JWKS" };
	}

	// The JWK's own metadata must agree with the token header; never let a
	// token select an algorithm the key was not published for.
	const jwkAlg = resolveJwkAlg(jwk);
	if (!jwkAlg || jwkAlg !== alg) {
		return { valid: false, error: "JWT algorithm does not match signing key" };
	}

	// Import public key
	let publicKey: CryptoKey;
	try {
		publicKey = await importPublicKey(jwk, alg);
	} catch (error) {
		return { valid: false, error: "Failed to import public key" };
	}

	// Verify signature
	const signatureValid = await verifyJWTSignature(token, publicKey, alg);
	if (!signatureValid) {
		return { valid: false, error: "Invalid signature" };
	}

	// Validate claims
	const claimsValidation = validateClaims(payload, expectedIssuer, expectedAudience);
	if (!claimsValidation.valid) {
		return { valid: false, error: claimsValidation.error };
	}

	return {
		valid: true,
		claims: payload as JWTClaims,
	};
}
