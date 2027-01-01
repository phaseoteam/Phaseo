import { getBindings } from "@/runtime/env";
import type { IRDecisionsRequest } from "@core/ir";
import { DecisionImageSchema } from "@core/schemas";
import type { ExecutorExecuteArgs, ExecutorResult, ProviderExecutor } from "@executors/types";
import { completeSystemOne } from "@executors/_shared/decisions/systemone";
import { fetchUpstream } from "@executors/_shared/timing/upstream";
import { resolveProviderKey } from "@providers/keys";
import { upstreamTestHeaders } from "@providers/shared/testing";

const UNSUPPORTED_FIELDS = [
	"stream", "tools", "tool_choice", "service_tier", "safety_identifier",
	"temperature", "top_p", "max_tokens", "max_output_tokens", "max_completion_tokens", "reasoning", "reasoning_effort",
];

function invalid(args: ExecutorExecuteArgs, message: string): ExecutorResult {
	return {
		kind: "completed", terminal: true, localClientError: true,
		upstream: Response.json({ error: "unsupported_decision_request", message, request_id: args.requestId }, { status: 400 }),
		bill: { cost_cents: 0, currency: "USD" },
	};
}

export const executor: ProviderExecutor = async args => {
	const ir = args.ir as IRDecisionsRequest;
	const model = args.providerModelSlug?.trim();
	if (model !== "drex-max-v2" && model !== "drex-max-v2.5") return invalid(args, "Nace requires a pinned Drex Max model.");
	if (ir.audio?.length || ir.videos?.length || (ir.providerOptions && Object.keys(ir.providerOptions).length) ||
		ir.decisionContext?.safety_identifier != null || UNSUPPORTED_FIELDS.some(field => ir.rawRequest?.[field] != null)) {
		return invalid(args, "Drex Max supports text and inline images, without generation controls or provider options.");
	}
	const entries = Object.entries(ir.questions);
	if (!entries.length || entries.length > 512 || entries.some(([id]) => !id.trim())) return invalid(args, "Drex Max requires 1–512 named questions.");
	for (const [, question] of entries) {
		if (!["noul", "choice", "score"].includes(question.type) || question.multiple === true) {
			return invalid(args, "Drex Max supports predicate, choice and score questions.");
		}
		if (question.type === "choice" || question.type === "score") {
			const count = Object.keys(question.criteria ?? {}).length;
			if (count < 1 || count > 255) return invalid(args, "Drex Max accepts 1–255 choices or score levels.");
		}
	}
	const images = ir.images ?? [];
	if (images.length > 8 || images.some(image => !DecisionImageSchema.safeParse(image).success)) {
		return invalid(args, "Drex Max accepts up to eight inline PNG, JPEG or WebP images.");
	}
	for (const image of images) {
		const data = typeof image === "string" ? image.slice(image.indexOf(",") + 1) : image.base64;
		if (data.length > 4 * 1024 * 1024) return invalid(args, "Drex Max accepts at most 4 MiB of serialized state, questions and images.");
		try { atob(data); } catch { return invalid(args, "Image data must be valid base64."); }
	}
	const nativeInput = ir.decisionContext?.input;
	let state = ir.state;
	if (Array.isArray(nativeInput)) {
		let imageIndex = 0;
		state = nativeInput.map(message => ({
			role: message.role,
			content: typeof message.content === "string" ? message.content : message.content.map(part => {
				if (part.type === "input_text") return part.text;
				if (part.type === "input_image") return `Image ${++imageIndex}`;
				return "";
			}).join("\n"),
		}));
		if (nativeInput.some(message => typeof message.content !== "string" &&
			message.content.some(part => part.type === "input_image" && part.detail != null))) {
			return invalid(args, "Drex Max does not support image detail settings.");
		}
	}
	const payload = {
		state, questions: ir.questions,
		...(images.length ? { images: images.map(image => typeof image === "string" ? image : `data:${image.content_type};base64,${image.base64}`) } : {}),
	};
	if (new TextEncoder().encode(JSON.stringify(payload)).byteLength > 4 * 1024 * 1024) {
		return invalid(args, "Drex Max accepts at most 4 MiB of serialized state, questions and images.");
	}
	const body = JSON.stringify({ model, ...payload });
	const key = resolveProviderKey({ providerId: args.providerId, byokMeta: args.byokMeta, forceGatewayKey: args.meta.forceGatewayKey }, () => model === "drex-max-v2.5" ? getBindings().NACE_API_KEY : undefined);
	const response = await fetchUpstream(args, "https://console.nace.ai/v1/systemone", {
		method: "POST",
		headers: { Authorization: `Bearer ${key.key}`, "Content-Type": "application/json", ...upstreamTestHeaders(args.meta) },
		body,
	});
	return completeSystemOne(args, response, key, args.meta.returnUpstreamRequest || args.meta.echoUpstreamRequest ? body : undefined,
		payload => payload && typeof payload === "object" && "model" in payload && payload.model === model ? payload : null);
};
