import { chatActivity, observeSample } from "./fake-activity";
import type { Context } from "hono";
import * as z from "zod";
import type { Env } from "@/runtime/types";
import { fakeOperations, speechText, supportsFakeStream, type FakeOperation } from "@core/fake-provider-operations";
import { createSample, sampleMedia, sampleStatus } from "./fake-jobs";
import { sampleEvents } from "./fake-events";
import samples from "./fake-media.json";

const request = z.union([
	z.object({ action: z.literal("activity") }).strict(),
	z.object({ action: z.enum(["poll", "cancel", "content"]), id: z.string().uuid() }).strict(),
	z.object({
		operation: z.custom<FakeOperation>(key => typeof key === "string" && Object.hasOwn(fakeOperations, key) && key !== "chat.completions"),
		model: z.string().trim().min(1).max(500),
		deployment: z.string().min(1).max(500).optional(),
		prompt: z.string().trim().min(1).max(4096),
		chat: z.object({
			latencyMs: z.number().int().min(0).max(10000).default(120),
			tokensPerSecond: z.number().int().min(2).max(250).default(20),
			outcome: z.enum(["success", "error", "limit", "outage"]).default("success"),
		}).strict().optional(),
		direct: z.boolean().default(false),
		stream: z.boolean().default(false),
		scenario: z.enum(["success", "slow", "limit", "outage", "interrupt", "fail"]).default("success"),
	}).strict(),
]);

export async function simulateOperation(c: Context<Env>) {
	const user = c.req.header("x-simulator-user");
	if (!user || !/^[\w-]{1,128}$/.test(user)) return c.json({ error: "missing_actor" }, 403);
	const parsed = request.safeParse(await c.req.json().catch(() => null));
	if (!parsed.success) return c.json({ error: "invalid_simulation_request" }, 400);
	const input = parsed.data;
	const scope = "internal:fake-provider:" + user + ":";
	if ("action" in input) return input.action === "activity"
		? chatActivity(c, scope)
		: sampleStatus(c, scope, input.id, input.action);
	const started = Date.now();
	const response = await runSample(c, scope, input);
	return input.chat ? observeSample(c, scope, response, started, input) : response;
}

async function runSample(c: Context<Env>, scope: string, input: Exclude<z.infer<typeof request>, { action: string }>) {
	const { operation, model, prompt, stream, scenario } = input;
	const format = fakeOperations[operation];
	if ((input.direct && (scenario !== "success" || (operation !== "video.generation" && operation !== "music.generate"))) ||
		(stream && !supportsFakeStream(operation)) || (!stream && operation === "audio.realtime") ||
		(scenario === "interrupt" && !stream) || (scenario === "fail" && format !== "job")) {
		return c.json({ error: "unsupported_simulation_mode" }, 400);
	}
	if (input.chat) {
		await new Promise(resolve => setTimeout(resolve, input.chat!.latencyMs));
		if (input.chat.outcome === "error") return c.json({ error: { message: "Simulated provider error" } }, 500);
	}
	if (scenario === "limit" || input.chat?.outcome === "limit") {
		c.header("Retry-After", "2");
		return c.json({ error: { message: "Simulated rate limit" } }, 429);
	}
	if (scenario === "outage" || input.chat?.outcome === "outage") return c.json({ error: { message: "Simulated outage" } }, 503);
	if (!input.chat) await new Promise(resolve => setTimeout(resolve, scenario === "slow" ? 1200 : 120));
	// Chat consumes the sample directly so a simulated ID never enters its live job poller.
	if (input.direct) return sampleMedia(c, operation === "video.generation");
	if (format === "job" || operation.startsWith("files.")) return createSample(c, scope, input);
	if (format === "events" || format === "audio") return sampleEvents(c, operation, model, prompt, stream, scenario, input.chat?.tokensPerSecond);
	const meta = { id: crypto.randomUUID(), model, provider: "fake-provider", deployment: input.deployment };
	const tokens = Math.ceil(prompt.length / 4);
	const usage = { prompt_tokens: tokens, total_tokens: tokens };
	switch (operation) {
		case "images.generations":
		case "images.edits":
			return c.json({ ...meta, created: Math.floor(Date.now() / 1000),
				data: [{ mime_type: "image/webp", b64_json: operation === "images.edits" ? samples.edit : samples.image, revised_prompt: prompt }] });
		case "audio.transcription":
			return c.json({ text: speechText, language: "en", duration: 3.9 });
		case "audio.translations":
			return c.json({ text: speechText });
		case "embeddings": {
			const hashed = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(prompt));
			const embedding = Array.from(new Uint8Array(hashed), n => (n - 128) / 128);
			return c.json({ ...meta, object: "list", data: [{ object: "embedding", index: 0, embedding }], usage });
		}
		case "moderations": {
			const flagged = prompt.includes("[flag]");
			return c.json({ ...meta, results: [{ flagged, categories: { violence: flagged }, category_scores: { violence: flagged ? 0.99 : 0.01 } }] });
		}
		case "rerank": {
			const [query, ...items] = prompt.split("\n").filter(Boolean);
			if (!items.length) return c.json({ error: "missing_documents" }, 400);
			const terms = query.toLowerCase().split(/\s+/).slice(0, 64);
			const results = items.slice(0, 50).map((text, index) => ({ index, document: { text },
				relevance_score: terms.filter(term => text.toLowerCase().includes(term)).length / terms.length }));
			return c.json({ ...meta, object: "list", results: results.sort((a, b) => b.relevance_score - a.relevance_score), usage });
		}
		case "decisions":
			return c.json({ ...meta, answers: [{ type: "predicate", name: "allow", probability: prompt.includes("[deny]") ? 0.02 : 0.98 }],
				usage: { input_tokens: tokens, output_tokens: 1, total_tokens: tokens + 1 } });
		case "extractions": {
			const title = prompt.split("\n")[0];
			const output = Math.ceil(title.length / 4);
			return c.json({ ...meta, truncated: false,
				answers: { title: { type: "text", value: title, confidence: 0.98, p_null: 0.02 } },
				usage: { input_tokens: tokens, output_tokens: output, total_tokens: tokens + output } });
		}
		case "ocr":
			return c.json({ ...meta, pages: [{ index: 0, markdown: prompt, images: [] }], usage_info: { pages_processed: 1 } });
		case "parse":
			return c.json({ ...meta, object: "parse", pages: [{ type: "markdown", index: 0, markdown: { content: prompt, images: [] } }] });
		default:
			return c.json({ error: "unsupported_operation" }, 400);
	}
}
