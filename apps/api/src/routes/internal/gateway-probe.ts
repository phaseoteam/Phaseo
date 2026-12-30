import { Hono } from "hono";
import { readStreamBytesWithLimit } from "@core/bounded-stream";
import { guardAuth, guardContext } from "@pipeline/before/guards";
import { withRuntime } from "@/routes/utils";
import type { Env } from "@/runtime/types";

export const gatewayProbeRoutes = new Hono<Env>();

// Terminal by construction. Never pass this request to generation or settlement.
gatewayProbeRoutes.post("/", async (c, next) => {
	if (!c.env.GATEWAY_PROBE_KEY_ID?.trim()) return c.notFound();
	await next();
	c.header("Cache-Control", "private, no-store");
}, withRuntime(async (req, c) => {
	const auth = await guardAuth(req);
	if (auth.ok === false) return auth.response;
	const { workspaceId, apiKeyId, requestId, authMethod, internal } = auth.value;
	if (!apiKeyId || apiKeyId !== c?.env.GATEWAY_PROBE_KEY_ID?.trim() || authMethod !== "api_key" || internal) {
		return Response.json({ error: "forbidden" }, { status: 403 });
	}

	const model = new URL(req.url).searchParams.get("model");
	if (!model || !/^[a-zA-Z0-9._-]+\/[a-zA-Z0-9._:-]{1,200}$/.test(model) || model.length > 256) {
		return Response.json({ error: "expected_model_only" }, { status: 400 });
	}
	// Workers may expose a stream even for Content-Length: 0. Reject actual bytes.
	if (req.body) {
		try {
			await readStreamBytesWithLimit(req.body, 0);
		} catch {
			return Response.json({ error: "expected_model_only" }, { status: 400 });
		}
	}
	const result = await guardContext({
		workspaceId, apiKeyId, requestId, model,
		endpoint: "chat.completions", capability: "text.generate",
	});
	if (result.ok === false) {
		return Response.json({ error: "context_rejected" }, { status: result.response.status });
	}
	const { providers, context } = result.value;
	if (!providers.some(provider => provider.pricingCard != null)) {
		return Response.json({ error: "no_priced_candidate" }, { status: 422 });
	}
	return Response.json({
		simulated: true,
		cache: context.contextTelemetry?.cacheStatus ?? "unknown",
		context_ms: context.contextTelemetry?.totalMs ?? null,
	});
}));
