import { expect, it, vi } from "vitest";
import { getHeaderAccountData } from "@/components/header/getHeaderAccountData";
import { fetchPublicWebApi } from "./client";

const service = vi.hoisted(() => ({ fetch: vi.fn() }));
vi.mock("cloudflare:workers", () => ({ env: { WEB_API: service } }));
vi.mock("@/lib/server/currentRequest", () => ({ currentRequestCookie: () => "workspace" }));
vi.mock("@/utils/supabase/server", () => ({
	createClient: async () => ({
		auth: { getSession: async () => ({ data: { session: { access_token: "test" } } }) },
	}),
}));

it("loads the catalogue and signed-in header even when the legacy origin is disabled", async () => {
	const origin = vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response(null, { status: 402 }));
	service.fetch.mockResolvedValueOnce(Response.json({ models: [] }))
		.mockResolvedValueOnce(Response.json({ isLoggedIn: true, teams: [] }));
	try {
		await expect(fetchPublicWebApi("/api/_web/models")).resolves.toEqual({ models: [] });
		await expect(getHeaderAccountData()).resolves.toMatchObject({ isLoggedIn: true });
		expect(service.fetch).toHaveBeenCalledWith(expect.stringMatching(/\/api\/_web\/models$/), expect.anything());
		expect(service.fetch).toHaveBeenCalledWith(expect.stringMatching(/\/api\/account\/auth\/header\?limit=50$/),
			expect.objectContaining({
				headers: expect.objectContaining({ Authorization: "Bearer test", Cookie: "activeWorkspaceId=workspace" }),
			}));
		expect(origin).not.toHaveBeenCalled();
	} finally {
		origin.mockRestore();
	}
});
