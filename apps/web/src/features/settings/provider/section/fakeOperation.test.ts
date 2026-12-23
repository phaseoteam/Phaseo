import { afterEach, expect, it, vi } from "vitest";
import { fetchInternalWebApiResponse } from "@/lib/web-api/client";
import { runOperation, type FakeOperation } from "./fakeOperation";

vi.mock("@/lib/web-api/client", () => ({ fetchInternalWebApiResponse: vi.fn() }));
const send = vi.mocked(fetchInternalWebApiResponse);
afterEach(() => { vi.useRealTimers(); send.mockReset(); });
function run(operation: FakeOperation, signal = new AbortController().signal) {
	return runOperation(null, { model: "lab/sample", deployment: "test", operation, scenario: "success",
		prompt: "test", stream: operation !== "video.generation" }, signal, vi.fn(), vi.fn());
}

it("cancels the submitted job even if the user stops while waiting for a job id", async () => {
	const controller = new AbortController();
	send.mockResolvedValueOnce(Response.json({ id: "job" })).mockResolvedValueOnce(Response.json({ status: "cancelled" }));
	const pending = run("video.generation", controller.signal);
	controller.abort();
	await expect(pending).rejects.toThrow();
	expect(send).toHaveBeenCalledTimes(2);
	expect(JSON.parse(String(send.mock.calls[1][2]?.body))).toEqual({ id: "job", action: "cancel" });
});

it("fetches video content only when the job has completed", async () => {
	vi.useFakeTimers();
	send.mockResolvedValueOnce(Response.json({ id: "job" }))
		.mockResolvedValueOnce(Response.json({ status: "in_progress", progress: 55 }))
		.mockResolvedValueOnce(Response.json({ status: "completed", progress: 100 }))
		.mockResolvedValueOnce(new Response("sample", { headers: { "Content-Type": "video/mp4" } }));
	const pending = run("video.generation");
	await vi.advanceTimersByTimeAsync(1000);
	const sample = await pending;
	expect(sample.media?.type).toBe("video/mp4");
	expect(send.mock.calls.map(call => JSON.parse(String(call[2]?.body)).action)).toEqual([undefined, "poll", "poll", "content"]);
});

it("rejects truncated audio before offering playback", async () => {
	send.mockResolvedValueOnce(new Response("mp3", { headers: { "x-sample-bytes": "2000" } }));
	await expect(run("audio.speech")).rejects.toThrow("incomplete");
});

it.each(["messages", "responses", "audio.realtime"] as const)("requires a terminal %s event", async operation => {
	send.mockResolvedValueOnce(new Response('event: response.created\ndata: {"type":"response.created"}\n\n',
		{ headers: { "Content-Type": "text/event-stream" } }));
	await expect(run(operation)).rejects.toThrow("incomplete_stream");
});
