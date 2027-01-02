// Purpose: Executor for x-ai / text-generate.
// Why: Isolates provider-specific behavior per capability.
// How: Transforms IR to SpaceXAI Responses API and normalizes usage.

import type { IRChatRequest } from "@core/ir";
import type { ExecutorExecuteArgs, ExecutorResult, Bill, ProviderExecutor } from "@executors/types";
import { fetchUpstream } from "@executors/_shared/timing/upstream";
import { normalizeTextUsageForPricing } from "@executors/_shared/usage/text";
import {
	capabilitySupportsReasoning,
	ensureEncryptedReasoningInclude,
	irToOpenAIResponses,
} from "@executors/_shared/text-generate/openai-compat/transform";
import { resolveStreamForProtocol, bufferStreamToIR } from "@executors/_shared/text-generate/openai-compat";
import { getProviderQuirks } from "@executors/_shared/text-generate/openai-compat/quirks";
import { sanitizeOpenAICompatRequest } from "@executors/_shared/text-generate/openai-compat/provider-policy";
import {
	adaptRequestFromUpstreamError,
	readErrorPayload,
} from "@executors/_shared/text-generate/openai-compat/retry-policy";
import { openAICompatHeaders, openAICompatUrl } from "@providers/openai-compatible/config";
import { resolveProviderKey } from "@providers/keys";
import { upstreamTestHeaders } from "@providers/shared/testing";
import { getBindings } from "@/runtime/env";
import { SseParser } from "@core/sse-parser";
import { xAiQuirks, xAiServerToolMeters } from "@executors/_shared/text-generate/openai-compat/providers/x-ai/quirks";

import { cherryPickIRParams, resolveXAiModelForRequest, withNormalizedReasoning } from "./reasoning";

export { resolveXAiModelForRequest } from "./reasoning";

const XAI_MAX_ADAPTIVE_RETRIES = 0;

