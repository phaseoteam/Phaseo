import type { Env } from "@/env";
import { PRIVATE_NO_STORE_HEADERS } from "@/http/cache";
import { readLimitedText } from "@/http/readLimitedText";
import { getAdminUser, isCrossSiteBrowserRequest } from "@/auth/admin";

// Use the operator-configured gateway only. No catalogue, credentials, routing
// preferences, user headers or redirects may choose a simulation destination.
export async function proxySimulation(
	request: Request,
	env: Env,
	path: "/simulate" | "/chat/completions",
	simulation?: string,
): Promise<Response> {
	const admin = isCrossSiteBrowserRequest(request) ? null : await getAdminUser(request, env);
	if (!admin) {
		return Response.json({ error: "forbidden" }, { status: 403, headers: PRIVATE_NO_STORE_HEADERS });
	}
	const origin = env.GATEWAY_API_ORIGIN?.trim();
	const token = env.GATEWAY_INTERNAL_TEST_TOKEN?.trim();
	if (!origin || !token || token.length < 32) return Response.json({ error: "simulation_unavailable" }, { status: 503, headers: PRIVATE_NO_STORE_HEADERS });
	const body = simulation ?? await readLimitedText(request, 32768).catch(() => null);
	if (body == null) return Response.json({ error: "payload_too_large" }, { status: 413, headers: PRIVATE_NO_STORE_HEADERS });
	try {
		const upstream = await fetch(new URL("/internal/fake-provider" + path, origin), {
			method: "POST",
			redirect: "manual",
			headers: { "Content-Type": "application/json", Authorization: "Bearer " + token, "x-simulator-user": admin.id },
			body,
			signal: request.signal,
		});
		if (upstream.status >= 300 && upstream.status < 400) {
			return Response.json({ error: "simulation_unavailable" }, { status: 502, headers: PRIVATE_NO_STORE_HEADERS });
		}
		const headers = new Headers(PRIVATE_NO_STORE_HEADERS);
		for (const name of ["content-type", "retry-after", "x-sample-bytes"]) {
			const value = upstream.headers.get(name);
			if (value) headers.set(name, value);
		}
		return new Response(upstream.body, { status: upstream.status, headers });
	} catch {
		return Response.json({ error: "simulation_unavailable" }, { status: 502, headers: PRIVATE_NO_STORE_HEADERS });
	}
}

const operations: Record<string, string> = {
	"/responses": "responses",
	"/images/generations": "images.generations",
	"/images/edits": "images.edits",
	"/videos": "video.generation",
	"/audio/speech": "audio.speech",
	"/audio/transcriptions": "audio.transcription",
	"/audio/translations": "audio.translations",
	"/music/generations": "music.generate",
	"/embeddings": "embeddings",
	"/moderations": "moderations",
	"/decisions": "decisions",
	"/ocr": "ocr",
	"/rerank": "rerank",
};

function samplePrompt(body: Record<string, unknown>, operation: string) {
	if (operation === "ocr") return "Simulated text from a sample document.";
	if (operation === "rerank" && typeof body.query === "string" && Array.isArray(body.documents)) {
		return [body.query, ...body.documents.slice(0, 50)]
			.filter(value => typeof value === "string")
			.map(value => value.trim().replace(/[\r\n]+/g, " ")).join("\n").slice(0, 4096);
	}
	let input = body.input ?? body.prompt;
	if (Array.isArray(input)) {
		const user = input.slice().reverse().find(item => item?.role === "user");
		const content = user ? user.content : input;
		input = Array.isArray(content)
			? content.map(part => typeof part === "string" ? part : part?.type === "input_text" ? part.text : "")
				.filter(text => typeof text === "string" && text.trim()).join("\n")
			: content;
	}
	return (typeof input === "string" && input.trim()) ? input.trim().slice(0, 4096) : "Sample attachment";
}

export function simulateChatRequest(request: Request, env: Env, path: string, body?: Record<string, unknown>) {
	const provider = body?.provider;
	if (!body || !provider || typeof provider !== "object" || !("only" in provider)) return null;
	const { only } = provider;
	const isFake = (id: unknown) => typeof id === "string" && id.trim().toLowerCase() === "fake-provider";
	if (!(Array.isArray(only) ? only.some(isFake) : isFake(only))) return null;
	const operation = operations[path];
	if (!Array.isArray(only) || only.length !== 1 || !operation || typeof body.model !== "string" || body.model.length > 500) {
		return Response.json({ error: "invalid_simulation_request" }, { status: 400, headers: PRIVATE_NO_STORE_HEADERS });
	}
	// Keep chat history, tools, uploads, routing preferences and system instructions out of the sample.
	return proxySimulation(request, env, "/simulate", JSON.stringify({
		operation,
		chat: body.simulation ?? {},
		model: body.model,
		prompt: samplePrompt(body, operation),
		stream: body.stream === true,
		...(operation === "video.generation" || operation === "music.generate" ? { direct: true } : {}),
	}));
}
