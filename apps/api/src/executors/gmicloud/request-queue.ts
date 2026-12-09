// Purpose: Shared GMI Cloud request-queue transport for native media executors.
// Why: GMI Cloud media uses a queue transport even when a model is documented as synchronous.

import type { ExecutorExecuteArgs } from "@executors/types";
import { fetchUpstream } from "@executors/_shared/timing/upstream";
import { getBindings } from "@/runtime/env";
import { resolveProviderKey } from "@providers/keys";
import { GMI_CLOUD_API_KEY_ENVS } from "@providers/gmicloud/config";

const DEFAULT_QUEUE_BASE_URL = "https://console.gmicloud.ai";
const QUEUE_PATH = "/api/v1/ie/requestqueue/apikey/requests";
const POLL_INTERVAL_MS = 250;
const MAX_POLLS = 240;

export type GmiQueueResult = {
	requestId: string;
	response: Response;
	json: any;
	accepted: boolean;
};

function readFirstBinding(names: readonly string[]): string | undefined {
	const bindings = getBindings() as unknown as Record<string, unknown>;
	for (const name of names) {
		const value = bindings[name];
		if (typeof value === "string" && value.trim()) return value.trim();
	}
	return undefined;
}

function queueBaseUrl(): string {
	const bindings = getBindings() as unknown as Record<string, unknown>;
	return String(bindings.GMI_QUEUE_BASE_URL || DEFAULT_QUEUE_BASE_URL).replace(/\/+$/, "");
}

