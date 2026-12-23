import { registeredPair, type ExperimentCommand } from "@core/provider-experiments";
import { captureBackgroundDispatcher, getBindingsIfConfigured } from "@/runtime/env";
import type { PipelineContext, ProviderCandidate } from "../before/types";
import type { PriceCard } from "../pricing/types";
import { resolveSessionAffinityPreference } from "./sticky-routing";

async function digest(value: unknown) {
	const data = new TextEncoder().encode(JSON.stringify(value));
	const bytes = await crypto.subtle.digest("SHA-256", data);
	return Array.from(new Uint8Array(bytes), byte => byte.toString(16).padStart(2, "0")).join("");
}

export type Exposure = {
	upstream: string;
	finish: (ok: boolean | null, status: number, ms: number, tokens: number, ttft?: number | null) => void;
};

// Only change the executor's upstream selector. Ranking, reservations,
// rate limits, customer billing and sticky routing all keep the parent offer.
export async function assignDeployment(ctx: PipelineContext, candidate: ProviderCandidate,
	model: string, tier: string, price: PriceCard | null): Promise<Exposure | null> {
	if (ctx.endpoint !== "chat.completions" || ctx.internal || ctx.testingMode || tier !== "standard" || !price?.version
		|| candidate.privateEndpoint || candidate.accessScope !== "public" || candidate.dataPolicyVariant === "zdr"
		|| ctx.routingDiagnostics?.algorithm?.selectionMethod !== "weighted_order") return null;
	try {
		const env = getBindingsIfConfigured();
		if (!env?.PROVIDER_EXPERIMENTS || !env.PROVIDER_EXPERIMENT_PAIRS) return null;
		const provider = candidate.providerId;
		const pair = registeredPair(env.PROVIDER_EXPERIMENT_PAIRS, provider, model);
		if (!pair || pair.control !== candidate.providerModelSlug) return null;
		const body = ctx.rawBody as Record<string, unknown>;
		if (body.model !== model || body.provider || body.providers || body.models || body.previous_response_id ||
			body.tools || body.tool_choice || (body.stream && !ctx.stream) || body.background || body.store ||
			(body.service_tier && !["standard", "default"].includes(String(body.service_tier))) ||
			!resolveSessionAffinityPreference(body)) return null;
		const key = body.session_id ?? body.sessionId ?? body.prompt_cache_key;
		if (!ctx.workspaceId || !ctx.requestId || typeof key !== "string" || !key.trim()) return null;
		const namespace = env.PROVIDER_EXPERIMENTS;
		const stub = namespace.get(namespace.idFromName(JSON.stringify([provider, model])));
		const send = async (command: ExperimentCommand) => {
			const response = await stub.fetch("https://experiment.internal/", {
				method: "POST", body: JSON.stringify({ provider, model, command }), signal: AbortSignal.timeout(250),
			});
			if (!response.ok) throw new Error("experiment_unavailable");
			return response.json<{ arm: string; run: string } | null>();
		};
		const [session, request, fingerprint] = await Promise.all([
			digest([provider, model, ctx.workspaceId, body.session_id || body.sessionId ? "session" : "cache", key]),
			digest([ctx.workspaceId, ctx.requestId]),
			digest([price.version, price.currency, price.effective_from, price.effective_to, price.rules.map(rule => JSON.stringify(rule)).sort()]),
		]);
		const assigned = await send({ action: "assign", stream: Boolean(ctx.stream), pair: JSON.stringify(pair), session, request, price: fingerprint,
			pinned: Boolean(ctx.routingDiagnostics?.stickyRouting?.hintedProvider) });
		if (!assigned || !["A", "B"].includes(assigned.arm)) return null;
		// The response body can finish after the original request scope has closed.
		const dispatch = captureBackgroundDispatcher();
		return {
			upstream: assigned.arm === "B" ? pair.challenger : pair.control,
			finish(ok, status, ms, tokens, ttft) {
				dispatch(send({ action: "record", request, run: assigned.run, ok, limited: status === 429,
					ttft: ttft != null && Number.isFinite(ttft) && ttft >= 0 ? Math.round(ttft) : null,
					ms: Math.max(0, Math.round(ms)), tokens: Number.isSafeInteger(tokens) && tokens >= 0 ? tokens : 0 }));
			},
		};
	} catch {
		// An unavailable controller cannot authorize B or prevent ordinary execution.
		return null;
	}
}
