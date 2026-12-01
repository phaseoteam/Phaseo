import { describe, expect, it } from "vitest";
import { purchaseRefusalFor, readWorkspaceRestriction } from "./workspaceRestriction";

function clientReturning(result: { data: unknown; error: unknown } | Error) {
	return {
		from: () => ({
			select: () => ({
				eq: () => ({
					maybeSingle: async () => {
						if (result instanceof Error) throw result;
						return result;
					},
				}),
			}),
		}),
	};
}

describe("readWorkspaceRestriction", () => {
	it("reads restricted and open workspaces", async () => {
		expect(await readWorkspaceRestriction(clientReturning({ data: { restricted_at: "2026-12-01T10:00:00Z" }, error: null }), "ws")).toBe("restricted");
		expect(await readWorkspaceRestriction(clientReturning({ data: { restricted_at: null }, error: null }), "ws")).toBe("open");
	});

	it("reports an unknown status when the lookup errors or throws", async () => {
		expect(await readWorkspaceRestriction(clientReturning({ data: null, error: { message: "timeout" } }), "ws")).toBe("unknown");
		expect(await readWorkspaceRestriction(clientReturning(new Error("network down")), "ws")).toBe("unknown");
	});
});

describe("purchaseRefusalFor", () => {
	it("lets an open workspace buy", () => {
		expect(purchaseRefusalFor("open")).toBeNull();
	});

	it("refuses a restricted workspace with 403 workspace_restricted", async () => {
		const response = purchaseRefusalFor("restricted", { "Cache-Control": "no-store" });
		expect(response?.status).toBe(403);
		expect(response?.headers.get("cache-control")).toBe("no-store");
		expect(await response?.json()).toMatchObject({ error: "workspace_restricted" });
	});

	it("refuses an unknown status with a retryable 503", async () => {
		const response = purchaseRefusalFor("unknown", { "Cache-Control": "no-store" });
		expect(response?.status).toBe(503);
		expect(response?.headers.get("retry-after")).toBe("1");
		expect(response?.headers.get("cache-control")).toBe("no-store");
		expect(await response?.json()).toMatchObject({ error: "workspace_status_unavailable", retryable: true });
	});
});
