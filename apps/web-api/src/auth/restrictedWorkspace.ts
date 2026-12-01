import type { Context } from "hono";
import { PRIVATE_NO_STORE_HEADERS } from "@/http/cache";
import type { getDataClient } from "@/data/supabase";

// Workspace restricted mode (public.workspaces.restricted_at). Members of a restricted workspace can still sign
// in and read, but no route may change it. The check lives in the one place every workspace-scoped account route
// resolves its workspace (requireAccountWorkspace, and the credits routes' requireWorkspace): a write throws
// WorkspaceRestrictedError, and the app's onError answers with the 403 below, so clients can show the review
// notice. Creating keys, management keys, BYOK keys, OAuth apps, invites, top-ups and redeeming credit are all
// covered that way. Routes that find their workspace another way (deleting a team, removing an invite, accepting
// an invite, deciding a join request) call assertWorkspaceNotRestricted, and the gateway's control routes refuse
// management-key and dashboard writes themselves. The database backstop (private.refuse_restricted_workspace_write)
// refuses new keys, invites, join requests and deleting the workspace whatever the route. A new team started by
// the owner of a restricted workspace starts restricted itself (database trigger
// private.apply_workspace_signup_restriction), and the gateway refuses every request from its keys.

const WRITE_METHODS = new Set(["POST", "PUT", "PATCH", "DELETE"]);

export const WORKSPACE_RESTRICTED_REASON = "workspace_restricted";
export const WORKSPACE_RESTRICTED_MESSAGE = "This account is under review, so changes are paused. Contact support@phaseo.app if you think this is a mistake.";

/** Thrown for a write to a restricted workspace; the app's onError answers 403 workspace_restricted. */
export class WorkspaceRestrictedError extends Error {
	constructor(readonly workspaceId: string) {
		super(WORKSPACE_RESTRICTED_REASON);
		this.name = "WorkspaceRestrictedError";
	}
}

export function isWriteMethod(method: string): boolean {
	return WRITE_METHODS.has(method.toUpperCase());
}

// Writes that only take access away, so a restricted workspace can still shut off credentials it already has:
// deleting an API key, a management key, a BYOK provider key, an OAuth app or a trusted-workload policy, and
// revoking a SCIM token. Matched on the path under /api/account/settings (the prefix is optional so routers
// mounted at the root in tests match too). Every other write stays refused.
const REVOCATION_PATHS: ReadonlyArray<RegExp> = [
	/^\/keys\/[^/]+$/,
	/^\/management-keys\/[^/]+$/,
	/^\/byok\/[^/]+$/,
	/^\/oauth-apps\/[^/]+$/,
	/^\/teams\/[^/]+\/scim\/tokens\/[^/]+$/,
	/^\/trusted-workloads\/policies\/[^/]+$/,
];

/** True for the credential revocations (all DELETEs) a restricted workspace may still make. */
export function isRestrictedRevocationRequest(request: Request): boolean {
	if (request.method.toUpperCase() !== "DELETE") return false;
	let pathname: string;
	try {
		pathname = new URL(request.url).pathname;
	} catch {
		return false;
	}
	const path = pathname.replace(/\/+$/, "").replace(/^\/api\/account\/settings(?=\/)/, "");
	return REVOCATION_PATHS.some((pattern) => pattern.test(path));
}

/**
 * For write routes that resolve their workspace without requireAccountWorkspace (deleting a team,
 * invites, join requests): throws WorkspaceRestrictedError when the workspace is restricted.
 * Returns false when the lookup fails so the route can answer its own 503.
 */
export async function assertWorkspaceNotRestricted(client: ReturnType<typeof getDataClient>, workspaceId: string): Promise<boolean> {
	const { data, error } = await client.from("workspaces").select("restricted_at").eq("id", workspaceId).maybeSingle();
	if (error) return false;
	if (data?.restricted_at) throw new WorkspaceRestrictedError(workspaceId);
	return true;
}

export function workspaceRestrictedResponse(c: Context) {
	return c.json({ error: WORKSPACE_RESTRICTED_REASON, reason: WORKSPACE_RESTRICTED_REASON, message: WORKSPACE_RESTRICTED_MESSAGE }, 403, PRIVATE_NO_STORE_HEADERS);
}
