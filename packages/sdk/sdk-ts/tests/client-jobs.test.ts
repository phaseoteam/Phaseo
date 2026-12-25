import { afterEach, describe, expect, expectTypeOf, test, vi } from "vitest";
import { Phaseo, JobFailedError, JobTimeoutError, JobCancelledError } from "../src/index.js";

afterEach(() => vi.useRealTimers());

function setup(responses: unknown[]) {
  const fetchImpl = vi.fn(async () => new Response(JSON.stringify(responses.shift()), {
    headers: { "Content-Type": "application/json" },
  }));
  const client = new Phaseo({ apiKey: "test", baseUrl: "https://example.test/v1", fetchImpl });
  // Lifecycle lookup is separately tested; don't add unrelated HTTP requests here.
  vi.spyOn(client as any, "withLifecycleGuard").mockImplementation((_req: unknown, run: () => unknown) => run());
  return { client, fetchImpl };
}

describe("generation lifecycle conveniences", () => {
  test("failure errors preserve concrete response types after kind narrowing", async () => {
    const response = { id: "batch_1", status: "failed", billing: { state: "void" }, request_counts: { failed: 2 } };
    const { client } = setup([response]);
    try {
      await client.batches.createAndWait({ model: "test" } as any);
      expect.fail("Expected a failed batch");
    } catch (error: unknown) {
      expect(error).toBeInstanceOf(JobFailedError);
      if (!(error instanceof JobFailedError) || !error.isKind("batch")) throw error;
      expectTypeOf(error.response.request_counts?.failed).toEqualTypeOf<number | undefined>();
      expect(error.response.billing?.state).toBe("void");
      expect(error.response.request_counts?.failed).toBe(2);
      expect(error.isKind("music")).toBe(false);
    }
  });
  test.each(["music", "video", "batch"] as const)("%s returns inline completion without polling", async (kind) => {
    const output = { id: "job_1", status: "completed", output: [{ audio_url: "https://asset.test/song" }], billing: { state: "settled" } };
    const { client, fetchImpl } = setup([output]);
    const result = kind === "music" ? await client.music.generateAndWait({ model: "test", prompt: "song" })
      : kind === "video" ? await client.videos.generateAndWait({ model: "test", prompt: "clip" })
      : await client.batches.createAndWait({ model: "test" } as any);
    expect(result).toEqual(output);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  test.each(["music", "video", "batch"] as const)("%s submits once and polls until completed", async (kind) => {
    vi.useFakeTimers();
    const { client, fetchImpl } = setup([
      { id: "job_1", status: "queued" }, { id: "job_1", status: "in_progress" },
      { id: "job_1", status: "completed", usage: { requests: 1 } },
    ]);
    const onPoll = vi.fn();
    const options = { intervalMs: 250, onPoll };
    const pending = kind === "music" ? client.music.generateAndWait({ model: "test", prompt: "song" }, options)
      : kind === "video" ? client.videos.generateAndWait({ model: "test", prompt: "clip" }, options)
      : client.batches.createAndWait({ model: "test" } as any, options);
    await vi.advanceTimersByTimeAsync(500);
    expect((await pending).status).toBe("completed");
    const calls = fetchImpl.mock.calls as unknown as Array<[string, RequestInit]>;
    expect(calls.map((call) => call[1].method)).toEqual(["POST", "GET", "GET"]);
    const path = kind === "music" ? "music/generate" : kind === "video" ? "videos" : "batches";
    expect(calls[1][0]).toBe(`https://example.test/v1/${path}/job_1`);
    expect(onPoll.mock.calls.map(([job]) => job.status)).toEqual(["queued", "in_progress", "completed"]);
  });

  test.each(["failed", "cancelled", "expired"])("submit-and-wait raises a structured %s error", async (status) => {
    const response = { id: "job_1", status, error: { message: "Provider error" } };
    const { client } = setup([response]);
    await expect(client.videos.generateAndWait({ model: "test", prompt: "clip" })).rejects.toMatchObject({
      name: "JobFailedError", jobId: "job_1", response,
    });
  });

  test("wait returns failed jobs for inspection and never resubmits", async () => {
    const { client, fetchImpl } = setup([{ id: "job_1", status: "failed" }]);
    expect((await client.music.wait("job_1")).status).toBe("failed");
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  test("timeout retains the ID and last response, with no further polling", async () => {
    vi.useFakeTimers();
    const { client, fetchImpl } = setup([{ id: "job_1", status: "queued" }]);
    const result = client.music.wait("job_1", { timeoutMs: 100, intervalMs: 250 }).catch((error) => error);
    await vi.advanceTimersByTimeAsync(100);
    const error = await result;
    expect(error).toBeInstanceOf(JobTimeoutError);
    expect(error.jobId).toBe("job_1");
    expect(error.lastResponse.status).toBe("queued");
    await vi.advanceTimersByTimeAsync(10_000);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  test("timeout also bounds a stuck status request", async () => {
    vi.useFakeTimers();
    const client = new Phaseo({ apiKey: "test", fetchImpl: () => new Promise(() => {}) });
    const result = client.videos.wait("job_1", { timeoutMs: 100 }).catch((error) => error);
    await vi.advanceTimersByTimeAsync(100);
    expect(await result).toBeInstanceOf(JobTimeoutError);
  });

  test("local abort preserves the job and does not send remote cancellation", async () => {
    const { client, fetchImpl } = setup([{ id: "job_1", status: "queued" }]);
    const controller = new AbortController();
    const result = client.videos.wait("job_1", {
      signal: controller.signal, onPoll: () => { controller.abort(); },
    }).catch((error) => error);
    expect(await result).toBeInstanceOf(JobCancelledError);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  test("pre-aborted or invalid waits never submit a paid generation", async () => {
    const { client, fetchImpl } = setup([]);
    await expect(client.music.generateAndWait({ model: "test", prompt: "song" }, { timeoutMs: NaN })).rejects.toThrow("finite positive");
    await expect(client.music.generateAndWait({ model: "test", prompt: "song" }, { signal: AbortSignal.abort() })).rejects.toThrow();
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  test("HTTP errors propagate without retrying submission", async () => {
    const { client, fetchImpl } = setup([]);
    fetchImpl.mockImplementation(async () => new Response(JSON.stringify({ error: "quota" }), { status: 429 }));
    await expect(client.music.generateAndWait({ model: "test", prompt: "song" })).rejects.toMatchObject({ status: 429, body: { error: "quota" } });
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });
});

test("3D jobs submit once and fetch a signed link separately", async () => {
  const job = { id: "3d_test", model: "tencent/hy-3d-3.6" };
  const link = { format: "glb", url: "https://files.example.com/a.glb" };
  const { client, fetchImpl } = setup([{ ...job, status: "queued" }, { ...job, status: "completed" }, link]);
  const result = await client.threeD.generateAndWait({ model: job.model, prompt: "A teapot" }, { intervalMs: 250 });
  expect(result.status).toBe("completed");
  expect(await client.threeD.content(result.id)).toEqual(link);
  expect(fetchImpl.mock.calls.map(call => String((call as unknown[])[0]))).toEqual(
    ["/3d", "/3d/3d_test", "/3d/3d_test/content"].map(path => "https://example.test/v1" + path));
});
