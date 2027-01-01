// Purpose: Retrieve and cancel background Responses (OpenAI `background: true`) by gateway ID.
// Why: A background submission returns a queued handle; the customer polls it here, and the
//      gateway bills the job the first time a read sees it finished.
// How: Looks the job up in the caller's workspace only (another workspace's ID is a 404), calls
//      the provider with the credential the job was submitted with, bills a terminal job
//      (core/response-finalization), and returns the provider's object re-encoded exactly as
//      POST /v1/responses encodes it (gateway ID, the customer's model ID, nativeResponseId).

import { guardAuth } from "@pipeline/before/guards";
import { err, json } from "@pipeline/before/http";
import {
	callUpstreamResponse,
	getBackgroundResponseJob,
	readResponseJobMeta,
	readResponseJobStatus,
} from "@core/background-responses";
import { finalizeBackgroundResponse } from "@core/response-finalization";
import { openAIResponsesToIR } from "@executors/_shared/text-generate/openai-compat/transform";
import { encodeOpenAIResponsesResponse } from "@protocols/openai-responses/encode";
import type { AsyncOperationRecord } from "@core/async-operations";
import { normalizeVideoUpstreamErrorResponse } from "./videos.helpers/openai-google";

/** The provider's Response object in the shape POST /v1/responses returns. */
export function encodeBackgroundResponseForClient(
	upstream: Record<string, any>,
	record: Pick<AsyncOperationRecord, "internalId" | "model" | "provider">,
	apiModelId?: string | null,
): Record<string, unknown> {
	const ir = openAIResponsesToIR(upstream, record.internalId, apiModelId ?? record.model ?? "", record.provider ?? "");
	const encoded = encodeOpenAIResponsesResponse(ir, record.internalId) as unknown as Record<string, unknown>;
	const status = readResponseJobStatus(upstream.status);
	return {
		...encoded,
		// The Phaseo model ID the customer used, never the provider's snapshot ID.
		model: record.model ?? encoded.model,
		// The IR has no "cancelled" finish reason; the provider's status is authoritative.
		...(status ? { status } : {}),
		background: true,
		...(status === "queued" || status === "in_progress" ? { usage: null, output: [] } : {}),
		...(upstream.error !== undefined ? { error: upstream.error } : {}),
		...(upstream.incomplete_details !== undefined ? { incomplete_details: upstream.incomplete_details } : {}),
		...(typeof upstream.completed_at === "number" ? { completed_at: upstream.completed_at } : {}),
	};
}

function readResponseIdFromPath(req: Request, action: "retrieve" | "cancel"): string {
	const segments = new URL(req.url).pathname.split("/").filter(Boolean);
	const raw = action === "cancel" ? segments[segments.length - 2] : segments[segments.length - 1];
	try {
		return decodeURIComponent(raw ?? "").trim();
	} catch {
		return "";
	}
}

async function handleBackgroundResponse(req: Request, action: "retrieve" | "cancel"): Promise<Response> {
	const auth = await guardAuth(req);
	if (!auth.ok) return (auth as { ok: false; response: Response }).response;
	const { requestId, workspaceId } = auth.value;
	const responseId = readResponseIdFromPath(req, action);
	const notFound = () => err("not_found", {
		reason: "response_not_found_or_not_owned",
		description: `No background response with ID "${responseId}" in this workspace.`,
		request_id: requestId,
		workspace_id: workspaceId,
	});
	if (!responseId) return notFound();
	const record = await getBackgroundResponseJob(workspaceId, responseId);
	if (!record || !record.nativeId || !record.provider) return notFound();
	const meta = readResponseJobMeta(record);

	const call = await callUpstreamResponse({
		workspaceId,
		providerId: record.provider,
		nativeId: record.nativeId,
		meta,
		action,
	});
	if (call.ok === false) {
		return err("upstream_error", {
			reason: `response_${call.reason}`,
			...(call.message ? { message: call.message } : {}),
			request_id: requestId,
			workspace_id: workspaceId,
			provider: record.provider,
		});
	}
	if (!call.response.ok) {
		return normalizeVideoUpstreamErrorResponse({
			response: call.response,
			requestId,
			workspaceId,
			provider: record.provider,
			reason: action === "cancel" ? "response_provider_cancel_failed" : "response_provider_upstream_error",
		});
	}
	let upstream: Record<string, any>;
	try {
		upstream = await call.response.json() as Record<string, any>;
	} catch {
		return err("upstream_error", {
			reason: "response_provider_invalid_json",
			request_id: requestId,
			workspace_id: workspaceId,
			provider: record.provider,
		});
	}

	try {
		await finalizeBackgroundResponse({ workspaceId, responseId, upstream });
	} catch (error) {
		// The customer still gets the result; billing is retried on the next read.
		console.error("background_response_finalization_failed", {
			workspaceId,
			responseId,
			error: error instanceof Error ? error.message : String(error),
		});
	}

	return json(encodeBackgroundResponseForClient(upstream, record, meta?.apiModelId ?? null));
}

export function getBackgroundResponseHandler(req: Request): Promise<Response> {
	return handleBackgroundResponse(req, "retrieve");
}

export function cancelBackgroundResponseHandler(req: Request): Promise<Response> {
	return handleBackgroundResponse(req, "cancel");
}
