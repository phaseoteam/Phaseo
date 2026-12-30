import { afterEach, beforeEach, expect, it } from "vitest";
import { resolveProviderExecutor } from "@executors/index";
import { decodeNonTextRequest, encodeNonTextResponse } from "@pipeline/surfaces/non-text";
import { buildImagePricingRequestOptions } from "@core/image-request-options";
import { installFetchMock, jsonResponse } from "../../../../tests/helpers/mock-fetch";
import { setupRuntimeFromEnv, teardownTestRuntime } from "../../../../tests/helpers/runtime";

beforeEach(() => setupRuntimeFromEnv({ VENICE_API_KEY: "test-key", ALIBABA_CLOUD_API_KEY: "test-key" }));
afterEach(teardownTestRuntime);
const model = "qwen/qwen-image-3.5";
function run(body: Record<string, unknown>, providerId = "venice") {
	const edit = !!body.image;
	const endpoint = edit ? "images.edits" : "images.generations";
	const capability = edit ? "image.edit" : "image.generate";
	const providerModelSlug = providerId === "alibaba-cloud" ? "qwen-image-3.5" : edit ? "qwen-image-3-5-edit" : "qwen-image-3-5";
	return resolveProviderExecutor(providerId, capability)!({
		ir: decodeNonTextRequest(endpoint, { model, prompt: "a tree", ...body }),
		endpoint, capability, providerId, providerModelSlug, requestId: "test", workspaceId: "test", byokMeta: [], meta: {},
	});
}

it.each([
	["generate", { seed: 0 }, { seed: 0, model: "qwen-image-3-5", format: "png", return_binary: true }],
	["edit", { image: new Blob(["image"], { type: "image/png" }) }, { model: "qwen-image-3-5-edit", image: "aW1hZ2U=", output_format: "png" }],
	["multi-edit", { image: ["https://example.org/a.png", "https://example.org/b.png"] }, { modelId: "qwen-image-3-5-edit", images: ["https://example.org/a.png", "https://example.org/b.png"] }],
] as const)("maps Venice %s and encodes the binary image", async (action, input, expected) => {
	const mock = installFetchMock([{ match: url => url === "https://api.venice.ai/api/v1/image/" + action,
		response: new Response("png", { headers: { "Content-Type": "image/png" } }) }]);
	try {
		const result = await run({ ...input, background: "transparent", resolution: "2K" });
		expect(mock.calls[0].bodyJson).toMatchObject({ ...expected, resolution: "2K", transparent_background: true });
		expect(result.bill.usage).toMatchObject({ output_image: 1, requests: 1 });
		if (action !== "generate") expect(result.bill.usage?.input_image).toBe(action === "edit" ? 1 : 2);
		if (result.kind !== "completed" || !result.ir) throw Error("missing image");
		const encoded = encodeNonTextResponse(action === "generate" ? "images.generations" : "images.edits", result.ir as any, "test");
		if (action !== "generate") expect(encoded.usage.input_image).toBe(result.bill.usage?.input_image);
		expect(encoded.data).toEqual([{ b64_json: "cG5n" }]);
	} finally { mock.restore(); }
});

it("submits ten Alibaba references, pins the default size and counts all images", async () => {
	const mock = installFetchMock([{ match: url => url.endsWith("/multimodal-generation/generation"),
		response: jsonResponse({ output: { choices: [{ message: { content: [{ image: "https://example.org/image.png" }] } }] } }) }]);
	try {
		const result = await run({ image: Array(10).fill("https://example.org/a.png"), background: "transparent", n: 2 }, "alibaba-cloud");
		expect(mock.calls[0].bodyJson.parameters).toEqual({ size: "1024*1024", force_rgba: true, n: 2 });
		expect(result.bill.usage).toMatchObject({ input_image: 10, output_image: 1 });
	} finally { mock.restore(); }
});

it.each([{ seed: 1000000000 }, { image: "a", seed: 1 }, { response_format: "url" }, { n: 2 }, { size: "4K" }, { size: "1K", resolution: "2K" }, { image: Array(11).fill("a") }, { mask: "mask" }])("rejects unsupported Venice options before fetch", async body => {
	const mock = installFetchMock([]);
	try {
		expect((await run(body)).upstream.status).toBe(400);
		expect(mock.calls).toHaveLength(0);
	} finally { mock.restore(); }
});

it.each([[429, 429], [200, 502]])("does not bill JSON responses with status %i", async (status, expected) => {
	const mock = installFetchMock([{ match: () => true, response: Response.json({}, { status }) }]);
	try {
		const result = await run({});
		expect(result.upstream.status).toBe(expected);
		expect(result.bill.usage).toBeUndefined();
	} finally { mock.restore(); }
});

it.each([[undefined, "1k"], ["1500x1500", "1k"], ["1501x1500", "2k"], ["2K", "2k"]])("prices size %s", (size, resolution) => {
	expect(buildImagePricingRequestOptions({ model, size })).toMatchObject({ image_params: { resolution } });
});
