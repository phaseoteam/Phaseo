import type { Context } from "hono";
import { PRIVATE_NO_STORE_HEADERS } from "@/http/cache";
import type { getDataClient } from "@/data/supabase";

// Workspace restricted mode (public.workspaces.restricted_at). A restricted workspace keeps working, apart from
// three kinds of action:
// * inference: the gateway refuses its keys, and chat refuses to prepare a chat key (chat/proxy.ts);
// * money in: redeeming a credit code and turning on auto top-up (credits routes), plus the web app's checkout,
//   saved-card and top-up confirmation routes;
// * outbound side effects: team invites and join requests, OAuth apps (Phaseo's consent screen), webhooks,
//   observability (broadcast) destinations, notification destinations, Slack connections, and test or sample
//   sends to any of them.
// Everything else (reading logs and usage, settings, profile, preferences, keys, management keys, BYOK keys,
// deleting things) goes ahead without a restriction lookup. The refused settings routes are matched in
// requireAccountWorkspace against RESTRICTED_SETTINGS_ROUTES below; the credits routes, chat and the team routes
// that find their workspace another way call refuseIfWorkspaceRestricted. A refused action whose status can't be
// read fails closed with a retryable 503. The database backstop (private.refuse_restricted_workspace_write) still
// refuses new invites and join requests, and deleting the workspace, whatever the route.

export const WORKSPACE_RESTRICTED_REASON = "workspace_restricted";
export const WORKSPACE_RESTRICTED_MESSAGE = "This account is under review, so API requests, chat, purchases, invites and outbound integrations are paused. Contact support@phaseo.app if you think this is a mistake.";

/** Thrown for an action restricted mode refuses; the app's onError answers 403 workspace_restricted. */
export class WorkspaceRestrictedError extends Error {
	constructor(readonly workspaceId: string) {
		super(WORKSPACE_RESTRICTED_REASON);
		this.name = "WorkspaceRestrictedError";
	}
}

/** Thrown when a refused action's workspace status can't be read; the app's onError answers a retryable 503. */
export class WorkspaceStatusUnavailableError extends Error {
	constructor(readonly workspaceId: string) {
		super("workspace_status_unavailable");
		this.name = "WorkspaceStatusUnavailableError";
	}
}

// The account settings writes a restricted workspace may not make, matched on method plus the path under
// /api/account/settings (the prefix is optional so routers mounted at the root in tests match too).
const RESTRICTED_SETTINGS_ROUTES: ReadonlyArray<{ method: string; path: RegExp }> = [
	// Team invites email whoever the account picks.
	{ method: "POST", path: /^\/teams\/[^/]+\/invites$/ },
	// OAuth apps put the account's name and redirect URLs on Phaseo's consent screen.
	{ method: "POST", path: /^\/oauth-apps$/ },
	{ method: "PUT", path: /^\/oauth-apps\/[^/]+$/ },
	// Webhook endpoints and observability destinations send requests to a URL the account chooses.
	{ method: "POST", path: /^\/webhooks$/ },
	{ method: "PATCH", path: /^\/webhooks\/[^/]+$/ },
	{ method: "POST", path: /^\/webhooks\/[^/]+\/test$/ },
	{ method: "POST", path: /^\/broadcast$/ },
	{ method: "POST", path: /^\/broadcast\/test-config$/ },
	{ method: "POST", path: /^\/broadcast\/[^/]+\/(?:sample|status)$/ },
	// Spend-rule tests send to the rule's notification destinations.
	{ method: "POST", path: /^\/spend-rules\/[^/]+\/test$/ },
	// Connecting Slack lets the agent post into a Slack workspace the account chooses.
	{ method: "POST", path: /^\/slack\/(?:install|link)$/ },
	{ method: "PUT", path: /^\/slack\/custom-app$/ },
];

/** True for the account settings writes restricted mode refuses. */
export function isRestrictedSettingsRequest(request: Request): boolean {
	let pathname: string;
	try {
		pathname = new URL(request.url).pathname;
	} catch {
		return false;
	}
	const path = pathname.replace(/\/+$/, "").replace(/^\/api\/account\/settings(?=\/)/, "");
	const method = request.method.toUpperCase();
	return RESTRICTED_SETTINGS_ROUTES.some((route) => route.method === method && route.path.test(path));
}

/**
 * For an action restricted mode refuses: throws WorkspaceRestrictedError when the workspace is restricted and
 * WorkspaceStatusUnavailableError when its status can't be read (fail closed).
 */
export async function refuseIfWorkspaceRestricted(client: ReturnType<typeof getDataClient>, workspaceId: string): Promise<void> {
	let result: { data: { restricted_at?: string | null } | null; error: unknown };
	try {
		result = await client.from("workspaces").select("restricted_at").eq("id", workspaceId).maybeSingle();
	} catch {
		throw new WorkspaceStatusUnavailableError(workspaceId);
	}
	if (result.error) throw new WorkspaceStatusUnavailableError(workspaceId);
	if (result.data?.restricted_at) throw new WorkspaceRestrictedError(workspaceId);
}

export function workspaceRestrictedResponse(c: Context) {
	return c.json({ error: WORKSPACE_RESTRICTED_REASON, reason: WORKSPACE_RESTRICTED_REASON, message: WORKSPACE_RESTRICTED_MESSAGE }, 403, PRIVATE_NO_STORE_HEADERS);
}

export function workspaceStatusUnavailableResponse(c: Context) {
	return c.json(
		{ error: "workspace_status_unavailable", message: "Could not confirm this workspace's status, so the change was not made. Retry shortly.", retryable: true },
		503,
		{ ...PRIVATE_NO_STORE_HEADERS, "Retry-After": "1" },
	);
}
