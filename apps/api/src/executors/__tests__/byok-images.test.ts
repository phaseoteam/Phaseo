import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { decodeNonTextRequest } from "@pipeline/surfaces/non-text";
import { resolveProviderExecutor } from "@executors/index";
import type { ExecutorExecuteArgs } from "@executors/types";
import { installFetchMock, jsonResponse } from "../../../tests/helpers/mock-fetch";
import { setupRuntimeFromEnv, teardownTestRuntime } from "../../../tests/helpers/runtime";

beforeEach(() => setupRuntimeFromEnv({ OPENAI_API_KEY: "unrelated" }));
afterEach(teardownTestRuntime);

const krea = "https://api.krea.ai/generate/image/krea/krea-2/medium-turbo";
const poll = "https://api.krea.ai/jobs/test-123";
const recraft = "https://external.api.recraft.ai/v1/images/generations";
const url = "https://example.org/image.png";

function generate(providerId: string, options = {}, withKey = true) {
	const providerModelSlug = providerId === "krea" ? "krea-2-medium-turbo" : "recraftv4_1_flash_v2";
	return resolveProviderExecutor(providerId, "image.generate")!({
		providerId, providerModelSlug, endpoint: "images.generations", requestId: "test", workspaceId: "test",
		ir: decodeNonTextRequest("images.generations", { model: "canonical", prompt: "Mountains", ...options }), meta: {}, pricingCard: {},
		byokMeta: withKey ? [{ id: "workspace", providerId, key: "byok", alwaysUse: true }] : [],
	} as unknown as ExecutorExecuteArgs);
}

describe.each(["krea", "recraft"])("%s image BYOK", provider => {
	it("rejects submission redirects without forwarding the workspace key", async () => {
		const endpoint = provider === "krea" ? krea : recraft;
		const mock = installFetchMock([{
			match: (u, init) => u === endpoint && init?.redirect === "manual",
			response: Response.redirect("https://other.invalid/submit", 307),
		}]);
		try {
			expect((await generate(provider)).upstream.status).toBe(307);
			expect(mock.calls.map(call => call.url)).toEqual([endpoint]);
		} finally { mock.restore(); }
	});

	it("prevents replay when the submission response is lost", async () => {
		const mock = installFetchMock([{
			match: u => u === (provider === "krea" ? krea : recraft),
			response: () => { throw new TypeError("connection lost"); },
		}]);
		try {
			const result = await generate(provider);
			expect(result).toMatchObject({
				kind: "completed", terminal: true, upstream: { status: 502 },
				keySource: "byok", byokKeyId: "workspace",
			});
			expect(mock.calls.map(call => call.method)).toEqual(["POST"]);
		} finally { mock.restore(); }
	});

	it("requires a workspace key and rejects edits before sending a request", async () => {
		await expect(generate(provider, {}, false)).rejects.toThrow(provider + "_key_missing");
		expect((await generate(provider, { image: url })).upstream.status).toBe(400);
		expect(resolveProviderExecutor(provider, "image.edit")).toBeNull();
	});
});

it.each([
	["recraft", { aspect_ratio: "16:9" }],
	["recraft", { width: 1536, height: 768 }],
	["krea", { resolution: "2K" }],
	["krea", { size: "1024x1024", aspect_ratio: "16:9" }],
] as const)("rejects unsupported %s dimensions without billing", async (provider, options) => {
	const mock = installFetchMock([]);
	try {
		const result = await generate(provider, options);
		expect(result).toMatchObject({ localClientError: true, upstream: { status: 400 } });
		expect(mock.calls).toHaveLength(0);
	} finally { mock.restore(); }
});

it("submits once and polls the Krea job with the workspace key", async () => {
	const mock = installFetchMock([
		{ match: u => u === krea, response: jsonResponse({ job_id: "test-123" }) },
		{ match: u => u === poll, response: jsonResponse({ status: "completed", result: { urls: [url] } }) },
	]);
	try {
		const result = await generate("krea");
		expect(mock.calls.map(c => c.headers.Authorization)).toEqual(["Bearer byok", "Bearer byok"]);
		expect(mock.calls[0].bodyJson).toEqual({ prompt: "Mountains", aspect_ratio: "1:1", resolution: "1K" });
		expect(result).toMatchObject({ keySource: "byok", byokKeyId: "workspace", ir: { nativeId: "test-123", data: [{ url }] },
			bill: { usage: { output_image: 1 } } });
	} finally { mock.restore(); }
});

it.each([307, 503])("prevents replay when Krea polling returns %i", async status => {
	const mock = installFetchMock([
		{ match: u => u === krea, response: jsonResponse({ job_id: "test-123" }) },
		{ match: (u, init) => u === poll && init?.redirect === "manual",
			response: status === 307 ? Response.redirect("https://other.invalid/job", 307) : new Response(null, { status }) },
	]);
	try {
		expect(await generate("krea")).toMatchObject({ terminal: true, upstream: { status } });
		expect(mock.calls.map(call => call.url)).toEqual([krea, poll]);
	} finally { mock.restore(); }
});

it("requests Recraft input privacy and counts the returned base64 images", async () => {
	const mock = installFetchMock([{ match: u => u === recraft, response: jsonResponse({ data: [{ b64_json: "AQID" }] }) }]);
	try {
		const result = await generate("recraft", { response_format: "b64_json", n: 2 });
		expect(mock.calls[0].headers.Authorization).toBe("Bearer byok");
		expect(mock.calls[0].bodyJson).toMatchObject({ model: "recraftv4_1_flash_v2", n: 2, zdr: true, response_format: "b64_json" });
		expect(result).toMatchObject({ keySource: "byok", byokKeyId: "workspace", ir: { data: [{ b64Json: "AQID" }] },
			bill: { usage: { output_image: 1 } } });
	} finally { mock.restore(); }
});
