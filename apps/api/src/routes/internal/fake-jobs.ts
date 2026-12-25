import type { Context } from "hono";
import type { Env } from "@/runtime/types";
import type { FakeOperation } from "@core/fake-provider-operations";
import samples from "./fake-media.json";

type Simulation = {
	operation: FakeOperation;
	model: string;
	scenario: string;
	prompt: string;
};
type Job = { id: string; model: string; object: "3d" | "video" | "music" | "batch"; start: number; duration: number; fail: boolean };
type FileInfo = { id: string; object: "file"; filename: string; bytes: number; created_at: number };
const ttl = 600;

// Only job metadata and explicitly submitted test files live in this namespace.
// No provider callbacks, public async operations or settlement work are scheduled.
export async function createSample(c: Context<Env>, scope: string, input: Simulation) {
	const store = c.env.GATEWAY_CACHE;
	if (!store) return c.json({ error: "simulation_unavailable" }, 503);
	const { operation, model, scenario, prompt } = input;
	if (operation === "files.upload") {
		const file: FileInfo = {
			id: crypto.randomUUID(), object: "file", filename: "example.txt",
			bytes: new TextEncoder().encode(prompt).length, created_at: Math.floor(Date.now() / 1000),
		};
		await store.put(scope + "file:" + file.id, prompt, { expirationTtl: ttl, metadata: file });
		return c.json(file);
	}
	if (operation === "files.list") {
		const { keys } = await store.list<FileInfo>({ prefix: scope + "file:", limit: 50 });
		return c.json({ object: "list", data: keys.map(k => k.metadata) });
	}
	if (operation === "files.retrieve") {
		if (!/^[a-f0-9-]{36}$/.test(prompt)) return c.json({ error: "invalid_file_id" }, 400);
		const file = await store.getWithMetadata<FileInfo>(scope + "file:" + prompt);
		if (file.value == null) return c.json({ error: "file_not_found" }, 404);
		return c.json({ ...file.metadata, content: file.value });
	}
	const job: Job = {
		id: crypto.randomUUID(), model, object: operation === "3d.generate" ? "3d" : operation === "video.generation" ? "video" : operation === "music.generate" ? "music" : "batch",
		start: Date.now(), duration: scenario === "slow" ? 9000 : 2200, fail: scenario === "fail",
	};
	await store.put(scope + "job:" + job.id, JSON.stringify(job), { expirationTtl: ttl });
	return c.json({ ...describe(job), status: "queued", progress: 0 }, 202);
}

function describe(job: Job) {
	return { id: job.id, model: job.model, object: job.object, provider: "fake-provider", created_at: Math.floor(job.start / 1000) };
}

export async function sampleStatus(c: Context<Env>, scope: string, id: string, action: "poll" | "cancel" | "content") {
	const store = c.env.GATEWAY_CACHE;
	if (!store) return c.json({ error: "simulation_unavailable" }, 503);
	const key = scope + "job:" + id;
	const job = await store.get<Job>(key, "json");
	if (!job) return c.json({ error: "job_not_found" }, 404);
	const progress = Math.min(100, Math.max(0, Math.floor((Date.now() - job.start) * 100 / job.duration)));
	// Separate marker avoids overwriting the newly created job within KV's write window.
	let cancelled = await store.get(key + ":cancelled") === "true";
	if (action === "cancel" && !cancelled && progress < 100) {
		await store.put(key + ":cancelled", "true", { expirationTtl: ttl });
		cancelled = true;
	}
	const status = cancelled ? "cancelled" : progress === 100 ? (job.fail ? "failed" : "completed") : "in_progress";
	if (action !== "content") return c.json({ ...describe(job), status, progress: cancelled ? 0 : progress });
	if (status !== "completed") return c.json({ error: "content_unavailable", status }, 409);
	if (job.object === "batch") {
		const results = [1, 2, 3].map(i => ({ custom_id: "sample-" + i, response: { status_code: 200,
			body: { model: job.model, choices: [{ message: { role: "assistant", content: "Sample reply " + i } }] } }, error: null }));
		return c.body(results.map(row => JSON.stringify(row)).join("\n") + "\n", 200, { "Content-Type": "application/x-ndjson" });
	}
	if (job.object === "3d") return c.json({ format: "glb", url: "https://example.invalid/sample.glb" });
	return sampleMedia(c, job.object === "video");
}

export function sampleMedia(c: Context<Env>, video: boolean) {
	const bytes = Uint8Array.from(atob(video ? samples.video : samples.music), ch => ch.charCodeAt(0));
	return c.body(bytes, 200, { "Content-Type": video ? "video/mp4" : "audio/mpeg" });
}
