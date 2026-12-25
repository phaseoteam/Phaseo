import type { ExecutorExecuteArgs, ExecutorCompletedResult } from "@executors/types";
import { getBindings } from "@/runtime/env";
import { upsertAsyncOperation, markAsyncOperationBilled } from "@core/async-operations";
import { reserveWalletCredits, releaseWalletReservation } from "@core/wallet-reservations";
import { ThreeDGenerationSchema, type ThreeDRequest } from "@core/three-d-schema";
import { computeBill } from "@pipeline/pricing/engine";
import type { PriceCard } from "@pipeline/pricing/types";
import { submitThreeD } from "@providers/openrouter/three-d";

const bill = { cost_cents: 0, currency: "USD" };
function reject(status: number, message: string): ExecutorCompletedResult {
	return { kind: "completed", terminal: true, localClientError: true, bill,
		upstream: Response.json({ error: { message, type: "generation_error" } }, { status }) };
}

// Use separate meters so an image or extra view cannot fall back to the text price.
export function quoteThreeD(body: ThreeDRequest, card: PriceCard) {
	const meters: Record<string, number> = body.image_url ? { image_to_3d: 1 } : { text_to_3d: 1 };
	if (body.images?.length) meters.additional_views = body.images.length;
	if (body.enable_pbr) meters.pbr_materials = 1;
	const { pricing } = computeBill(meters, card, { face_count: body.face_count });
	const covered = Object.keys(meters).every(key =>
		pricing.lines.some((line: { dimension: string }) => line.dimension === key));
	if (!covered || !Number.isSafeInteger(pricing.total_nanos) || pricing.total_nanos <= 0) return null;
	return { meters, amount: pricing.total_nanos as number, lines: pricing.lines };
}

export async function executor(args: ExecutorExecuteArgs): Promise<ExecutorCompletedResult> {
	const { workspaceId, requestId, apiKeyId: keyId } = args;
	if (args.byokMeta.length || !getBindings().OPENROUTER_API_KEY || args.providerModelSlug !== "tencent/hy-3d-3.6") {
		return reject(503, "3D generation requires a configured managed route.");
	}
	const { model, prompt, image_url, images, face_count, enable_pbr, output_format } = args.ir;
	const body = ThreeDGenerationSchema.parse({ model: args.providerModelSlug, prompt, image_url, images, face_count, enable_pbr, output_format });
	const quote = quoteThreeD(body, args.pricingCard);
	if (!quote) return reject(503, "Pricing is unavailable for these 3D options.");
	const internalId = "3d_" + crypto.randomUUID();
	const reservationId = "3d_hold:" + requestId;
	const hold = await reserveWalletCredits({ workspaceId, keyId, reservationId, amountNanos: quote.amount, holdRefId: internalId });
	if (hold.alreadyApplied) return reject(409, "This generation is already reserved.");
	if (!hold.applied || hold.status !== "held") return reject(402, "Could not reserve credits for 3D generation.");
	const record = { workspaceId, internalId, requestId, kind: "3d" as const, provider: args.providerId, model,
		meta: { reservationId, keyId, ...quote } };
	let accepted = false;
	try {
		await upsertAsyncOperation({ ...record, status: "submitting", nextReconcileAt: new Date(Date.now() + 180000).toISOString() });
		const response = await submitThreeD(body);
		if (!response.ok) {
			const status = [400, 413, 429].includes(response.status) ? response.status : 502;
			return reject(status, "Provider rejected the 3D generation request.");
		}
		accepted = true;
		const saved = { ...record, nativeId: response.id, status: "queued", nextReconcileAt: new Date(Date.now() + 10000).toISOString() };
		// Retry persistence only. Never replay a possibly billable submission.
		await upsertAsyncOperation(saved).catch(() => upsertAsyncOperation(saved));
		const job = { id: internalId, status: "queued" as const, model };
		return { kind: "completed", terminal: true, ir: job, keySource: "gateway",
			upstream: Response.json(job, { status: 202 }), bill: { ...bill, upstream_id: response.id } };
	} catch {
		return reject(502, "Could not confirm the 3D generation job.");
	} finally {
		if (!accepted) {
			const released = await releaseWalletReservation({ workspaceId, keyId, reservationId, releaseRefId: internalId }).catch(() => null);
			if (released?.status === "released" && (released.applied || released.alreadyApplied)) await markAsyncOperationBilled(workspaceId, "3d", internalId).catch(() => false);
		}
	}
}