async function executeXAi(args: ExecutorExecuteArgs): Promise<ExecutorResult> {
	const irRequest = args.ir as IRChatRequest;
	const quirks = getProviderQuirks(args.providerId);
	const keyInfo = resolveProviderKey(
		{ providerId: args.providerId, byokMeta: args.byokMeta },
		() => (getBindings() as any).X_AI_API_KEY,
	);

	const modelForRoutingRaw = args.providerModelSlug ?? irRequest.model;
	const modelForRouting = resolveXAiModelForRequest(
		modelForRoutingRaw,
		irRequest.reasoning,
		args.meta.requestedModel ?? irRequest.model,
	);
	const requestPayload = irToOpenAIResponses(
		irRequest,
		modelForRouting,
		"openai",
		args.capabilityParams,
		args.providerId,
		// Reasoning variants can change the model id sent upstream; compare
		// replayed reasoning against the route model it was recorded with.
		{ replayModel: args.providerModelSlug ?? irRequest.model },
	);

	requestPayload.stream = true;
	requestPayload.store = false;
	requestPayload.stream_options = {
		...(requestPayload.stream_options ?? {}),
		include_usage: true,
	};

	if (quirks.transformRequest) {
		quirks.transformRequest({
			request: requestPayload,
			ir: irRequest,
			model: modelForRouting,
		});
	}
	// Enforce non-persistent storage semantics for SpaceXAI requests.
	requestPayload.store = false;
	// With store=false, reasoning continues across steps only through
	// encrypted reasoning items. https://docs.x.ai/developers/model-capabilities/text/reasoning
	if (requestPayload.reasoning || capabilitySupportsReasoning(args.capabilityParams)) {
		ensureEncryptedReasoningInclude(requestPayload);
	}

	const captureRequest = Boolean(
		args.meta.returnUpstreamRequest ||
		args.meta.echoUpstreamRequest ||
		args.meta.debug?.return_upstream_request ||
		args.meta.debug?.trace,
	);
	const sendPayload = async (payload: Record<string, any>) => {
		const sanitized = sanitizeOpenAICompatRequest({
			providerId: args.providerId,
			route: "responses",
			model: modelForRouting,
			request: payload,
		});
		if (args.meta.debug?.enabled && sanitized.dropped.length > 0) {
			console.log("[gateway-debug] x-ai request sanitized", {
				provider: args.providerId,
				dropped: sanitized.dropped,
			});
		}
		try {
			(args.ir as any).rawRequest = sanitized.request;
		} catch {
			// ignore if readonly
		}
		const requestBody = JSON.stringify(sanitized.request);
			const response = await fetchUpstream(args, openAICompatUrl(args.providerId, "/responses", modelForRouting), {
				method: "POST",
				headers: openAICompatHeaders(args.providerId, keyInfo.key, {
					// The client conversation id wins; otherwise the workspace-namespaced cache key
					// keeps the conversation on one xAI server.
					"x-grok-conv-id": irRequest.xaiConversationId ?? args.meta.cacheAffinityKey ?? undefined,
					"Idempotency-Key": args.requestId,
					...upstreamTestHeaders(args.meta),
				}),
				body: requestBody,
			});
		return {
			response,
			request: sanitized.request,
			requestBody,
		};
	};

	let attempt = await sendPayload(requestPayload);
	let res = attempt.response;
	let requestBody = attempt.requestBody;
	let mappedRequest = captureRequest ? requestBody : undefined;
	const seenRequestBodies = new Set<string>([requestBody]);

	let adaptiveRetryCount = 0;
	while (!res.ok && adaptiveRetryCount < XAI_MAX_ADAPTIVE_RETRIES) {
		// Restrict adaptive replay to validation-style failures.
		if (res.status !== 400 && res.status !== 422) {
			break;
		}
		const { errorText, errorPayload } = await readErrorPayload(res);
		const adapted = adaptRequestFromUpstreamError({
			providerId: args.providerId,
			route: "responses",
			request: attempt.request,
			errorText,
			errorPayload,
		});
		if (!adapted.changed) {
			break;
		}
		const nextRequestBody = JSON.stringify(adapted.request);
		if (seenRequestBodies.has(nextRequestBody)) {
			break;
		}
		if (args.meta.debug?.enabled) {
			console.log("[gateway-debug] x-ai request adapted from upstream error", {
				provider: args.providerId,
				status: res.status,
				dropped: adapted.dropped,
			});
		}
		attempt = await sendPayload(adapted.request);
		seenRequestBodies.add(attempt.requestBody);
		res = attempt.response;
		requestBody = attempt.requestBody;
		mappedRequest = captureRequest ? requestBody : undefined;
		adaptiveRetryCount += 1;
	}

	const bill: Bill = {
		cost_cents: 0,
		currency: "USD",
		usage: undefined,
		upstream_id: res.headers.get("x-request-id") || undefined,
		finish_reason: null,
	};
	const selectedDispatchAtMs = args.upstreamTiming?.timingFor(res)?.dispatchAtMs ?? Date.now();

	if (!res.ok) {
		console.error(`Upstream error for provider ${args.providerId}: ${res.status} ${res.statusText}`);
		return {
			kind: "completed",
			ir: undefined,
			bill,
			upstream: res,
			keySource: keyInfo.source,
			byokKeyId: keyInfo.byokId,
			mappedRequest,
		};
	}

	if (irRequest.stream) {
		// Read usage from the upstream stream itself: the client frames keep xAI's usage as
		// sent (reasoning outside output, tool counts the client shaping drops).
		const recorder = createXAiStreamUsageRecorder();
		const observed = res.body ? new Response(res.body.pipeThrough(recorder.transform), { status: res.status, headers: res.headers }) : res;
		const stream = resolveStreamForProtocol(observed, args, "responses");
		return {
			kind: "stream",
			stream,
			usageFinalizer: async () => {
				const usage = recorder.usage();
				return usage ? { ...bill, usage } : null;
			},
			usageFinalizerAuthoritative: true,
			usageSnapshot: () => recorder.usage() ?? null,
			bill,
			upstream: res,
			keySource: keyInfo.source,
			byokKeyId: keyInfo.byokId,
			mappedRequest,
			timing: {
				latencyMs: undefined,
				generationMs: undefined,
			},
		};
	}

	const { ir, usage, rawResponse, firstByteMs, totalMs } = await bufferStreamToIR(
		res,
		args,
		"responses",
		selectedDispatchAtMs,
	);
	// Sealed reasoning records the upstream model that issued it. The buffered
	// path converts with the gateway model, so keep the route's upstream slug
	// for replay on routes whose gateway slug differs (e.g. spacex-ai/grok-5 ->
	// grok-5-beta).
	if (ir && args.providerModelSlug) {
		for (const choice of ir.choices ?? []) {
			for (const part of choice.message.content ?? []) {
				if (part.type === "reasoning_text" && part.encryptedContent) {
					part.reasoningModel = args.providerModelSlug;
				}
			}
		}
	}
	if (rawResponse && typeof rawResponse === "object") {
		quirks.normalizeResponse?.({ response: rawResponse, ir: irRequest });
		const bindings = getBindings();
		if (bindings.XAI_DEBUG_USAGE === "1") {
			console.log("[x-ai][usage-debug] raw usage:", (rawResponse as any).usage ?? null);
		}
	}

	if (ir) {
		(ir as any).rawResponse = rawResponse;
	}

	const usageMetersBase = normalizeTextUsageForPricing(ir?.usage ?? (rawResponse as any)?.usage ?? usage);
	const usageMeters = usageMetersBase
		? { ...usageMetersBase, requests: usageMetersBase.requests ?? 1, ...xAiServerToolMeters((rawResponse as any)?.usage ?? usage) }
		: {
			requests: 1,
			input_tokens: 0,
			input_text_tokens: 0,
			output_tokens: 0,
			output_text_tokens: 0,
			total_tokens: 0,
		};
	bill.usage = usageMeters;

	return {
		kind: "completed",
		ir,
		bill,
		upstream: res,
		keySource: keyInfo.source,
		byokKeyId: keyInfo.byokId,
		mappedRequest,
		rawResponse: rawResponse ?? null,
		timing: {
			latencyMs: firstByteMs ?? undefined,
			generationMs: totalMs,
		},
	};
}

