import type { SettingsLayoutInitialData } from "@/lib/fetchers/internal/settingsTypes";
import { getServerAccountContext } from "@/lib/fetchers/internal/serverAccountContext";
import { fetchAccountWebApi } from "@/lib/web-api/client";
import { resolveAccessibleWorkspaceIdFromCookie } from "@/utils/workspaceCookie";

export async function fetchSettingsLayoutInitialData(
	account?: Awaited<ReturnType<typeof getServerAccountContext>>,
): Promise<SettingsLayoutInitialData> {
	const context = account ?? await getServerAccountContext();
	const workspaceId = context.workspaceId
		? await resolveAccessibleWorkspaceIdFromCookie({ throwOnFailure: true, accessToken: context.accessToken })
		: undefined;
	if (context.workspaceId && context.workspaceId !== workspaceId) {
		// eslint-disable-next-line no-console
		console.warn("[settings-layout] active workspace is no longer accessible", {
			fallback: workspaceId ? "accessible_workspace" : "account_level",
		});
	}
	const query = workspaceId
		? `?workspaceId=${encodeURIComponent(workspaceId)}`
		: "";
	return fetchAccountWebApi<SettingsLayoutInitialData>(
		`/api/account/settings/layout${query}`,
		context.accessToken,
	);
}
