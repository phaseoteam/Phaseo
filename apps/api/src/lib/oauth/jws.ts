/**
 * JWS algorithm and JWK helpers shared by OAuth signing and verification.
 *
 * Algorithms are resolved from trusted key metadata, never from the token
 * header alone. Adding a future algorithm (for example ML-DSA once Workers
 * Web Crypto exposes it) is one entry in ALGORITHMS.
 */

export type JwsAlg =
	| "RS256"
	| "RS384"
	| "RS512"
	| "PS256"
	| "PS384"
	| "PS512"
	| "ES256"
	| "ES384"
	| "ES512";

/** Workers' JsonWebKey type omits kid, which JWKS keys carry. */
export type Jwk = JsonWebKey & { kid?: string };

type JwsAlgorithmSpec = {
	kty: "RSA" | "EC";
	crv?: string;
	importParams: RsaHashedImportParams | EcKeyImportParams;
	signParams: AlgorithmIdentifier | RsaPssParams | EcdsaParams;
	verifyParams: AlgorithmIdentifier | RsaPssParams | EcdsaParams;
};

const ALGORITHMS: Record<JwsAlg, JwsAlgorithmSpec> = {
	RS256: {
		kty: "RSA",
		importParams: { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
		signParams: { name: "RSASSA-PKCS1-v1_5" },
		verifyParams: { name: "RSASSA-PKCS1-v1_5" },
	},
	RS384: {
		kty: "RSA",
		importParams: { name: "RSASSA-PKCS1-v1_5", hash: "SHA-384" },
		signParams: { name: "RSASSA-PKCS1-v1_5" },
		verifyParams: { name: "RSASSA-PKCS1-v1_5" },
	},
	RS512: {
		kty: "RSA",
		importParams: { name: "RSASSA-PKCS1-v1_5", hash: "SHA-512" },
		signParams: { name: "RSASSA-PKCS1-v1_5" },
		verifyParams: { name: "RSASSA-PKCS1-v1_5" },
	},
	PS256: {
		kty: "RSA",
		importParams: { name: "RSA-PSS", hash: "SHA-256" },
		signParams: { name: "RSA-PSS", saltLength: 32 },
		verifyParams: { name: "RSA-PSS", saltLength: 32 },
	},
	PS384: {
		kty: "RSA",
		importParams: { name: "RSA-PSS", hash: "SHA-384" },
		signParams: { name: "RSA-PSS", saltLength: 48 },
		verifyParams: { name: "RSA-PSS", saltLength: 48 },
	},
	PS512: {
		kty: "RSA",
		importParams: { name: "RSA-PSS", hash: "SHA-512" },
		signParams: { name: "RSA-PSS", saltLength: 64 },
		verifyParams: { name: "RSA-PSS", saltLength: 64 },
	},
	ES256: {
		kty: "EC",
		crv: "P-256",
		importParams: { name: "ECDSA", namedCurve: "P-256" },
		signParams: { name: "ECDSA", hash: "SHA-256" },
		verifyParams: { name: "ECDSA", hash: "SHA-256" },
	},
	ES384: {
		kty: "EC",
		crv: "P-384",
		importParams: { name: "ECDSA", namedCurve: "P-384" },
		signParams: { name: "ECDSA", hash: "SHA-384" },
		verifyParams: { name: "ECDSA", hash: "SHA-384" },
	},
	ES512: {
		kty: "EC",
		crv: "P-521",
		importParams: { name: "ECDSA", namedCurve: "P-521" },
		signParams: { name: "ECDSA", hash: "SHA-512" },
		verifyParams: { name: "ECDSA", hash: "SHA-512" },
	},
};

const CURVE_ALGORITHMS: Record<string, JwsAlg> = {
	"P-256": "ES256",
	"P-384": "ES384",
	"P-521": "ES512",
};

export function isJwsAlg(value: unknown): value is JwsAlg {
	return typeof value === "string" && Object.hasOwn(ALGORITHMS, value);
}

/**
 * Resolve the algorithm a JWK is allowed to use. A JWK with an explicit alg
 * must name a supported algorithm; otherwise RSA defaults to RS256 for
 * compatibility with existing single-key configs and EC is derived from crv.
 */
export function resolveJwkAlg(jwk: Jwk): JwsAlg | null {
	if (typeof jwk.alg === "string" && jwk.alg.length > 0) {
		return isJwsAlg(jwk.alg) ? jwk.alg : null;
	}
	if (jwk.kty === "RSA") return "RS256";
	if (jwk.kty === "EC" && typeof jwk.crv === "string") {
		return CURVE_ALGORITHMS[jwk.crv] ?? null;
	}
	return null;
}

function jwkMatchesAlg(jwk: Jwk, alg: JwsAlg): boolean {
	const spec = ALGORITHMS[alg];
	if (jwk.kty !== spec.kty) return false;
	if (spec.crv !== undefined && jwk.crv !== spec.crv) return false;
	if (jwk.alg !== undefined && jwk.alg !== alg) return false;
	if (jwk.use !== undefined && jwk.use !== "sig") return false;
	return true;
}

function jwkAllowsUsage(jwk: Jwk, usage: "sign" | "verify"): boolean {
	if (jwk.key_ops === undefined) return true;
	if (!Array.isArray(jwk.key_ops) || jwk.key_ops.some((op) => typeof op !== "string")) return false;
	return jwk.key_ops.includes(usage);
}

/** Build a public JWK from a public or private JWK without copying private members. */
export function toPublicJwk(jwk: Jwk, alg: JwsAlg): Jwk {
	if (!jwkMatchesAlg(jwk, alg)) {
		throw new Error(`JWK key type or curve does not match ${alg}`);
	}
	const publicJwk: Jwk = {
		kty: jwk.kty,
		alg,
		use: "sig",
		key_ops: ["verify"],
	};
	if (typeof jwk.kid === "string" && jwk.kid.length > 0) publicJwk.kid = jwk.kid;
	if (jwk.kty === "RSA") {
		if (!jwk.n || !jwk.e) throw new Error("RSA JWK is missing n or e");
		publicJwk.n = jwk.n;
		publicJwk.e = jwk.e;
	} else if (jwk.kty === "EC") {
		if (!jwk.crv || !jwk.x || !jwk.y) throw new Error("EC JWK is missing crv, x or y");
		publicJwk.crv = jwk.crv;
		publicJwk.x = jwk.x;
		publicJwk.y = jwk.y;
	}
	return publicJwk;
}

export async function importSigningKey(jwk: Jwk, alg: JwsAlg): Promise<CryptoKey> {
	if (!jwkMatchesAlg(jwk, alg)) {
		throw new Error(`JWK key type or curve does not match ${alg}`);
	}
	if (!jwkAllowsUsage(jwk, "sign")) {
		throw new Error(`JWK key_ops does not allow signing with ${alg}`);
	}
	if (typeof jwk.d !== "string" || jwk.d.length === 0) {
		throw new Error("Private JWK is missing d");
	}
	const spec = ALGORITHMS[alg];
	const privateJwk: Jwk = { ...jwk, alg, use: "sig", key_ops: ["sign"] };
	return crypto.subtle.importKey("jwk", privateJwk, spec.importParams, false, ["sign"]);
}

export async function importVerificationKey(jwk: Jwk, alg: JwsAlg): Promise<CryptoKey> {
	if (!jwkMatchesAlg(jwk, alg)) {
		throw new Error(`JWK key type or curve does not match ${alg}`);
	}
	if (!jwkAllowsUsage(jwk, "verify")) {
		throw new Error(`JWK key_ops does not allow verification with ${alg}`);
	}
	const spec = ALGORITHMS[alg];
	return crypto.subtle.importKey("jwk", toPublicJwk(jwk, alg), spec.importParams, false, ["verify"]);
}

export async function signJws(
	signingInput: string,
	privateKey: CryptoKey,
	alg: JwsAlg,
): Promise<Uint8Array<ArrayBuffer>> {
	const spec = ALGORITHMS[alg];
	const signature = await crypto.subtle.sign(spec.signParams, privateKey, new TextEncoder().encode(signingInput));
	return new Uint8Array(signature);
}

export async function verifyJws(
	signingInput: string,
	signature: Uint8Array<ArrayBuffer>,
	publicKey: CryptoKey,
	alg: JwsAlg,
): Promise<boolean> {
	const spec = ALGORITHMS[alg];
	return crypto.subtle.verify(spec.verifyParams, publicKey, signature, new TextEncoder().encode(signingInput));
}
