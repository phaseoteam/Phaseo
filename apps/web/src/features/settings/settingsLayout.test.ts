import { QueryClient } from "@tanstack/react-query";
import { expect, it, vi } from "vitest";
import { getServerAccountContext } from "@/lib/fetchers/internal/serverAccountContext";
import { fetchAccountWebApi } from "@/lib/web-api/client";
import { settingsLayoutQuery } from "./settings.functions";

vi.mock("@/lib/fetchers/internal/serverAccountContext", () => ({ getServerAccountContext: vi.fn() }));
vi.mock("@/lib/server/currentRequest", () => ({ currentRequestCookie: () => "workspace" }));
vi.mock("@/lib/web-api/client", () => ({ fetchAccountWebApi: vi.fn() }));
vi.mock("@/lib/flags", () => ({
	webhookSettingsEnabled: async () => false,
	enterpriseSelfServePreviewEnabled: async () => false,
	autoRoutingFlag: async () => false,
	requestClassifiersFlag: async () => false,
	slackAgentSettingsEnabled: async () => false,
	workloadIdentityFlag: async () => false,
	accountSessionsEnabled: async () => false,
}));
vi.mock("@/lib/oauth/thirdPartyOAuth", () => ({ isThirdPartyOAuthEnabled: () => false }));

it.each(["workspace", null])("reads one session for the settings gate with cookie %s", async (workspaceId) => {
	vi.clearAllMocks();
	vi.mocked(getServerAccountContext).mockResolvedValue({
		accessToken: "token", userId: "viewer", obfuscateInfo: null, workspaceId,
	});
	const api = vi.mocked(fetchAccountWebApi);
	if (workspaceId) api.mockResolvedValueOnce({ workspaceId });
	api.mockResolvedValueOnce({ signedIn: Boolean(workspaceId), workspaceId });

	const result = await new QueryClient().fetchQuery(settingsLayoutQuery());

	if (workspaceId) {
		expect(result).toMatchObject({ signedIn: true, userId: "viewer", workspaceId });
		expect(result).not.toHaveProperty("accessToken");
	} else {
		expect(result).toEqual({ signedIn: false });
	}
	if (workspaceId) expect(api).toHaveBeenNthCalledWith(1, "/api/account/auth/workspace?requested=workspace", "token");
	expect(api).toHaveBeenLastCalledWith(
		workspaceId ? "/api/account/settings/layout?workspaceId=workspace" : "/api/account/settings/layout",
		"token",
	);
	expect(getServerAccountContext).toHaveBeenCalledTimes(1);
});
