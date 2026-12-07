// Purpose: SubQ Snap on SubQ's native System One decisions endpoint.
// Why: Snap answers typed noul, choice and score questions with probabilities and no output
// tokens (https://docs.subq.ai/endpoints/decisions-api/).
// How: Checks SubQ's documented request limits locally, posts state, questions and images as
// {mediaType, base64} to /v1/systemone, validates answers and usage through the shared System One
// path, and rewrites SubQ's {detail: {error_type, message}} errors into the usual error shape.

import type { IRDecisionQuestion, IRDecisionsRequest } from "@core/ir";
import type { ExecutorExecuteArgs, ExecutorResult, ProviderExecutor } from "@executors/types";
import { BodyLimitExceededError, readStreamTextWithLimit } from "@core/bounded-stream";
import { completeSystemOne } from "@executors/_shared/decisions/systemone";
import { fetchUpstream } from "@executors/_shared/timing/upstream";
import { openAICompatHeaders, openAICompatUrl, resolveOpenAICompatKey } from "@providers/openai-compatible/config";
import { upstreamTestHeaders } from "@providers/shared/testing";

const MiB = 1024 * 1024;
const MAX_QUESTIONS = 256;
const MAX_CHOICE_OPTIONS = 2_500;
const MAX_IMAGES = 16;
const MAX_IMAGE_BYTES = 4 * MiB;
const MAX_TOTAL_IMAGE_BYTES = 8 * MiB;
const MAX_BODY_BYTES = 13 * MiB;
const MEDIA_TYPES = new Set(["image/png", "image/jpeg", "image/webp"]);
const BASE64 = /^[A-Za-z0-9+/]+={0,2}$/;
const DATA_URL = /^data:(image\/[a-z]+);base64,(.*)$/is;
const GENERATION_CONTROLS = ["temperature", "top_p", "max_tokens", "max_output_tokens", "max_completion_tokens", "reasoning", "reasoning_effort", "tools", "tool_choice"];

type SubQImage = { mediaType: string; base64: string };

function invalid(args: ExecutorExecuteArgs, message: string): ExecutorResult {
	return {
		kind: "completed", terminal: true, localClientError: true,
		upstream: Response.json({ error: "unsupported_decision_request", message, request_id: args.requestId }, { status: 400 }),
		bill: { cost_cents: 0, currency: "USD" },
	};
}

function decodedBytes(base64: string): number {
	const padding = base64.endsWith("==") ? 2 : base64.endsWith("=") ? 1 : 0;
	return Math.floor((base64.length * 3) / 4) - padding;
}

// SubQ takes single-line base64 with no data: prefix, PNG, JPEG or WebP: at most 16 images,
// 4 MiB decoded each and 8 MiB decoded in all. Remote URLs are not accepted.
function subqImages(ir: IRDecisionsRequest): SubQImage[] | string {
	const images = ir.images ?? [];
	if (images.length > MAX_IMAGES) return `SubQ Snap accepts at most ${MAX_IMAGES} images.`;
	const out: SubQImage[] = [];
	let total = 0;
	for (const image of images) {
		const match = typeof image === "string" ? DATA_URL.exec(image) : null;
		const mediaType = (typeof image === "string" ? match?.[1] : image.content_type)?.toLowerCase();
		const base64 = typeof image === "string" ? match?.[2] : image.base64;
		if (!mediaType || base64 === undefined || !MEDIA_TYPES.has(mediaType)) {
			return "SubQ Snap images must be PNG, JPEG or WebP base64 data; remote image URLs are not accepted.";
		}
		if (!BASE64.test(base64)) return "SubQ Snap images must be single-line base64 data.";
		const bytes = decodedBytes(base64);
		if (bytes > MAX_IMAGE_BYTES) return "SubQ Snap accepts images up to 4 MiB each.";
		total += bytes;
		if (total > MAX_TOTAL_IMAGE_BYTES) return "SubQ Snap accepts up to 8 MiB of images per request.";
		out.push({ mediaType, base64 });
	}
	return out;
}

