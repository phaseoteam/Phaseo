import { beforeEach, expect, test, vi } from "vitest";
import { readThreeD } from "./three-d";

const mocks = vi.hoisted(() => ({
	read: vi.fn(), mark: vi.fn(), capture: vi.fn(), release: vi.fn(), download: vi.fn(),
	poll: vi.fn(), from: vi.fn(), sync: vi.fn(),
}));
vi.mock("@pipeline/index", () => ({ makeEndpointHandler: vi.fn() }));
vi.mock("../../utils", () => ({ withRuntime: vi.fn(() => vi.fn()) }));
vi.mock("@pipeline/before/guards", () => ({ guardAuth: async () => ({ value: { workspaceId: "workspace" } }) }));
vi.mock("@/runtime/env", () => ({ getSupabaseAdmin: () => ({ from: mocks.from }) }));
vi.mock("@core/async-operations", () => ({ getAsyncOperation: mocks.read, markAsyncOperationBilled: mocks.mark }));
vi.mock("@core/wallet-reservations", () => ({
	captureWalletReservation: mocks.capture, releaseWalletReservation: mocks.release,
}));
vi.mock("@core/workspace-usage-rollups", () => ({ syncWorkspaceUsageRollupForRequest: mocks.sync }));
vi.mock("@providers/openrouter/three-d", () => ({ pollThreeD: mocks.poll, threeDDownload: mocks.download }));

const id = "3d_" + crypto.randomUUID();
const read = (content = false) => readThreeD(new Request("https://example.com/v1/3d/" + id + (content ? "/content" : "")), content);
const job = { workspaceId: "workspace", internalId: id, kind: "3d", nativeId: "3d-native",
	provider: "openrouter", model: "model", requestId: "request", status: "queued",
	meta: { amount: 100, reservationId: "hold", meters: { text_to_3d: 1 }, lines: [] } };

beforeEach(() => {
	vi.resetAllMocks();
	const query = { update: vi.fn().mockReturnThis(), eq: vi.fn().mockReturnThis(),
		is: vi.fn().mockReturnThis(), select: vi.fn().mockReturnThis(),
		maybeSingle: vi.fn().mockResolvedValue({ data: { id: 1, created_at: "2026-12-25" } }) };
	mocks.from.mockReturnValue(query);
	mocks.capture.mockResolvedValue({ applied: true, status: "captured" });
	mocks.release.mockResolvedValue({ applied: true, status: "released" });
});

test("unknown jobs never reach the provider", async () => {
	expect((await read(true)).status).toBe(404);
	expect(mocks.read).toHaveBeenCalledWith("workspace", "3d", id);
	expect(mocks.poll).not.toHaveBeenCalled();
	expect(mocks.download).not.toHaveBeenCalled();
});

test("polling a pending job never charges or downloads", async () => {
	mocks.read.mockResolvedValue(job);
	mocks.poll.mockResolvedValue({ status: "queued" });
	expect((await read(true)).status).toBe(409);
	expect(mocks.capture).not.toHaveBeenCalled();
	expect(mocks.download).not.toHaveBeenCalled();
});

test.each(["failed", "completed"])("settles the stored %s result even if a concurrent poll disagrees", async status => {
	mocks.read.mockResolvedValueOnce(job).mockResolvedValue({ ...job, status });
	mocks.poll.mockResolvedValue({ status: status === "completed" ? "failed" : "completed" });
	expect(await (await read()).json()).toEqual({ id, model: "model", status,
		...(status === "failed" && { error: "3D generation failed." }) });
	expect(mocks.capture).toHaveBeenCalledTimes(status === "completed" ? 1 : 0);
	expect(mocks.release).toHaveBeenCalledTimes(status === "completed" ? 0 : 1);
	expect(mocks.mark).toHaveBeenCalledWith("workspace", "3d", id);
});

test("unsettled jobs retry capture before exposing the download", async () => {
	mocks.read.mockResolvedValue({ ...job, status: "completed" });
	mocks.capture.mockResolvedValueOnce({ applied: false, status: "unknown" })
		.mockResolvedValueOnce({ alreadyApplied: true, status: "captured" });
	expect((await read(true)).status).toBe(503);
	expect(mocks.mark).not.toHaveBeenCalled();
	expect(mocks.download).not.toHaveBeenCalled();
	mocks.download.mockResolvedValue(Response.json({ format: "glb" }));
	expect((await read(true)).status).toBe(200);
	expect(mocks.download).toHaveBeenCalledWith(job.nativeId);
	expect(mocks.mark).toHaveBeenCalledTimes(1);
});

test("a missing analytics fact keeps the captured job pending for reconciliation", async () => {
	mocks.read.mockResolvedValue({ ...job, status: "completed" });
	mocks.sync.mockRejectedValueOnce(new Error("request fact pending"));
	expect((await read(true)).status).toBe(503);
	expect(mocks.sync).toHaveBeenCalledWith(expect.objectContaining({ requireFact: true }));
	expect(mocks.mark).not.toHaveBeenCalled();
	expect(mocks.download).not.toHaveBeenCalled();
});

test("stalled jobs release the hold without polling indefinitely", async () => {
	mocks.read.mockResolvedValueOnce({ ...job, createdAt: new Date(0).toISOString() })
		.mockResolvedValueOnce({ ...job, status: "failed" });
	expect(await (await read()).json()).toMatchObject({ status: "failed" });
	expect(mocks.poll).not.toHaveBeenCalled();
	expect(mocks.release).toHaveBeenCalledTimes(1);
});

test("expired downloads do not reverse settled charges", async () => {
	mocks.read.mockResolvedValue({ ...job, status: "completed", billedAt: "yesterday",
		meta: { ...job.meta, expiresAt: new Date(0).toISOString() } });
	expect((await read(true)).status).toBe(410);
	expect(mocks.download).not.toHaveBeenCalled();
	expect(mocks.release).not.toHaveBeenCalled();
});
