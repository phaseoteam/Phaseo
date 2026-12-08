import { getSupabaseActor } from "@/lib/oauth/service";
import type { AuthSuccess } from "@/pipeline/before/auth";
import { getSupabaseAdmin } from "@/runtime/env";
import { json } from "@/routes/utils";
import { refuseRestrictedWorkspaces, restrictedBlockedRequestWorkspaces, workspaceRestrictedResponse } from "@/pipeline/before/guards";
import { requestIdFor } from "@/runtime/request-id";

// The dashboard calls a few control routes through web-api with the signed-in
// user's Supabase session and an x-phaseo-workspace-id header, instead of a
// management key. Routes check the returned role themselves. A token the auth
// provider issued to a third-party app is not a session (getSupabaseActor
// refuses it), so it falls back to management authentication as that app,
// where its consented scopes and the app guard apply. A token issued to
// Phaseo's CLI or desktop app is not a dashboard session either: their client
// IDs are public, so it falls back to management authentication too, where
// those apps' own limits apply (route-helpers isPublicNativeOAuthClient).

export type DashboardSession = { auth: AuthSuccess; role: string };

const NO_STORE = { "Cache-Control": "no-store" };

function bearerToken(req: Request): string | null {
	const authorization = req.headers.get("authorization")?.trim() ?? "";
	if (!authorization.toLowerCase().startsWith("bearer ")) return null;
	return authorization.slice(7).trim() || null;
}

/** Supabase access tokens are JWTs; management keys and OAuth tokens are not checked against Supabase. */
function looksLikeJwt(token: string): boolean {
	return /^eyJ[\w-]*\.[\w-]+\.[\w-]+$/.test(token);
}

/**
 * Returns null when the request is not a dashboard call, so the route falls
 * back to management authentication: SDK callers may send the workspace header
 * with a management key, so only a workspace header plus a token Supabase
 * accepts counts as a dashboard session. Returns 403 when the workspace cannot
 * be read, and otherwise the caller's auth with the given scopes and their
 * workspace role ("owner" for the workspace owner, else the membership role,
 * or "" for non-members).
 */
export async function authenticateDashboardSession(req: Request, scopes: string[]): Promise<DashboardSession | Response | null> {
	const workspaceId = req.headers.get("x-phaseo-workspace-id")?.trim();
	if (!workspaceId) return null;
	const token = bearerToken(req);
	if (!token || !looksLikeJwt(token)) return null;
	const actor = await getSupabaseActor(token);
	if (!actor || actor.clientId) return null;
	const access = await workspaceAccess(workspaceId, actor.userId);
	if (access === null) return json({ error: "forbidden" }, 403, NO_STORE);
	const { role } = access;
	// Restricted mode: only the writes that bring money in or send requests or email somewhere the
	// account chooses are refused (see RESTRICTED_BLOCKED_ROUTES); everything else goes through.
	const blocked = restrictedBlockedRequestWorkspaces(req.method, req.url);
	if (blocked) {
		if (access.restricted) return workspaceRestrictedResponse({ workspaceId, requestId: requestIdFor(req) });
		if (blocked.pathWorkspaceId && blocked.pathWorkspaceId !== workspaceId) {
			const refused = await refuseRestrictedWorkspaces({ workspaceIds: [blocked.pathWorkspaceId], requestId: requestIdFor(req) });
			if (refused) return refused;
		}
	}
	return {
		role,
		auth: {
			ok: true,
			workspaceId,
			apiKeyId: `dashboard:${actor.userId}`,
			apiKeyRef: "dashboard",
			apiKeyKid: "dashboard",
			userId: actor.userId,
			internal: false,
			authMethod: "oauth",
			oauthClientId: actor.clientId ?? null,
			oauthScopes: scopes,
			scopes,
		},
	};
}

/**
 * The user's role in the workspace as the dashboard sees it: "owner" for the
 * workspace owner, else the membership role, or "" for non-members. Null when
 * the workspace cannot be read.
 */
export async function workspaceRole(workspaceId: string, userId: string): Promise<string | null> {
	return (await workspaceAccess(workspaceId, userId))?.role ?? null;
}

/** workspaceRole plus whether staff restricted the workspace (public.workspaces.restricted_at). */
async function workspaceAccess(workspaceId: string, userId: string): Promise<{ role: string; restricted: boolean } | null> {
	const client = getSupabaseAdmin();
	const [membership, workspace] = await Promise.all([
		client.from("workspace_members").select("role")
			.eq("workspace_id", workspaceId).eq("user_id", userId).maybeSingle(),
		client.from("workspaces").select("owner_user_id,restricted_at").eq("id", workspaceId).maybeSingle(),
	]);
	if (membership.error || workspace.error || !workspace.data) return null;
	const role = workspace.data.owner_user_id === userId
		? "owner"
		: String(membership.data?.role ?? "").toLowerCase();
	return { role, restricted: Boolean((workspace.data as { restricted_at?: string | null }).restricted_at) };
}
