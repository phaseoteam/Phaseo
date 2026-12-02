// Workspace restricted mode (public.workspaces.restricted_at) for the web app's payment routes: a restricted
// workspace buys nothing, whichever route the purchase takes (Checkout, a saved card, a confirmed top-up request,
// an add-on). An unknown status (the lookup failed) is refused too, as a temporary failure.

// Any Supabase client (the signed-in user's or the admin one); the row is read through it as-is.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type WorkspaceRestrictionClient = { from: (table: "workspaces") => any };

export const WORKSPACE_RESTRICTED_PURCHASE_MESSAGE =
	"This account is under review, so purchases are paused. Contact support@phaseo.app if you think this is a mistake.";

export const WORKSPACE_RESTRICTED_REDEEM_MESSAGE =
	"This account is under review, so credit codes can't be redeemed. Contact support@phaseo.app if you think this is a mistake.";

export type WorkspaceRestrictionState = "restricted" | "open" | "unknown";

export async function readWorkspaceRestriction(client: WorkspaceRestrictionClient, workspaceId: string): Promise<WorkspaceRestrictionState> {
	try {
		const { data, error } = (await client.from("workspaces").select("restricted_at").eq("id", workspaceId).maybeSingle()) as {
			data: { restricted_at?: string | null } | null;
			error: unknown;
		};
		if (error) return "unknown";
		return data?.restricted_at ? "restricted" : "open";
	} catch {
		return "unknown";
	}
}

/** The response a payment route gives instead of charging; null when the purchase may go ahead. */
export function purchaseRefusalFor(state: WorkspaceRestrictionState, headers?: HeadersInit): Response | null {
	if (state === "restricted") {
		return Response.json({ error: "workspace_restricted", message: WORKSPACE_RESTRICTED_PURCHASE_MESSAGE }, { status: 403, headers });
	}
	if (state === "unknown") {
		return Response.json({ error: "workspace_status_unavailable", retryable: true }, { status: 503, headers: { ...Object.fromEntries(new Headers(headers)), "Retry-After": "1" } });
	}
	return null;
}
