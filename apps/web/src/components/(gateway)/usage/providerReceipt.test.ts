import { describe, expect, it } from "vitest";
import { readProviderReceipt } from "./providerReceipt";

describe("readProviderReceipt", () => {
	it("maps each recorded outcome to the row's text and tone", () => {
		expect(readProviderReceipt({ provider_receipt: { status: "verified", signing_key_id: "35e175bcb43aadf4", issued_at: 1796122976 } }))
			.toEqual({ valueKey: "verified", tone: "default", keyId: "35e175bcb43aadf4", signedAt: "2026-12-01T11:02:56.000Z" });
		expect(readProviderReceipt({ provider_receipt: { status: "invalid", reason: "request_hash_mismatch" } })?.valueKey).toBe("failedRequest");
		expect(readProviderReceipt({ provider_receipt: { status: "invalid", reason: "something_new" } })).toMatchObject({ valueKey: "failed", tone: "critical" });
		expect(readProviderReceipt({ provider_receipt: { status: "invalid", reason: "key_id_mismatch" } })?.valueKey).toBe("failed");
		expect(readProviderReceipt({ provider_receipt: { status: "invalid", reason: "bad_signature", signing_key_id: "35e175bcb43aadf4", issued_at: 1796122976 } }))
			.toMatchObject({ valueKey: "failedSignature", keyId: null, signedAt: null });
		expect(readProviderReceipt({ provider_receipt: { status: "verified", issued_at: 1e15 } })?.signedAt).toBeNull();
		expect(readProviderReceipt({ provider_receipt: { status: "missing" } })).toMatchObject({ valueKey: "notSigned", tone: "muted" });
		expect(readProviderReceipt({ provider_receipt: { status: "unchecked", reason: "body_not_read" } })).toMatchObject({ valueKey: "notChecked", tone: "muted" });
	});

	it("shows nothing for requests without a check", () => {
		expect(readProviderReceipt(null)).toBeNull();
		expect(readProviderReceipt({ labels: [] })).toBeNull();
		expect(readProviderReceipt({ provider_receipt: { status: "pending" } })).toBeNull();
	});
});
