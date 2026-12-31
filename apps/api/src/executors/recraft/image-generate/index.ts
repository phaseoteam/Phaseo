import type { IRImageGenerationRequest, IRImageGenerationResponse } from "@core/ir";
import { unsupportedImageOption, unsupportedTextToImageControl } from "@executors/_shared/image-results";
import { fetchUpstream } from "@executors/_shared/timing/upstream";
import type { ProviderExecutor } from "@executors/types";
import { resolveProviderKey } from "@providers/keys";

// https://www.recraft.ai/docs/api-reference/agents
const sizes = new Set(["1024x1024", "1536x768", "768x1536", "1280x832", "832x1280", "1216x896",
	"896x1216", "1152x896", "896x1152", "832x1344", "1280x896", "896x1280", "1344x768", "768x1344"]);

export const executor: ProviderExecutor = async args => {
	const ir = args.ir as IRImageGenerationRequest;
	const model = args.providerModelSlug;
	const n = ir.n ?? 1;
	const size = ir.size ?? "1024x1024";
	const format = ir.responseFormat ?? "url";
	const unsupported = unsupportedImageOption({ ...ir, outputFormat: ir.outputFormat === "webp" ? undefined : ir.outputFormat })
		?? (model !== "recraftv4_1_flash_v2" ? "model" : ir.image ? "image" : !sizes.has(size) ? "size"
			: !Number.isInteger(n) || n < 1 || n > 6 ? "n" : ir.rawRequest?.aspect_ratio != null ? "aspect_ratio" : unsupportedTextToImageControl(ir));
	const bill = { cost_cents: 0, currency: "USD" };
	if (unsupported) return {
		kind: "completed", localClientError: true, bill,
		upstream: Response.json({ error: { message: "Unsupported Recraft Flash V2 option: " + unsupported } }, { status: 400 }),
	};
	const key = resolveProviderKey({ ...args, forceGatewayKey: args.meta.forceGatewayKey }, () => undefined);
	const common = { keySource: key.source, byokKeyId: key.byokId, bill };
	let upstream: Response;
	try {
		upstream = await fetchUpstream(args, "https://external.api.recraft.ai/v1/images/generations", {
			method: "POST", redirect: "manual",
			headers: { Authorization: "Bearer " + key.key, "Content-Type": "application/json" },
			body: JSON.stringify({ model, prompt: ir.prompt, n, size, response_format: format,
				image_format: ir.outputFormat ?? "png", random_seed: ir.rawRequest?.seed, zdr: true }),
		});
	} catch {
		// The provider may have charged for the image before the connection failed.
		return {
			kind: "completed", terminal: true, ...common,
			upstream: Response.json({ error: {
				type: "upstream_error", message: "Recraft submission outcome is uncertain. Do not automatically resubmit.",
			} }, { status: 502 }),
		};
	}
	if (!upstream.ok) return { kind: "completed", upstream, ...common };
	const result = await upstream.clone().json<{ data?: Array<{ url?: string; b64_json?: string }> }>().catch(() => null);
	const data = result?.data;
	if (!Array.isArray(data) || !data.length || data.some(item => format === "url"
		? typeof item?.url !== "string" || !item.url.startsWith("https://")
		: typeof item?.b64_json !== "string" || !item.b64_json)) {
		return { kind: "completed", terminal: true, ...common,
			upstream: Response.json({ error: { message: "Recraft returned invalid image data." } }, { status: 502 }) };
	}
	const usage = { output_image: data.length, requests: 1 };
	const response: IRImageGenerationResponse = {
		id: args.requestId, created: Math.floor(Date.now() / 1000), model: ir.model, provider: args.providerId,
		outputFormat: ir.outputFormat ?? "png", size,
		data: data.map(item => format === "url" ? { url: item.url } : { b64Json: item.b64_json }),
	};
	return { kind: "completed", upstream, ...common, ir: response, bill: { ...bill, usage, finish_reason: "stop" } };
};
