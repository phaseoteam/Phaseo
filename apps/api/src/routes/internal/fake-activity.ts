import type { ChatSample } from "@core/fake-provider-operations";
import type { Context } from "hono";
import type { Env } from "@/runtime/types";

// Separate from request facts, analytics queues and public reporting. One immutable
// key per send avoids lost updates from simultaneous comparison panes.
export async function chatActivity(c: Context<Env>, scope: string) {
	const store = c.env.GATEWAY_CACHE;
	if (!store) return c.json({ error: "simulation_unavailable" }, 503);
	const page = await store.list<ChatSample>({ prefix: scope + "chat:", limit: 100 });
	return c.json({ data: page.keys.flatMap(key => key.metadata ? [key.metadata] : []) });
}

export function observeSample(c: Context<Env>, scope: string, response: Response, started: number,
	input: Pick<ChatSample, "model" | "operation" | "stream">) {
	const store = c.env.GATEWAY_CACHE;
	if (!store || !response.body) return response;
	const reader = response.body.getReader();
	const decoder = new TextDecoder();
	let firstMs: number | null = null;
	let outputTokens = 0;
	let finished = false;
	const save = async (cancelled: boolean) => {
		if (finished) return;
		finished = true;
		const metadata: ChatSample = {
			model: input.model.slice(0, 150), operation: input.operation, stream: input.stream, status: response.status,
			started, durationMs: Date.now() - started, firstMs, outputTokens, cancelled,
		};
		const key = scope + "chat:" + (9999999999999 - started) + ":" + crypto.randomUUID();
		try {
			await store.put(key, "", { expirationTtl: 86400, metadata });
		} catch {
			console.warn("[fake-provider] unable to save private chat sample");
		}
	};

	// The generator emits one complete event per pull. Do not tee or buffer the
	// stream, which would turn a cancelled test into a successful background run.
	const body = new ReadableStream<Uint8Array>({
		async pull(controller) {
			try {
				const { done, value } = await reader.read();
				if (done) {
					await save(false);
					controller.close();
					return;
				}
				const textStream = input.operation === "responses" && input.stream && response.ok;
				if (!textStream || decoder.decode(value).startsWith("event: response.output_text.delta\n")) {
					firstMs ??= Date.now() - started;
					if (textStream) outputTokens++;
				}
				controller.enqueue(value);
			} catch (error) {
				await save(true);
				controller.error(error);
			}
		},
		async cancel(reason) {
			await Promise.all([save(true), reader.cancel(reason)]);
		},
	});
	return new Response(body, { status: response.status, headers: response.headers });
}
