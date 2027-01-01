import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import * as z from "zod";
import type { Env } from "@/runtime/types";
import { simulateOperation } from "./fake-operation";
import { authorized } from "./test-auth";

// A terminal, private upstream. Model IDs are labels only. This endpoint never
// resolves a provider, opens a network connection or creates a billing record.
export const fakeProviderRoutes = new Hono<Env>();

const input = z.object({
	model: z.string().trim().min(1).max(500),
	deployment: z.string().min(1).max(500).optional(),
	messages: z.array(z.object({
		role: z.enum(["user", "assistant", "system"]),
		content: z.string().min(1).max(4096),
	}).strict()).min(1).max(16),
	stream: z.boolean().default(false),
	stream_options: z.object({ include_usage: z.boolean() }).strict().optional(),
	max_tokens: z.number().int().positive().max(4096).optional(),
	scenario: z.enum(["success", "slow", "json", "tool", "limit", "outage", "interrupt"]).default("success"),
}).strict();

const wait = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms));

fakeProviderRoutes.use("*", async (c, next) => {
	c.header("Cache-Control", "private, no-store, no-transform");
	if (!authorized(c)) return c.json({ error: "unauthorized" }, 401);
	await next();
}, bodyLimit({ maxSize: 32768 }));

fakeProviderRoutes.post("/simulate", simulateOperation);

fakeProviderRoutes.post("/chat/completions", async (c) => {
	const parsed = input.safeParse(await c.req.json().catch(() => null));
	if (!parsed.success || (!parsed.data.stream && (parsed.data.scenario === "interrupt" || parsed.data.stream_options))) {
		return c.json({ error: { message: "Invalid simulation request", type: "invalid_request_error" } }, 400);
	}
	const { model, messages, scenario, stream, stream_options, max_tokens } = parsed.data;
	if (scenario === "limit") {
		c.header("Retry-After", "2");
		return c.json({ error: { message: "Simulated rate limit", type: "rate_limit_error" } }, 429);
	}
	if (scenario === "outage") return c.json({ error: { message: "Simulated outage", type: "server_error" } }, 503);

	const meta = { id: "chatcmpl-fake-" + crypto.randomUUID(), created: Math.floor(Date.now() / 1000), model, deployment: parsed.data.deployment };
	const prompt = messages.at(-1)!.content;
	const tool = scenario === "tool";
	const output = tool ? JSON.stringify({ query: prompt.slice(0, 128) })
		: scenario === "json" ? JSON.stringify({ simulated: true, model, prompt: prompt.slice(0, 256) })
		: "Fake Provider received your request for " + model + ". Simulated reply to “" + prompt.slice(0, 256) + "”.";
	// Count deterministic four-character units, preserving Unicode across chunks.
	const units = output.match(/[\s\S]{1,4}/gu)!;
	const parts = units.slice(0, Math.min(max_tokens ?? 128, 128));
	const truncated = parts.length < units.length;
	const finish = truncated ? "length" : tool ? "tool_calls" : "stop";
	const prompt_tokens = messages.reduce((n, m) => n + Math.ceil(Array.from(m.content).length / 4), 0);
	const usage = { prompt_tokens, completion_tokens: parts.length, total_tokens: prompt_tokens + parts.length };
	const call = { id: "call_" + crypto.randomUUID(), type: "function" };
	const delay = scenario === "slow" ? 100 : 32;
	await wait(scenario === "slow" ? 900 : 100);
	if (!stream) {
		await wait(delay * parts.length);
		const message = tool
			? { role: "assistant", content: null, tool_calls: [{ ...call, function: { name: "lookup", arguments: parts.join("") } }] }
			: { role: "assistant", content: parts.join("") };
		return c.json({ ...meta, object: "chat.completion", choices: [{ index: 0, message, finish_reason: finish }], usage });
	}

	const encoder = new TextEncoder();
	const frame = (choices: unknown[], totals?: typeof usage) => encoder.encode(
		"data: " + JSON.stringify({ ...meta, object: "chat.completion.chunk", choices, usage: totals }) + "\n\n",
	);
	const delta = (value: unknown, reason: string | null = null) => frame([{ index: 0, delta: value, finish_reason: reason }]);
	let index = 0;
	let cancelled = false;
	const body = new ReadableStream<Uint8Array>({
		start(controller) {
			controller.enqueue(delta({ role: "assistant", ...(tool
				? { tool_calls: [{ index: 0, ...call, function: { name: "lookup", arguments: "" } }] }
				: { content: "" }) }));
		},
		async pull(controller) {
			await wait(delay);
			if (cancelled) return;
			const part = parts[index++];
			controller.enqueue(delta(tool ? { tool_calls: [{ index: 0, function: { arguments: part } }] } : { content: part }));
			if (scenario === "interrupt" && index >= Math.min(3, parts.length)) {
				controller.close(); // Deliberately omit the finish event and [DONE].
			} else if (index === parts.length) {
				controller.enqueue(delta({}, finish));
				if (stream_options?.include_usage) controller.enqueue(frame([], usage));
				controller.enqueue(encoder.encode("data: [DONE]\n\n"));
				controller.close();
			}
		},
		cancel() { cancelled = true; },
	});
	return c.body(body, 200, { "Content-Type": "text/event-stream; charset=utf-8" });
});
