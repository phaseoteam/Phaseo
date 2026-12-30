import type { SharedSession } from "@confidential.ai/c8s-verify/holder";
import { getBindings } from "@/runtime/env";
import { CONFIDENTIAL_AI_CONFIG } from "./config";
import { openSession } from "./holder";

const path = "/v1/chat/completions";

export const confidentialFetch: typeof fetch = async (input, init) => {
	if (String(input) !== CONFIDENTIAL_AI_CONFIG.baseUrl + path ||
		init?.method !== "POST" || typeof init.body !== "string") {
		throw new Error("confidential_ai_unsupported_request");
	}
	const namespace = getBindings().CONFIDENTIAL_AI_SESSIONS;
	if (!namespace) throw new Error("confidential_ai_unconfigured");
	const stub = namespace.get(namespace.idFromName("confidential-ai-v1"));
	const signal = init.signal ?? undefined;
	const response = await stub.fetch("https://session.internal/", { signal });
	if (!response.ok) throw new Error("confidential_ai_session_unavailable");
	const shared = await response.json<SharedSession>();
	const holder = await openSession(shared);
	try {
		const result = await holder.fetch(path, {
			method: "POST", headers: Array.from(new Headers(init.headers).entries()),
			body: init.body, signal,
		});
		return new Response(result.body, { status: result.status, headers: result.headersList });
	} catch (error) {
		// Retire a rejected channel for future requests. This one may already have run.
		if (holder.ended === "channel_error" || holder.ended === "expired") {
			await stub.fetch("https://session.internal/", { method: "POST", body: shared.sessionId }).catch(() => {});
		}
		throw error;
	} finally {
		holder.close();
	}
};
