import type { Context } from "hono";
import { PRIVATE_NO_STORE_HEADERS } from "@/http/cache";

// Workspace restricted mode (public.workspaces.restricted_at). Members of a restricted workspace can still sign
// in and read, but no route may change it. The check lives in the one place every workspace-scoped account route
// resolves its workspace (requireAccountWorkspace, and the credits routes' requireWorkspace): a write throws
// WorkspaceRestrictedError, and the app's onError answers with the 403 below, so clients can show the review
// notice. Creating keys, management keys, BYOK keys, OAuth apps, invites, top-ups and redeeming credit are all
// covered that way. A new team started by the owner of a restricted workspace starts restricted itself (database
// trigger private.apply_workspace_signup_restriction), and the gateway refuses every request from its keys.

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

export function workspaceRestrictedResponse(c: Context) {
	return c.json({ error: WORKSPACE_RESTRICTED_REASON, reason: WORKSPACE_RESTRICTED_REASON, message: WORKSPACE_RESTRICTED_MESSAGE }, 403, PRIVATE_NO_STORE_HEADERS);
}