/** Pricing meters for one xAI usage object, as the buffered path bills it. */
export function xAiUsageForPricing(rawUsage: any): Record<string, any> | undefined {
	if (!rawUsage || typeof rawUsage !== "object") return undefined;
	const response = { usage: structuredClone(rawUsage) };
	xAiQuirks.normalizeResponse?.({ response, ir: null as any });
	// xAI counts cached tokens inside input on both APIs (https://docs.x.ai/openapi.json).
	const meters = normalizeTextUsageForPricing(response.usage, { cachedReadTokensAreSubsetOfInput: true });
	if (!meters) return undefined;
	return { ...meters, requests: meters.requests ?? 1, ...xAiServerToolMeters(response.usage) };
}

/**
 * Passes the upstream stream through unchanged and keeps the last usage it reports
 * (`response.usage` on Responses events, `usage` on Chat chunks).
 */
export function createXAiStreamUsageRecorder(): {
	transform: TransformStream<Uint8Array, Uint8Array>;
	usage: () => Record<string, any> | undefined;
} {
	const parser = new SseParser();
	let lastUsage: any;
	const observe = (data: string) => {
		if (!data || data === "[DONE]") return;
		try {
			const payload = JSON.parse(data);
			const usage = payload?.response?.usage ?? payload?.usage;
			if (usage && typeof usage === "object") lastUsage = usage;
		} catch {
			// The client stream is forwarded unchanged either way.
		}
	};
	const transform = new TransformStream<Uint8Array, Uint8Array>({
		transform(chunk, controller) {
			controller.enqueue(chunk);
			for (const frame of parser.pushBytes(chunk)) observe(frame.data.trim());
		},
		flush() {
			for (const frame of parser.flush()) observe(frame.data.trim());
		},
	});
	return { transform, usage: () => xAiUsageForPricing(lastUsage) };
}

export const executor: ProviderExecutor = async (execArgs: ExecutorExecuteArgs) => {
	const normalized = withNormalizedReasoning(
		execArgs.ir as IRChatRequest,
		execArgs.providerModelSlug ?? (execArgs.ir as IRChatRequest).model,
		execArgs.capabilityParams,
	);
	const processed = cherryPickIRParams(normalized, execArgs.capabilityParams);
	return executeXAi({ ...execArgs, ir: processed });
};







