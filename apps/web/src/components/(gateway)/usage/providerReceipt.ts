// Reads the provider receipt check the gateway records on a request
// (detail_metadata.provider_receipt, written for EmpirioLabs responses).

export type ProviderReceiptView = {
	/** Key under SettingsUI.inferenceReceipt for the row's value. */
	valueKey:
		| "verified"
		| "notSigned"
		| "notChecked"
		| "failed"
		| "failedResponse"
		| "failedRequest"
		| "failedSignature"
		| "failedKey";
	tone: "default" | "critical" | "muted";
	keyId: string | null;
	/** Signing time as an ISO string, when the receipt carried one. */
	signedAt: string | null;
};

const FAILURE_KEYS: Record<string, ProviderReceiptView["valueKey"]> = {
	response_hash_mismatch: "failedResponse",
	request_hash_mismatch: "failedRequest",
	bad_signature: "failedSignature",
	unknown_key: "failedKey",
};

export function readProviderReceipt(detailMetadata: unknown): ProviderReceiptView | null {
	if (!detailMetadata || typeof detailMetadata !== "object" || Array.isArray(detailMetadata)) return null;
	const raw = (detailMetadata as Record<string, unknown>).provider_receipt;
	if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
	const receipt = raw as Record<string, unknown>;
	const keyId = typeof receipt.signing_key_id === "string" && receipt.signing_key_id ? receipt.signing_key_id : null;
	const signedDate = typeof receipt.issued_at === "number" && Number.isFinite(receipt.issued_at)
		? new Date(receipt.issued_at * 1000)
		: null;
	const signedAt = signedDate && !Number.isNaN(signedDate.getTime()) ? signedDate.toISOString() : null;
	switch (receipt.status) {
		case "verified":
			return { valueKey: "verified", tone: "default", keyId, signedAt };
		case "invalid":
			// The key id and time on a receipt that failed are unverified claims, so they aren't shown.
			return {
				valueKey: (typeof receipt.reason === "string" && FAILURE_KEYS[receipt.reason]) || "failed",
				tone: "critical",
				keyId: null,
				signedAt: null,
			};
		case "missing":
			return { valueKey: "notSigned", tone: "muted", keyId: null, signedAt: null };
		case "unchecked":
			return { valueKey: "notChecked", tone: "muted", keyId: null, signedAt: null };
		default:
			return null;
	}
}
