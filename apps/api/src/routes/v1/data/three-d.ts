import { Hono } from "hono";
import type { Env } from "@/runtime/types";
import { makeEndpointHandler } from "@pipeline/index";
import { guardAuth } from "@pipeline/before/guards";
import { ThreeDGenerationSchema } from "@core/three-d-schema";
import { getAsyncOperation } from "@core/async-operations";
import { publicThreeDJob, refreshThreeD } from "@core/three-d-jobs";
import { threeDDownload } from "@providers/openrouter/three-d";
import { withRuntime } from "../../utils";

export const threeDRoutes = new Hono<Env>();
threeDRoutes.post("/", withRuntime(makeEndpointHandler({ endpoint: "3d.generate", schema: ThreeDGenerationSchema })));

export async function readThreeD(req: Request, content: boolean) {
	const auth = await guardAuth(req);
	if ("response" in auth) return auth.response;
	const id = new URL(req.url).pathname.replace(/\/$/, "").split("/").at(content ? -2 : -1);
	const record = id && /^3d_[a-f0-9-]{36}$/.test(id)
		? await getAsyncOperation(auth.value.workspaceId, "3d", id) : null;
	if (!record) return Response.json({ error: { message: "3D job not found." } }, { status: 404 });
	try {
		const current = await refreshThreeD(record);
		const job = publicThreeDJob(current);
		if (!content) return Response.json(job, { headers: { "Cache-Control": "private, no-store" } });
		if (job.status === "expired") return Response.json({ error: { message: "Asset expired." } }, { status: 410 });
		if (job.status !== "completed" || !current.nativeId) {
			return Response.json({ error: { message: "Asset unavailable." } }, { status: 409 });
		}
		return await threeDDownload(current.nativeId);
	} catch {
		return Response.json({ error: { message: "3D job temporarily unavailable." } }, { status: 503, headers: { "Retry-After": "10" } });
	}
}
threeDRoutes.get("/:id", withRuntime(req => readThreeD(req, false)));
threeDRoutes.get("/:id/content", withRuntime(req => readThreeD(req, true)));
