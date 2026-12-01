// Workspace restricted mode: whether the signed-in person's active workspace is restricted, so the dashboard
// shows the account-under-review page instead of the app.
import { queryOptions } from "@tanstack/react-query";
import { createServerFn } from "@tanstack/react-start";
import { webQueryKeys, type AccountQueryScope } from "@/lib/query/queryKeys";

export type WorkspaceRestriction = { restricted: boolean };

const getWorkspaceRestriction = createServerFn({ method: "GET" })
	.validator((workspaceId: string | null) => (typeof workspaceId === "string" && workspaceId.trim() ? workspaceId.trim() : null))
	.handler(async ({ data: requestedWorkspaceId }): Promise<WorkspaceRestriction> => {
		const [{ getServerAccountContext }, { fetchAccountWebApi }] = await Promise.all([
			import("@/lib/fetchers/internal/serverAccountContext"),
			import("@/lib/web-api/client"),
		]);
		const context = await getServerAccountContext();
		if (!context.accessToken) return { restricted: false };
		try {
			const workspaceId = requestedWorkspaceId ?? context.workspaceId;
			const query = workspaceId ? `?requested=${encodeURIComponent(workspaceId)}` : "";
			const result = await fetchAccountWebApi<{ restricted?: boolean }>(`/api/account/auth/restriction${query}`, context.accessToken);
			return { restricted: result.restricted === true };
		} catch {
			// The gateway and web-api refuse a restricted workspace on their own; a failed read here only
			// means the page renders and its actions are refused.
			return { restricted: false };
		}
	});

/**
 * Keyed under the active account scope (user + workspace), so switching workspaces, which clears the previous
 * workspace's scope, never leaves the last workspace's answer in place.
 */
export const workspaceRestrictionQuery = (scope: AccountQueryScope) =>
	queryOptions({
		queryKey: [...webQueryKeys.account.scope(scope), "workspace-restriction"] as const,
		queryFn: () => getWorkspaceRestriction({ data: scope.workspaceId }),
	});