function requestIdFrom(json: any): string | undefined {
	const value = json?.request_id ?? json?.requestId ?? json?.id ?? json?.data?.request_id ?? json?.data?.id;
	return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

function queueStatus(json: any): string {
	return String(json?.status ?? json?.data?.status ?? json?.state ?? "").toLowerCase();
}

function isSuccess(status: string): boolean {
	return ["success", "succeeded", "completed", "finished"].includes(status);
}

function isFailure(status: string): boolean {
	return ["failed", "error", "cancelled", "canceled"].includes(status);
}

function jsonResponse(body: unknown, status: number): Response {
	return new Response(JSON.stringify(body), {
		status,
		headers: { "Content-Type": "application/json" },
	});
}

function resolveGmiKey(args: ExecutorExecuteArgs) {
	return resolveProviderKey(
		{ providerId: args.providerId, byokMeta: args.byokMeta, forceGatewayKey: args.meta.forceGatewayKey },
		() => readFirstBinding(GMI_CLOUD_API_KEY_ENVS),
	);
}

export type GmiQueueSubmitResult = GmiQueueResult & { status: string };

/** Submits to GMI's request queue and returns once the request is accepted, without waiting for it. */
export async function submitGmiQueueRequest(
	args: ExecutorExecuteArgs,
	model: string,
	payload: Record<string, unknown>,
): Promise<GmiQueueSubmitResult> {
	const keyInfo = resolveGmiKey(args);
	const submitResponse = await fetchUpstream(args, `${queueBaseUrl()}${QUEUE_PATH}`, {
		method: "POST",
		headers: {
			Authorization: `Bearer ${keyInfo.key}`,
			"Content-Type": "application/json",
			...(args.meta.testId ? { "x-test-id": args.meta.testId } : {}),
		},
		body: JSON.stringify({ model, payload }),
	});
	const submitJson = await submitResponse.clone().json().catch(() => ({}));
	const status = queueStatus(submitJson);
	if (!submitResponse.ok) {
		return { requestId: requestIdFrom(submitJson) ?? "", response: submitResponse, json: submitJson, accepted: false, status };
	}
	const requestId = requestIdFrom(submitJson);
	if (!requestId) {
		return {
			requestId: "",
			response: jsonResponse({ error: "gmicloud_request_id_missing", upstream: submitJson }, 502),
			json: submitJson,
			accepted: true,
			status,
		};
	}
	return { requestId, response: submitResponse, json: submitJson, accepted: true, status };
}

export type GmiQueueState = "queued" | "in_progress" | "completed" | "failed";

/** Maps a GMI request-queue status to a job state. */
export function gmiQueueState(json: unknown): GmiQueueState {
	const status = queueStatus(json);
	if (isSuccess(status)) return "completed";
	if (isFailure(status)) return "failed";
	if (["processing", "running", "in_progress", "dispatched"].includes(status)) return "in_progress";
	return "queued";
}

/** One status read of a queued GMI request. */
export async function fetchGmiQueueRequest(
	key: string,
	requestId: string,
	fetchImpl: typeof fetch = globalThis.fetch,
): Promise<{ response: Response; json: any }> {
	const response = await fetchImpl(`${queueBaseUrl()}${QUEUE_PATH}/${encodeURIComponent(requestId)}`, {
		headers: { Authorization: `Bearer ${key}` },
	});
	const json = await response.clone().json().catch(() => ({}));
	return { response, json };
}

/** The gateway's own GMI key. */
export function gmiGatewayKey(): string | undefined {
	return readFirstBinding(GMI_CLOUD_API_KEY_ENVS);
}

export async function executeGmiQueueRequest(
	args: ExecutorExecuteArgs,
	model: string,
	payload: Record<string, unknown>,
): Promise<GmiQueueResult> {
	const keyInfo = resolveGmiKey(args);
	const submitted = await submitGmiQueueRequest(args, model, payload);
	if (!submitted.accepted || !submitted.requestId) {
		return { requestId: submitted.requestId, response: submitted.response, json: submitted.json, accepted: submitted.accepted };
	}
	const { requestId, response: submitResponse, json: submitJson } = submitted;

	let latestResponse = submitResponse;
	let latestJson = submitJson;
	for (let attempt = 0; attempt < MAX_POLLS; attempt += 1) {
		const status = queueStatus(latestJson);
		if (isSuccess(status) || isFailure(status)) break;
		if (attempt > 0) await new Promise((resolve) => setTimeout(resolve, POLL_INTERVAL_MS));
		latestResponse = await fetchUpstream(
			args,
			`${queueBaseUrl()}${QUEUE_PATH}/${encodeURIComponent(requestId)}`,
			{ headers: { Authorization: `Bearer ${keyInfo.key}` } },
			"poll",
		);
		latestJson = await latestResponse.clone().json().catch(() => ({}));
		if (!latestResponse.ok) {
			return { requestId, response: latestResponse, json: latestJson, accepted: true };
		}
	}

	const finalStatus = queueStatus(latestJson);
	if (isFailure(finalStatus)) {
		return {
			requestId,
			response: jsonResponse({ error: "gmicloud_request_queue_failed", request_id: requestId }, 502),
			json: latestJson,
			accepted: true,
		};
	}
	if (!isSuccess(finalStatus) && !isFailure(finalStatus)) {
		return {
			requestId,
			response: jsonResponse({ error: "gmicloud_request_queue_timeout", request_id: requestId, status: finalStatus || "processing" }, 504),
			json: latestJson,
			accepted: true,
		};
	}
	return { requestId, response: latestResponse, json: latestJson, accepted: true };
}

export function extractMediaUrl(json: any): string | undefined {
	const media = json?.outcome?.media_urls ?? json?.result?.media_urls ?? json?.data?.media_urls;
	const first = Array.isArray(media) ? media[0] : undefined;
	const candidate = first?.url ?? first ?? json?.outcome?.audio_url ?? json?.outcome?.audioUrl ?? json?.audio_url ?? json?.audioUrl;
	return typeof candidate === "string" && candidate.trim() ? candidate.trim() : undefined;
}

export function extractMediaBase64(json: any): string | undefined {
	const candidate =
		json?.outcome?.audio_base64 ??
		json?.outcome?.audioBase64 ??
		json?.result?.audio_base64 ??
		json?.data?.audio_base64;
	return typeof candidate === "string" && candidate.trim() ? candidate.trim() : undefined;
}

export function extractQueueOutcome(json: any): any {
	return json?.outcome ?? json?.result ?? json?.data ?? json;
}

export function queueKeyMeta(args: ExecutorExecuteArgs): { source: "gateway" | "byok"; byokId: string | null } {
	const keyInfo = resolveGmiKey(args);
	return { source: keyInfo.source, byokId: keyInfo.byokId };
}

export function base64FromBuffer(buffer: ArrayBuffer): string {
	const bytes = new Uint8Array(buffer);
	let binary = "";
	for (let i = 0; i < bytes.length; i += 0x8000) {
		binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
	}
	return btoa(binary);
}
