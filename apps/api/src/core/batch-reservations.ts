import { resolveCapabilityFromEndpoint } from "@/lib/config/capabilityToEndpoints";
import {
	resolveBatchPricingModelCandidates,
	resolveBatchPricingProviderCandidates,
} from "@core/batch-model-aliases";
import { reserveWalletCredits } from "@core/wallet-reservations";
import { computeBill } from "@pipeline/pricing/engine";
import { loadPriceCard } from "@pipeline/pricing/loader";
import { BYOK_SERVICE_FEE_RATE } from "@pipeline/pricing/byok-fee";
import { normalizeBatchEndpoint } from "@core/batch-endpoints";

export const BATCH_RESERVATION_PREFIX = "batch_hold:";
export const BATCH_RESERVATION_MARGIN_BPS = 1_000;
export const BATCH_RESERVATION_ESTIMATE_STRATEGY = "utf8_input_upper_bound_v1";
const BATCH_REQUEST_TOKEN_OVERHEAD = 16;

export type BatchReservationRequest = {
	body: unknown;
	model?: string | null;
	endpoint?: string | null;
	method?: string | null;
};

export type BatchReservationEstimate = {
	strategy: typeof BATCH_RESERVATION_ESTIMATE_STRATEGY;
	requestCount: number;
	inputTokenUpperBound: number;
	outputTokenUpperBound: number;
	marginBps: number;
};

function text(value: unknown): string | null {
	return typeof value === "string" && value.trim() ? value.trim() : null;
}

function endpointCapability(endpoint: string | null | undefined): string[] {
	const path = normalizeBatchEndpoint(endpoint).replace(/^\/v1(?=\/|$)/i, "");
	return [...new Set([resolveCapabilityFromEndpoint(path), "text.generate", "batch"])];
}

const TEXT_BATCH_ENDPOINTS: Record<string, ReadonlySet<string>> = {
	openai: new Set(["/v1/responses", "/v1/chat/completions"]),
	"x-ai": new Set(["/v1/responses"]),
	anthropic: new Set(["/v1/messages"]),
	"google-ai-studio": new Set(["/v1/generatecontent"]),
	"google-vertex": new Set(["/v1/generatecontent"]),
	mistral: new Set(["/v1/chat/completions"]),
	together: new Set(["/v1/chat/completions"]),
	"alibaba-cloud": new Set(["/v1/chat/completions", "/v1/embeddings"]),
	groq: new Set(["/v1/chat/completions"]),
	ovhcloud: new Set(["/v1/chat/completions", "/v1/responses", "/v1/embeddings"]),
	moonshotai: new Set(["/v1/chat/completions"]),
	xiaomi: new Set(["/v1/chat/completions", "/v1/responses"]),
	parasail: new Set(["/v1/chat/completions", "/v1/embeddings"]),
};

const UNBOUNDED_BATCH_KEYS = new Set([
	"audio",
	"cache_control",
	"cachecontrol",
	"image",
	"image_url",
	"input_audio",
	"input_image",
	"input_video",
	"modalities",
	"tools",
	"video",
	"web_search_options",
]);

function containsUnboundedCostDimension(value: unknown): boolean {
	if (!value || typeof value !== "object") return false;
	if (Array.isArray(value)) return value.some(containsUnboundedCostDimension);
	for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
		if (UNBOUNDED_BATCH_KEYS.has(key.toLowerCase())) return true;
		if (containsUnboundedCostDimension(entry)) return true;
	}
	return false;
}

function textLength(value: unknown): number {
	if (typeof value === "string") return value.length;
	if (typeof value === "number" || typeof value === "boolean") return String(value).length;
	if (!value) return 0;
	if (Array.isArray(value)) return value.reduce((sum, entry) => sum + textLength(entry), 0);
	if (typeof value !== "object") return 0;
	return Object.entries(value as Record<string, unknown>).reduce((sum, [key, entry]) => {
		if (key === "metadata") return sum;
		return sum + textLength(entry);
	}, 0);
}

