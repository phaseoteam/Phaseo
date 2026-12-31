import { QueryClient } from "@tanstack/react-query";
import { beforeEach, expect, it, vi } from "vitest";
import { currentRequestCookie } from "@/lib/server/currentRequest";
import { clearAccountQueryCache } from "@/lib/query/invalidation";
import { getServerAccountContext } from "@/lib/fetchers/internal/serverAccountContext";
import { fetchAccountWebApi } from "@/lib/web-api/client";
import { checkStatsigGate } from "@/lib/statsig/server";
import { BATCH_API_GATE } from "@/lib/statsig/shared";
import { settingsLayoutQuery } from "./settings.functions";

vi.mock("@/lib/fetchers/internal/serverAccountContext", () => ({ getServerAccountContext: vi.fn() }));
vi.mock("@/lib/server/currentRequest", () => ({ currentRequestCookie: vi.fn() }));
vi.mock("@/lib/web-api/client", () => ({ fetchAccountWebApi: vi.fn() }));
vi.mock("@/utils/supabase/server", () => ({
	createClient: async () => ({
		auth: { getSession: async () => ({ data: { session: { access_token: "token" } } }) },
	}),
}));
vi.mock("@/lib/flags/identify", () => ({ identify: async () => ({}), identifyWorkspaceOwner: async () => ({}) }));
vi.mock("@/lib/statsig/server", () => ({
	getStatsigServerKey: () => "test",
	checkStatsigGate: vi.fn(async () => false),
}));
vi.mock("@/lib/oauth/thirdPartyOAuth", () => ({ isThirdPartyOAuthEnabled: () => false }));

beforeEach(() => {
	vi.clearAllMocks();
	vi.mocked(fetchAccountWebApi).mockReset();
	vi.mocked(currentRequestCookie).mockReturnValue("workspace");
	vi.mocked(checkStatsigGate).mockResolvedValue(false);
});

it.each(["workspace", null])("reads one session for the settings gate with cookie %s", async (workspaceId) => {
	vi.mocked(getServerAccountContext).mockResolvedValue({
		accessToken: "token", userId: "viewer", obfuscateInfo: null, workspaceId,
	});
	const api = vi.mocked(fetchAccountWebApi);
	if (workspaceId) api.mockResolvedValueOnce({ workspaceId });
	api.mockResolvedValueOnce({ signedIn: Boolean(workspaceId), workspaceId });
	api.mockResolvedValue({ signedIn: true, role: "member" });

	const result = await new QueryClient().fetchQuery(settingsLayoutQuery());

	if (workspaceId) {
		expect(result).toMatchObject({ signedIn: true, userId: "viewer", workspaceId, showWebhooks: false, showSlackAgent: false });
		expect(result).not.toHaveProperty("accessToken");
	} else {
		expect(result).toEqual({ signedIn: false });
	}
	if (workspaceId) expect(api).toHaveBeenNthCalledWith(1, "/api/account/auth/workspace?requested=workspace", "token");
	expect(api).toHaveBeenNthCalledWith(
		workspaceId ? 2 : 1,
		workspaceId ? "/api/account/settings/layout?workspaceId=workspace" : "/api/account/settings/layout",
		"token",
	);
	expect(getServerAccountContext).toHaveBeenCalledTimes(1);
	expect(api.mock.calls.filter(([path]) => path === "/api/account/auth/status")).toHaveLength(workspaceId ? 1 : 0);
});

it("rechecks sidebar access after a workspace switch and keeps independent gates on role failure", async () => {
	const client = new QueryClient();
	const api = vi.mocked(fetchAccountWebApi);
	vi.mocked(getServerAccountContext).mockResolvedValue({
		accessToken: "token", userId: "viewer", obfuscateInfo: null, workspaceId: "workspace",
	});
	api.mockResolvedValueOnce({ workspaceId: "workspace" })
		.mockResolvedValueOnce({ signedIn: true, workspaceId: "workspace" })
		.mockResolvedValueOnce({ signedIn: true, role: "admin" });
	const layout = await client.ensureQueryData(settingsLayoutQuery());
	expect(layout).toMatchObject({ showWebhooks: true, showSlackAgent: true });
	expect(await client.ensureQueryData(settingsLayoutQuery())).toBe(layout);

	clearAccountQueryCache(client);
	vi.mocked(currentRequestCookie).mockReturnValue("other");
	vi.mocked(getServerAccountContext).mockResolvedValue({
		accessToken: "token", userId: "viewer", obfuscateInfo: null, workspaceId: "other",
	});
	vi.mocked(checkStatsigGate).mockImplementation(async (_, gate) => gate === BATCH_API_GATE);
	api.mockResolvedValueOnce({ workspaceId: "other" })
		.mockResolvedValueOnce({ signedIn: true, workspaceId: "other" })
		.mockRejectedValueOnce(new Error("status unavailable"));
	expect(await client.ensureQueryData(settingsLayoutQuery())).toMatchObject({
		workspaceId: "other", showWebhooks: true, showSlackAgent: false,
	});
});
