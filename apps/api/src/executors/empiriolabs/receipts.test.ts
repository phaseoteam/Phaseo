import { beforeEach, describe, expect, it, vi } from "vitest";
import {
	canonicalJson,
	resetReceiptKeyCacheForTests,
	settleProviderReceipt,
	splitReceipt,
	tapEmpirioLabsReceipt,
	verifyEmpirioLabsReceipt,
} from "./receipts";

const encoder = new TextEncoder();

function b64url(bytes: Uint8Array): string {
	return btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

async function sha256Hex(bytes: Uint8Array | string): Promise<string> {
	const data = typeof bytes === "string" ? encoder.encode(bytes) : bytes;
	return Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", data)), (b) => b.toString(16).padStart(2, "0")).join("");
}

async function makeSigner() {
	const pair = await crypto.subtle.generateKey({ name: "Ed25519" }, true, ["sign", "verify"]) as CryptoKeyPair;
	const raw = new Uint8Array(await crypto.subtle.exportKey("raw", pair.publicKey));
	const keyId = (await sha256Hex(raw)).slice(0, 16);
	const keys = { keys: [{ key_id: keyId, algorithm: "Ed25519", public_key: b64url(raw), status: "current" }] };
	const fetchImpl = vi.fn(async () => Response.json(keys)) as unknown as typeof fetch;
	const sign = async (requestBody: string, covered: string, overrides: Record<string, unknown> = {}) => {
		const unsigned = {
			version: 1,
			issuer: "api.empiriolabs.ai",
			key_id: keyId,
			served_by: "empiriolabs-native",
			model: "qwen3-5-9b",
			issued_at: 1796118366,
			request_sha256: await sha256Hex(requestBody),
			response_sha256: await sha256Hex(covered),
			...overrides,
		};
		const signature = new Uint8Array(await crypto.subtle.sign({ name: "Ed25519" }, pair.privateKey, encoder.encode(canonicalJson(unsigned))));
		return { ...unsigned, signature: b64url(signature) };
	};
	return { fetchImpl, sign, keyId };
}

const request = JSON.stringify({ model: "qwen3-5-9b", messages: [{ role: "user", content: "hi" }], stream: false });
const jsonBody = '{"id":"chatcmpl-1","choices":[{"message":{"role":"assistant","content":"héllo"}}]}';
const sseBody = 'data: {"choices":[{"delta":{"content":"hi"}}]}\n\ndata: [DONE]\n\n';

function withJsonReceipt(receipt: unknown): string {
	return `${jsonBody.slice(0, -1)},"receipt":${JSON.stringify(receipt)}}\n`;
}

describe("EmpirioLabs receipts", () => {
	beforeEach(() => resetReceiptKeyCacheForTests());

	it("canonicalises like Python json.dumps(sort_keys, compact, ensure_ascii=False)", () => {
		expect(canonicalJson({ b: 1, a: { d: [1, "é"], c: null } })).toBe('{"a":{"c":null,"d":[1,"é"]},"b":1}');
	});

	it("verifies a JSON receipt over the body without its receipt member", async () => {
		const { fetchImpl, sign, keyId } = await makeSigner();
		const receipt = await sign(request, jsonBody);
		const result = await verifyEmpirioLabsReceipt({ requestBody: request, responseBody: encoder.encode(withJsonReceipt(receipt)), fetchImpl });
		expect(result).toMatchObject({ status: "verified", reason: null, transport: "json", signing_key_id: keyId, model: "qwen3-5-9b" });
	});

	it("verifies a stream receipt sent as the final SSE comment", async () => {
		const { fetchImpl, sign } = await makeSigner();
		const receipt = await sign(request, sseBody);
		const body = `${sseBody}: receipt ${JSON.stringify(receipt)}\n\n`;
		const result = await verifyEmpirioLabsReceipt({ requestBody: request, responseBody: encoder.encode(body), fetchImpl });
		expect(result).toMatchObject({ status: "verified", transport: "sse" });
	});

	it("verifies a raw-byte receipt from the X-Receipt header", async () => {
		const { fetchImpl, sign } = await makeSigner();
		const receipt = await sign(request, "WEBVTT\n\n00:00.000 --> 00:01.000\nhi\n");
		const result = await verifyEmpirioLabsReceipt({
			requestBody: request,
			responseBody: encoder.encode("WEBVTT\n\n00:00.000 --> 00:01.000\nhi\n"),
			headerReceipt: JSON.stringify(receipt),
			fetchImpl,
		});
		expect(result).toMatchObject({ status: "verified", transport: "header" });
	});

	it("rejects a changed response, a changed request and a forged field", async () => {
		const { fetchImpl, sign } = await makeSigner();
		const receipt = await sign(request, jsonBody);
		const tamperedBody = withJsonReceipt(receipt).replace("héllo", "hello");
		expect(await verifyEmpirioLabsReceipt({ requestBody: request, responseBody: encoder.encode(tamperedBody), fetchImpl }))
			.toMatchObject({ status: "invalid", reason: "response_hash_mismatch" });
		expect(await verifyEmpirioLabsReceipt({ requestBody: request.replace("hi", "ho"), responseBody: encoder.encode(withJsonReceipt(receipt)), fetchImpl }))
			.toMatchObject({ status: "invalid", reason: "request_hash_mismatch" });
		const forged = { ...receipt, model: "a-bigger-model" };
		expect(await verifyEmpirioLabsReceipt({ requestBody: request, responseBody: encoder.encode(withJsonReceipt(forged)), fetchImpl }))
			.toMatchObject({ status: "invalid", reason: "bad_signature" });
	});

	it("rejects receipts from another issuer or an unknown key", async () => {
		const { fetchImpl, sign } = await makeSigner();
		const thirdParty = await sign(request, jsonBody, { served_by: "someone-else" });
		expect(await verifyEmpirioLabsReceipt({ requestBody: request, responseBody: encoder.encode(withJsonReceipt(thirdParty)), fetchImpl }))
			.toMatchObject({ status: "invalid", reason: "wrong_issuer" });
		const unknown = await sign(request, jsonBody, { key_id: "0000000000000000" });
		expect(await verifyEmpirioLabsReceipt({ requestBody: request, responseBody: encoder.encode(withJsonReceipt(unknown)), fetchImpl }))
			.toMatchObject({ status: "invalid", reason: "unknown_key" });
	});

	it("records responses without a receipt (third-party models) as missing", async () => {
		const { fetchImpl } = await makeSigner();
		expect(await verifyEmpirioLabsReceipt({ requestBody: request, responseBody: encoder.encode(jsonBody), fetchImpl }))
			.toMatchObject({ status: "missing", reason: "no_receipt", transport: "json" });
		expect(await verifyEmpirioLabsReceipt({ requestBody: request, responseBody: encoder.encode(sseBody), fetchImpl }))
			.toMatchObject({ status: "missing", reason: "no_receipt", transport: "sse" });
	});

	it("does not mistake a receipt-like string inside content for the receipt", () => {
		const body = encoder.encode('{"content":"x,\\"receipt\\":{}"}');
		expect(splitReceipt(body, null)).toMatchObject({ ok: false, reason: "no_receipt" });
	});

	it("passes the body through byte for byte and settles the check when it has been read", async () => {
		const { fetchImpl, sign } = await makeSigner();
		const receipt = await sign(request, sseBody);
		const body = `${sseBody}: receipt ${JSON.stringify(receipt)}\n\n`;
		const bytes = encoder.encode(body);
		const upstream = new Response(new ReadableStream({
			start(controller) {
				controller.enqueue(bytes.slice(0, 7));
				controller.enqueue(bytes.slice(7));
				controller.close();
			},
		}), { status: 200, headers: { "content-type": "text/event-stream", "x-request-id": "req_1" } });
		const onResult = vi.fn();
		const tapped = tapEmpirioLabsReceipt(upstream, request, { fetchImpl, onResult });
		expect(tapped.response.headers.get("x-request-id")).toBe("req_1");
		expect(await tapped.response.text()).toBe(body);
		expect(await tapped.receipt).toMatchObject({ status: "verified", transport: "sse" });
		expect(onResult).toHaveBeenCalledWith(expect.objectContaining({ status: "verified" }));
	});

	it("falls back to the pinned key when the key list can't be fetched", async () => {
		const failing = vi.fn(async () => new Response("down", { status: 503 })) as unknown as typeof fetch;
		const { sign } = await makeSigner();
		const receipt = await sign(request, jsonBody, { key_id: "35e175bcb43aadf4" });
		// Signed by a test key, so the pinned production key must reject it rather than skip the check.
		expect(await verifyEmpirioLabsReceipt({ requestBody: request, responseBody: encoder.encode(withJsonReceipt(receipt)), fetchImpl: failing }))
			.toMatchObject({ status: "invalid", reason: "bad_signature" });
	});

	it("treats a loaded key list as authoritative over the pinned key", async () => {
		const { sign } = await makeSigner();
		const receipt = await sign(request, jsonBody, { key_id: "35e175bcb43aadf4" });
		const revoked = vi.fn(async () => Response.json({ keys: [{ key_id: "35e175bcb43aadf4", public_key: "l6bcd71A2fgjZ5K6byqN8CTPmeYcqup2gC3IuAxUYfk", status: "revoked" }] })) as unknown as typeof fetch;
		expect(await verifyEmpirioLabsReceipt({ requestBody: request, responseBody: encoder.encode(withJsonReceipt(receipt)), fetchImpl: revoked }))
			.toMatchObject({ status: "invalid", reason: "unknown_key" });
	});

	it("does not call a key unknown when only a stale list is available", async () => {
		const { fetchImpl, sign } = await makeSigner();
		const first = await sign(request, jsonBody);
		await verifyEmpirioLabsReceipt({ requestBody: request, responseBody: encoder.encode(withJsonReceipt(first)), fetchImpl });
		vi.useFakeTimers({ now: Date.now() + 2 * 60 * 60 * 1000 });
		try {
			const rotated = await sign(request, jsonBody, { key_id: "1111111111111111" });
			const failing = vi.fn(async () => new Response("down", { status: 503 })) as unknown as typeof fetch;
			expect(await verifyEmpirioLabsReceipt({ requestBody: request, responseBody: encoder.encode(withJsonReceipt(rotated)), fetchImpl: failing }))
				.toMatchObject({ status: "unchecked", reason: "key_list_unavailable" });
		} finally {
			vi.useRealTimers();
		}
	});

	it("records an unreachable key list as unchecked, not as a forged receipt", async () => {
		const { sign } = await makeSigner();
		const receipt = await sign(request, jsonBody);
		const failing = vi.fn(async () => new Response("down", { status: 503 })) as unknown as typeof fetch;
		expect(await verifyEmpirioLabsReceipt({ requestBody: request, responseBody: encoder.encode(withJsonReceipt(receipt)), fetchImpl: failing }))
			.toMatchObject({ status: "unchecked", reason: "key_list_unavailable" });
	});

	it("shares one key fetch between concurrent checks and backs off after a miss", async () => {
		const { fetchImpl, sign } = await makeSigner();
		const receipt = await sign(request, jsonBody);
		const body = encoder.encode(withJsonReceipt(receipt));
		const results = await Promise.all(Array.from({ length: 5 }, () => verifyEmpirioLabsReceipt({ requestBody: request, responseBody: body, fetchImpl })));
		expect(results.every((r) => r.status === "verified")).toBe(true);
		const unknown = await sign(request, jsonBody, { key_id: "0000000000000000" });
		await verifyEmpirioLabsReceipt({ requestBody: request, responseBody: encoder.encode(withJsonReceipt(unknown)), fetchImpl });
		await verifyEmpirioLabsReceipt({ requestBody: request, responseBody: encoder.encode(withJsonReceipt(unknown)), fetchImpl });
		expect(fetchImpl).toHaveBeenCalledTimes(1);
	});

	it("handles a body split into very many chunks without breaking the stream", async () => {
		const { fetchImpl, sign } = await makeSigner();
		const comments = Array.from({ length: 150_000 }, (_, i) => `: ${i % 10}\n`).join("");
		const frames = comments + "\n" + sseBody;
		const receipt = await sign(request, frames);
		const bytes = encoder.encode(`${frames}: receipt ${JSON.stringify(receipt)}\n\n`);
		// Keep the high chunk count without making the stream queue all 150,000 at once.
		let offset = 0;
		const upstream = new Response(new ReadableStream({
			pull(controller) {
				if (offset < comments.length) {
					controller.enqueue(bytes.subarray(offset, offset + 4));
					offset += 4;
				} else {
					controller.enqueue(bytes.subarray(offset));
					controller.close();
				}
			},
		}));
		const tapped = tapEmpirioLabsReceipt(upstream, request, { fetchImpl });
		expect(Buffer.from(await tapped.response.arrayBuffer()).equals(bytes)).toBe(true);
		expect(await tapped.receipt).toMatchObject({ status: "verified", transport: "sse" });
	});

	it("does not hold up the request log for a check that never settles", async () => {
		await expect(settleProviderReceipt(new Promise(() => {}), 10)).resolves.toMatchObject({ status: "unchecked", reason: "check_timed_out" });
		await expect(settleProviderReceipt(undefined)).resolves.toBeNull();
	});
});