function questionProblem(question: IRDecisionQuestion): string | null {
	const criteria = question.criteria;
	if (question.type === "noul") {
		if (criteria === undefined || criteria === null) return null;
		return !Array.isArray(criteria) && Object.keys(criteria).every(key => key === "true" || key === "false")
			? null : "SubQ Snap noul criteria take only true and false.";
	}
	if (question.type === "choice") {
		const count = criteria && !Array.isArray(criteria) ? Object.keys(criteria).length : 0;
		return count >= 2 && count <= MAX_CHOICE_OPTIONS && question.multiple !== true
			? null : `SubQ Snap choice questions need 2 to ${MAX_CHOICE_OPTIONS} named options and answer with one choice.`;
	}
	if (question.type === "score") {
		return Array.isArray(criteria) && criteria.length >= 2 && criteria.length <= 10
			? null : "SubQ Snap score questions need an ordered list of 2 to 10 levels.";
	}
	return "SubQ Snap supports noul, choice and score questions.";
}

// SubQ errors are {detail: {error_type, message}}; the gateway reads {error: {type, message}}.
async function normalizeError(upstream: Response): Promise<Response> {
	let text: string;
	try {
		text = await readStreamTextWithLimit(upstream.body, 64 * 1024, "subquadratic_error_too_large");
	} catch (error) {
		if (!(error instanceof BodyLimitExceededError)) throw error;
		text = "";
	}
	let payload: unknown;
	try { payload = JSON.parse(text); } catch { payload = null; }
	const detail = (payload as { detail?: unknown } | null)?.detail;
	const headers = new Headers(upstream.headers);
	headers.delete("content-length");
	headers.delete("content-encoding");
	if (!detail || typeof detail !== "object" || Array.isArray(detail)) {
		return new Response(text, { status: upstream.status, statusText: upstream.statusText, headers });
	}
	const { error_type: type, message } = detail as { error_type?: unknown; message?: unknown };
	headers.set("content-type", "application/json");
	return new Response(JSON.stringify({
		error: {
			...(typeof type === "string" ? { type, code: type } : {}),
			...(typeof message === "string" ? { message } : {}),
		},
	}), { status: upstream.status, statusText: upstream.statusText, headers });
}

export const executor: ProviderExecutor = async args => {
	const ir = args.ir as IRDecisionsRequest;
	const raw = ir.rawRequest;
	const model = args.providerModelSlug?.trim() || "subq-snap-1.3";
	if (ir.audio?.length || ir.videos?.length) return invalid(args, "SubQ Snap accepts text, JSON and image state only; audio and video are not supported.");
	if (raw?.stream === true || GENERATION_CONTROLS.some(name => raw?.[name] != null) ||
		(ir.providerOptions && Object.keys(ir.providerOptions).length > 0)) {
		return invalid(args, "SubQ Snap does not support streaming, tools, generation controls, or provider options.");
	}
	const questions = Object.values(ir.questions);
	if (questions.length < 1 || questions.length > MAX_QUESTIONS) return invalid(args, `SubQ Snap takes 1 to ${MAX_QUESTIONS} questions.`);
	for (const question of questions) {
		const problem = questionProblem(question);
		if (problem) return invalid(args, problem);
	}
	const images = subqImages(ir);
	if (typeof images === "string") return invalid(args, images);

	const body = JSON.stringify({ model, state: ir.state, questions: ir.questions, ...(images.length ? { images } : {}) });
	if (new TextEncoder().encode(body).byteLength > MAX_BODY_BYTES) return invalid(args, "SubQ Snap request bodies must be at most 13 MiB.");
	const keyInfo = resolveOpenAICompatKey({ ...args, forceGatewayKey: args.meta.forceGatewayKey });
	const upstream = await fetchUpstream(args, openAICompatUrl(args.providerId, "/systemone"), {
		method: "POST",
		headers: openAICompatHeaders(args.providerId, keyInfo.key, upstreamTestHeaders(args.meta)),
		body,
	});
	return completeSystemOne(args, upstream.ok ? upstream : await normalizeError(upstream), keyInfo,
		args.meta.returnUpstreamRequest || args.meta.echoUpstreamRequest ? body : undefined);
};
