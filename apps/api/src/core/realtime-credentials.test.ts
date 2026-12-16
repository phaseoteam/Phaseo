import { describe, expect, it, vi } from "vitest";
import { realtimeCharge, realtimeProviderKey, realtimeKeyId } from "./realtime-credentials";

const mocks = vi.hoisted(() => ({ load: vi.fn(), fee: vi.fn() }));
vi.mock("@/providers/byok", () => ({ loadByokKey: mocks.load }));
vi.mock("@pipeline/pricing/byok-fee", () => ({ applyByokServiceFee: mocks.fee }));

const session = { workspace_id: "workspace", provider: "openai", session_id: "rt_session",
	metadata: { realtime_credential: { session: "rt_session", id: "credential" } } };

describe("realtime credential and fee attribution", () => {
	it("never substitutes a managed key inside a BYOK attempt", async () => {
		const managed = vi.fn(() => "managed");
		mocks.load.mockResolvedValueOnce(null).mockResolvedValueOnce({ key: "user-key" });
		await expect(realtimeProviderKey(session, managed)).rejects.toThrow("realtime_customer_key_unavailable");
		expect(await realtimeProviderKey(session, managed)).toBe("user-key");
		expect(managed).not.toHaveBeenCalled();
		expect(mocks.load).toHaveBeenCalledWith(expect.objectContaining({ workspaceId: "workspace", providerId: "openai",
			metaList: [expect.objectContaining({ id: "credential" })] }));
	});
	it("rejects credential references copied from another session", async () => {
		const other = { ...session, session_id: "different" };
		expect(realtimeKeyId(other)).toBeNull();
		expect((await realtimeCharge(other, {}, 1200)).totalNanos).toBe(1200);
		expect(mocks.fee).not.toHaveBeenCalled();
	});
	it("uses one counter identity across checkpoints and settlement", async () => {
		mocks.fee.mockResolvedValue({ totalNanos: 0, pricedUsage: {} });
		await realtimeCharge(session, {}, 0);
		expect(mocks.fee).not.toHaveBeenCalled();
		for (const cost of [1200, 2400]) {
			expect((await realtimeCharge(session, {}, cost)).totalNanos).toBe(0);
			expect(mocks.fee).toHaveBeenCalledWith(expect.objectContaining({ baseCostNanos: cost, isByok: true,
				workspaceId: "workspace", idempotencyKey: "realtime:rt_session" }));
		}
	});
});