export function estimateInputQuadTokens(body: Record<string, unknown>): number {
	const source = Array.isArray(body.messages)
		? body.messages
		: typeof body.input === "string" || Array.isArray(body.input)
			? body.input
			: Array.isArray(body.contents)
				? body.contents
				: typeof body.prompt === "string"
					? body.prompt
					: body;
	return Math.max(1, Math.ceil(textLength(source) / 4));
}

export function estimateInputTokenUpperBound(body: Record<string, unknown>, replacer?: (key: string, value: unknown) => unknown): number {
	let serialized: string;
	try {
		serialized = JSON.stringify(body, replacer);
	} catch {
		throw new Error("batch_reservation_body_not_serializable");
	}
	const utf8Bytes = new TextEncoder().encode(serialized).byteLength;
	return Math.max(1, utf8Bytes + BATCH_REQUEST_TOKEN_OVERHEAD);
}

function validatePriceableTextRequest(providerId: string, request: BatchReservationRequest, body: Record<string, unknown>): void {
	if ((text(request.method) ?? "POST").toUpperCase() !== "POST") throw new Error("batch_method_not_supported");
	const allowed = TEXT_BATCH_ENDPOINTS[providerId];
	if (!allowed || !allowed.has(normalizeBatchEndpoint(request.endpoint))) throw new Error("batch_endpoint_not_supported");
	if (containsUnboundedCostDimension(body)) throw new Error("batch_unbounded_cost_dimension_not_supported");
}

function maximumOutputTokens(body: Record<string, unknown>): number {
	const candidates = [
		body.max_output_tokens,
		body.max_tokens,
		(body.generationConfig as any)?.maxOutputTokens,
		(body.generation_config as any)?.max_output_tokens,
	];
	for (const value of candidates) {
		const parsed = Number(value);
		if (Number.isFinite(parsed) && parsed > 0 && parsed <= 1_000_000) return Math.ceil(parsed);
	}
	throw new Error("batch_max_output_tokens_required");
}

// OpenAI allows n up to 128; Gemini candidateCount up to 8.
const MAX_BATCH_OUTPUT_COUNT = 128;

// Each requested choice/candidate is billed as its own output, so the output bound is per choice.
export function batchOutputCount(body: Record<string, unknown>): number {
	const candidates = [
		body.n,
		body.best_of,
		(body.generationConfig as any)?.candidateCount,
		(body.generationConfig as any)?.candidate_count,
		(body.generation_config as any)?.candidate_count,
		(body.generation_config as any)?.candidateCount,
	];
	let count = 1;
	for (const value of candidates) {
		if (value == null) continue;
		// Only a number or an integer string: Number() would read true as 1 and [2] as 2.
		if (typeof value !== "number" && !(typeof value === "string" && /^\d+$/.test(value.trim()))) {
			throw new Error("batch_output_count_invalid");
		}
		const parsed = Number(value);
		if (!Number.isInteger(parsed) || parsed < 1 || parsed > MAX_BATCH_OUTPUT_COUNT) throw new Error("batch_output_count_invalid");
		count = Math.max(count, parsed);
	}
	return count;
}

function withOvhcloudBatchDiscount(providerId: string, card: Awaited<ReturnType<typeof loadPriceCard>>) {
	if (providerId !== "ovhcloud" || !card || !Array.isArray((card as any).rules)) return card;
	return {
		...(card as any),
		rules: (card as any).rules.map((rule: any) => {
			const plan = String(rule?.pricing_plan ?? "standard").toLowerCase();
			if (plan !== "standard") return rule;
			const price = Number(rule?.price_per_unit ?? 0);
			return {
				...rule,
				pricing_plan: "batch",
				price_per_unit: Number.isFinite(price) ? price / 2 : rule?.price_per_unit,
				note: rule?.note ?? "OVHcloud Batch API 50% discount",
			};
		}),
	};
}

