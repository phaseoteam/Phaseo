// Workspace restricted mode: whether the signed-in person's active workspace is restricted, so the dashboard
// shows the account-under-review page instead of the app.
import { queryOptions } from "@tanstack/react-query";
import { createServerFn } from "@tanstack/react-start";
import { webQueryKeys } from "@/lib/query/queryKeys";

export type WorkspaceRestriction = { restricted: boolean };

const getWorkspaceRestriction = createServerFn({ method: "GET" }).handler(async (): Promise<WorkspaceRestriction> => {
	const [{ getServerAccountContext }, { fetchAccountWebApi }] = await Promise.all([
		import("@/lib/fetchers/internal/serverAccountContext"),
		import("@/lib/web-api/client"),
	]);
	const context = await getServerAccountContext();
	if (!context.accessToken) return { restricted: false };
	try {
		const query = context.workspaceId ? `?requested=${encodeURIComponent(context.workspaceId)}` : "";
		const result = await fetchAccountWebApi<{ restricted?: boolean }>(`/api/account/auth/restriction${query}`, context.accessToken);
		return { restricted: result.restricted === true };
	} catch {
		// The gateway and web-api refuse a restricted workspace on their own; a failed read here only
		// means the page renders and its actions are refused.
		return { restricted: false };
	}
});

export const workspaceRestrictionQuery = () =>
	queryOptions({
		queryKey: [...webQueryKeys.account.all(), "workspace-restriction"],
		queryFn: () => getWorkspaceRestriction(),
	});
