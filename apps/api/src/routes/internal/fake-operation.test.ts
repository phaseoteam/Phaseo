import { afterEach, expect, it, vi } from "vitest";
import { fakeOperations } from "@core/fake-provider-operations";
import { fakeProviderRoutes } from "./fake-provider";

const token = crypto.randomUUID();
const store = new Map<string, { value: string; metadata: unknown }>();
const env = {
	GATEWAY_INTERNAL_TEST_TOKEN: token,
	GATEWAY_CACHE: {
		put: async (key: string, value: string, options: KVNamespacePutOptions) => {
			expect(options.expirationTtl).toBe(key.includes(":chat:") ? 86400 : 600);
			store.set(key, { value, metadata: options.metadata });
		},
		get: async (key: string, type?: string) => {
			const data = store.get(key);
			return data ? type === "json" ? JSON.parse(data.value) : data.value : null;
		},
		list: async ({ prefix, limit }: { prefix: string; limit: number }) => ({ keys: [...store].filter(([key]) => key.startsWith(prefix)).slice(0, limit).map(([, row]) => row) }),
		getWithMetadata: async (key: string) => store.get(key) ?? { value: null },
	},
};

function send(body: object, user = "admin", bearer = token) {
	return fakeProviderRoutes.request("/simulate", {
		method: "POST", body: JSON.stringify(body), headers: { authorization: "Bearer " + bearer, "x-simulator-user": user },
	}, env as never);
}
const input = { model: "lab/any", prompt: "query\nquery document\nother document" };
afterEach(() => { store.clear(); vi.restoreAllMocks(); });

it("rejects invalid operations, unsupported modes and missing credentials", async () => {
	const video = { ...input, operation: "video.generation" };
	expect((await send(video, "admin", "wrong")).status).toBe(401);
	expect((await send(video, "")).status).toBe(403);
	for (const patch of [{ stream: true }, { operation: "unknown" }, { operation: "constructor" }, { url: "https://example.invalid" }, { scenario: "interrupt" }]) {
		expect((await send({ ...video, ...patch })).status).toBe(400);
	}
	expect(store.size).toBe(0);
});

it.each(["images.generations", "images.edits"])("returns decodable WebP bytes for %s", async operation => {
	const response = await send({ ...input, operation });
	const payload = await response.json<any>();
	expect(atob(payload.data[0].b64_json).slice(8, 12)).toBe("WEBP");
	expect(response.headers.get("cache-control")).toContain("no-store");
});

it("streams the same MP3 as buffered speech and identifies truncated audio", async () => {
	const audio = { ...input, operation: "audio.speech" };
	const buffered = await send(audio);
	expect(buffered.headers.get("content-type")).toBe("audio/mpeg");
	const stream = await send({ ...audio, stream: true });
	const full = await buffered.arrayBuffer();
	expect(await stream.arrayBuffer()).toEqual(full);
	const partial = await send({ ...audio, stream: true, scenario: "interrupt" });
	expect((await partial.arrayBuffer()).byteLength).toBeLessThan(Number(partial.headers.get("x-sample-bytes")));
});

it.each(["video.generation", "music.generate", "batch"])("isolates and completes %s jobs", async operation => {
	const clock = vi.spyOn(Date, "now").mockReturnValue(100000);
	const created = await send({ ...input, operation });
	expect(created.status).toBe(202);
	const { id } = await created.json<any>();
	const content = { action: "content", id };
	expect((await send(content)).status).toBe(409);
	expect((await send({ action: "cancel", id }, "other-admin")).status).toBe(404);
	clock.mockReturnValue(101000);
	expect(await (await send({ id, action: "poll" })).json()).toMatchObject({ status: "in_progress" });
	clock.mockReturnValue(103000);
	expect(await (await send({ id, action: "cancel" })).json()).toMatchObject({ status: "completed" });
	expect((await send(content, "other-admin")).status).toBe(404);
	const result = await send(content);
	if (operation === "video.generation") expect((await result.text()).slice(4, 8)).toBe("ftyp");
	else if (operation === "batch") expect((await result.text()).trim().split("\n")).toHaveLength(3);
	else expect(result.headers.get("content-type")).toBe("audio/mpeg");
});

