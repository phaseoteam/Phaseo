import { getBindings } from "@/runtime/env";
import type { ThreeDRequest } from "@core/three-d-schema";
import { validateWebhookEndpointUrl } from "@core/webhook-endpoints";
import * as z from "zod";

const root = "https://openrouter.ai/api/alpha/3d";
const nativeId = z.string().regex(/^3d-[a-zA-Z0-9_-]{1,128}$/);
const statusSchema = z.object({
	id: nativeId,
	status: z.enum(["queued", "in_progress", "completed", "failed", "expired"]),
	expires_at: z.string().datetime().nullish(),
});

function request(path: string, body?: ThreeDRequest) {
	const key = getBindings().OPENROUTER_API_KEY;
	if (!key) throw new Error("3d_provider_unconfigured");
	return fetch(root + path, {
		method: body ? "POST" : "GET",
		headers: { Authorization: "Bearer " + key, ...(body && { "Content-Type": "application/json" }) },
		body: body && JSON.stringify(body),
		redirect: "manual",
		signal: AbortSignal.timeout(body ? 45000 : 10000),
	});
}

export async function submitThreeD(body: ThreeDRequest) {
	const response = await request("", body);
	if (response.status !== 202) return { ok: false as const, status: response.status };
	const data = z.object({ id: nativeId }).parse(await response.json());
	return { ok: true as const, id: data.id };
}

export async function pollThreeD(id: string) {
	const response = await request("/" + nativeId.parse(id));
	if (response.status === 410) return { id, status: "expired" as const, expires_at: null };
	if (!response.ok) throw new Error("3d_poll_failed");
	const job = statusSchema.parse(await response.json());
	if (job.id !== id) throw new Error("3d_job_mismatch");
	return job;
}

// Never follow a provider redirect with authentication or trust a URL from the job payload.
export async function threeDDownload(id: string) {
	const response = await request("/" + nativeId.parse(id) + "/content");
	const url = response.headers.get("location");
	if (response.status === 410 || response.status === 404 || response.status === 403) {
		return Response.json({ error: { message: "Asset unavailable." } }, { status: response.status });
	}
	if (response.status !== 302 || !url || !validateWebhookEndpointUrl(url).ok ||
		new URL(url).username || new URL(url).password) throw new Error("3d_download_failed");
	return Response.json({ format: "glb", url }, { headers: { "Cache-Control": "private, no-store" } });
}