async function quotedRequestCost(providerId: string, request: BatchReservationRequest): Promise<{
	reservedNanos: number;
	inputTokenUpperBound: number;
	outputTokenUpperBound: number;
}> {
	if (!request.body || typeof request.body !== "object" || Array.isArray(request.body)) throw new Error("invalid_batch_reservation_body");
	const body = request.body as Record<string, unknown>;
	validatePriceableTextRequest(providerId, request, body);
	const model = text(request.model) ?? text(body.model);
	if (!model) throw new Error("missing_batch_reservation_model");
	let card: Awaited<ReturnType<typeof loadPriceCard>> | null = null;
	for (const capability of endpointCapability(request.endpoint)) {
		for (const pricingProvider of resolveBatchPricingProviderCandidates(providerId)) {
			for (const candidate of resolveBatchPricingModelCandidates(providerId, model)) {
				card = await loadPriceCard(pricingProvider, candidate, capability);
				if (card) break;
			}
			if (card) break;
		}
		if (card) break;
	}
	if (!card) throw new Error("batch_reservation_price_card_missing");
	card = withOvhcloudBatchDiscount(providerId, card);
	const inputTokensUpperBound = estimateInputTokenUpperBound(body);
	const outputTokensUpperBound = normalizeBatchEndpoint(request.endpoint) === "/v1/embeddings"
		? 0
		: maximumOutputTokens(body) * batchOutputCount(body);
	const priced = computeBill({
		input_tokens: inputTokensUpperBound,
		output_tokens: outputTokensUpperBound,
		input_text_tokens: inputTokensUpperBound,
		output_text_tokens: outputTokensUpperBound,
		total_tokens: inputTokensUpperBound + outputTokensUpperBound,
	}, card, { pricing_plan: "batch", service_tier: "batch" }, "batch");
	const estimatedNanos = Math.max(0, Math.ceil(Number((priced as any)?.pricing?.total_nanos ?? 0) || 0));
	return {
		reservedNanos: Math.ceil((estimatedNanos * (10_000 + BATCH_RESERVATION_MARGIN_BPS)) / 10_000),
		inputTokenUpperBound: inputTokensUpperBound,
		outputTokenUpperBound: outputTokensUpperBound,
	};
}

export async function reserveBatchCredits(args: {
	workspaceId: string;
	apiKeyId: string;
	requestId: string;
	providerId: string;
	isByok?: boolean;
	requests: BatchReservationRequest[];
}): Promise<{
	reservationId: string;
	reservedNanos: number;
	status: string;
	held: boolean;
	estimate: BatchReservationEstimate;
}> {
	if (args.requests.length === 0) throw new Error("batch_reservation_requests_required");
	if (args.requests.length > (args.providerId === "ovhcloud" ? 50_000 : 10_000)) throw new Error("batch_request_limit_exceeded");
	let reservedNanos = 0;
	let inputTokenUpperBound = 0;
	let outputTokenUpperBound = 0;
	for (const request of args.requests) {
		const quote = await quotedRequestCost(args.providerId, request);
		reservedNanos += quote.reservedNanos;
		inputTokenUpperBound += quote.inputTokenUpperBound;
		outputTokenUpperBound += quote.outputTokenUpperBound;
	}
	if (args.isByok) reservedNanos = Math.ceil(reservedNanos * BYOK_SERVICE_FEE_RATE);
	if (reservedNanos <= 0) throw new Error("batch_reservation_zero_cost");
	const reservationId = `${BATCH_RESERVATION_PREFIX}${args.requestId}`;
	const result = await reserveWalletCredits({
		workspaceId: args.workspaceId,
		reservationId,
		amountNanos: reservedNanos,
		holdRefId: args.requestId,
		keyId: args.apiKeyId,
		requestCount: args.requests.length,
	});
	return {
		reservationId,
		reservedNanos,
		status: result.status,
		held: result.status === "held",
		estimate: {
			strategy: BATCH_RESERVATION_ESTIMATE_STRATEGY,
			requestCount: args.requests.length,
			inputTokenUpperBound,
			outputTokenUpperBound,
			marginBps: BATCH_RESERVATION_MARGIN_BPS,
		},
	};
}