it.each(["failed", "cancelled"])("keeps %s jobs terminal", async status => {
	const clock = vi.spyOn(Date, "now").mockReturnValue(100000);
	const created = await send({ ...input, operation: "video.generation", scenario: "fail" });
	const { id } = await created.json<any>();
	if (status === "cancelled") await send({ id, action: "cancel" });
	clock.mockReturnValue(110000);
	expect(await (await send({ id, action: "poll" })).json()).toMatchObject({ status });
	expect((await send({ id, action: "content" })).status).toBe(409);
});

it("lists and reads files only for the submitting admin", async () => {
	const file = await (await send({ ...input, operation: "files.upload" })).json<any>();
	const get = { ...input, operation: "files.retrieve", prompt: file.id };
	const list = { ...input, operation: "files.list" };
	expect((await send(get, "other")).status).toBe(404);
	expect(await (await send(list, "other")).json()).toMatchObject({ data: [] });
	expect(await (await send(list)).json()).toMatchObject({ data: [file] });
	expect(await (await send(get)).json()).toMatchObject({ content: input.prompt });
});

it.each(Object.entries(fakeOperations).filter(([op, format]) => format === "json" && !op.startsWith("files.")))
	("produces JSON for %s", async operation => {
		const response = await send({ ...input, operation });
		expect(response.status).toBe(200);
		expect(await response.json()).not.toHaveProperty("error");
	});

it.each([["video.generation", "video/mp4"], ["music.generate", "audio/mpeg"]])(
	"returns direct %s media for chat without creating a job", async (operation, type) => {
		const sample = await send({ ...input, operation, direct: true });
		expect(sample.status).toBe(200);
		expect(sample.headers.get("content-type")).toBe(type);
		expect((await sample.arrayBuffer()).byteLength).toBeGreaterThan(1000);
		expect(store.size).toBe(0);
	},
);

it("restricts direct downloads to successful video and music samples", async () => {
	expect((await send({ ...input, operation: "batch", direct: true })).status).toBe(400);
	expect((await send({ ...input, operation: "music.generate", direct: true, scenario: "fail" })).status).toBe(400);
});

it("records completed streams separately for each admin without retaining request content", async () => {
	const activity = async (user = "admin") => (await (await send({ action: "activity" }, user)).json<any>()).data;
	const response = await send({ ...input, operation: "responses", chat: { latencyMs: 15, tokensPerSecond: 200 }, stream: true });
	const text = await response.text();
	expect(text).toContain("response.completed");
	const rows = await activity();
	expect(rows).toHaveLength(1);
	expect(rows[0]).toMatchObject({ model: input.model, operation: "responses", stream: true, cancelled: false, status: 200 });
	expect(rows[0].outputTokens).toBe((text.match(/event: response.output_text.delta/g) ?? []).length);
	expect(rows[0].durationMs).toBeGreaterThan(rows[0].firstMs);
	expect(JSON.stringify(rows)).not.toContain("query");
	expect(await activity("other")).toEqual([]);
	await (await send({ ...input, operation: "responses" })).text();
	expect(await activity()).toHaveLength(1);
});

it.each([["limit", 429], ["outage", 503], ["error", 500]])("captures %s failures without creating media jobs", async (outcome, status) => {
	const res = await send({ ...input, operation: "video.generation", direct: true, chat: { outcome, latencyMs: 0 } });
	expect(res.status).toBe(status);
	await res.text();
	expect(store.size).toBe(1);
	expect(Array.from(store.values())[0]).toMatchObject({ metadata: { status } });
});

it("rejects unsafe pacing, tracks cancellation and never stores an invalid test", async () => {
	for (const chat of [{ latencyMs: -1 }, { latencyMs: 10001 }, { tokensPerSecond: 0 }, { tokensPerSecond: 251 }, { outcome: "unknown" }]) {
		expect((await send({ ...input, operation: "responses", chat })).status).toBe(400);
	}
	expect(store.size).toBe(0);
	const response = await send({ ...input, operation: "responses", stream: true, chat: { latencyMs: 0 } });
	const reader = response.body!.getReader();
	await reader.read();
	await reader.cancel();
	expect(Array.from(store.values())[0].metadata).toMatchObject({ cancelled: true });
});
