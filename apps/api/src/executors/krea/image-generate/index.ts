import type { IRImageGenerationRequest, IRImageGenerationResponse } from "@core/ir";
import { imageResultData, unsupportedImageOption, unsupportedTextToImageControl } from "@executors/_shared/image-results";
import { fetchUpstream } from "@executors/_shared/timing/upstream";
import type { ExecutorResult, ProviderExecutor } from "@executors/types";
import { resolveProviderKey } from "@providers/keys";

// https://www.krea.ai/docs/developers/krea-2/overview
const variants = new Map([["krea-2-medium-turbo", "medium-turbo"], ["krea-2-medium", "medium"], ["krea-2-large", "large"]]);
const ratios = new Set(["1:1", "4:3", "3:2", "16:9", "2.35:1", "4:5", "3:4", "2:3", "9:16"]);

export const executor: ProviderExecutor = async args => {
	const ir = args.ir as IRImageGenerationRequest;
	const variant = variants.get(args.providerModelSlug ?? "");
	const ratio = ir.rawRequest?.aspect_ratio ?? "1:1";
	const unsupported = unsupportedImageOption(ir) ?? (!variant ? "model" : ir.image ? "image"
		: (ir.n ?? 1) !== 1 ? "n" : ir.outputFormat ? "output_format" : !ratios.has(ratio) ? "aspect_ratio"
		: ir.size && !(ir.size === "1024x1024" && ratio === "1:1") ? "size"
		: unsupportedTextToImageControl(ir));
	const bill = { cost_cents: 0, currency: "USD" };
	if (unsupported) return {
		kind: "completed", localClientError: true, bill,
		upstream: Response.json({ error: { message: "Unsupported Krea text-to-image option: " + unsupported } }, { status: 400 }),
	};
	const key = resolveProviderKey({ ...args, forceGatewayKey: args.meta.forceGatewayKey }, () => undefined);
	const headers = { Authorization: "Bearer " + key.key };
	const common = { keySource: key.source, byokKeyId: key.byokId, bill };
	let submission: Response;
	try {
		submission = await fetchUpstream(args, "https://api.krea.ai/generate/image/krea/krea-2/" + variant, {
			method: "POST", redirect: "manual", headers: { ...headers, "Content-Type": "application/json" },
			body: JSON.stringify({ prompt: ir.prompt, aspect_ratio: ratio, resolution: "1K", seed: ir.rawRequest?.seed }),
		});
	} catch {
		// The provider may have charged for the image before the connection failed.
		return {
			kind: "completed", terminal: true, ...common,
			upstream: Response.json({ error: {
				type: "upstream_error", message: "Krea submission outcome is uncertain. Do not automatically resubmit.",
			} }, { status: 502 }),
		};
	}
	if (!submission.ok) return { kind: "completed", upstream: submission, ...common };

	// A successful submission can incur charges even when polling fails. Never replay it.
	const jobId = (await submission.json<{ job_id?: string }>().catch(() => null))?.job_id;
	const failure = (message: string, status = 502): ExecutorResult => ({
		kind: "completed", ...common, terminal: true,
		upstream: Response.json({ error: { message }, job_id: jobId }, { status }),
	});
	if (typeof jobId !== "string" || !/^[\w-]+$/.test(jobId)) return failure("Krea returned an invalid job ID.");
	const deadline = Date.now() + 90_000;
	try {
		while (Date.now() < deadline) {
			const upstream = await fetchUpstream(args, "https://api.krea.ai/jobs/" + jobId,
				{ headers, redirect: "manual", signal: AbortSignal.timeout(Math.max(1, deadline - Date.now())) }, "poll");
			if (!upstream.ok) return { kind: "completed", ...common, terminal: true, upstream };
			const job = await upstream.clone().json<{ status: string; result?: { urls?: string[] } }>();
			if (job.status === "failed" || job.status === "cancelled") return failure("Krea job " + job.status);
			if (job.status === "completed") {
				const urls = job.result?.urls;
				if (!Array.isArray(urls) || !urls.length || urls.some(url => typeof url !== "string" || !url.startsWith("https://"))) {
					return failure("Krea returned no usable image.");
				}
				const response: IRImageGenerationResponse = {
					id: args.requestId, nativeId: jobId, created: Math.floor(Date.now() / 1000), model: ir.model,
					provider: args.providerId, data: await imageResultData(urls, ir.responseFormat, args.upstreamTiming),
				};
				const usage = { output_image: urls.length, requests: 1 };
				return { kind: "completed", upstream, ...common, ir: response, bill: { ...bill, usage, finish_reason: "stop" } };
			}
			await new Promise(resolve => setTimeout(resolve, 1500));
		}
	} catch {
		return failure("Could not retrieve the submitted Krea job.");
	}
	return failure("The submitted Krea job is still pending.", 504);
};
