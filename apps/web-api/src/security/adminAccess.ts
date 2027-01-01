import { requestRoute } from "@/requestRoute";
import type { AuthenticatedUser } from "@/auth/requireUser";
import type { Env } from "@/env";
import { alertsConfigured, fingerprint, queueAlert } from "./alerts";

// For platform roles only. Workspace admins have a separate authorisation model.
// requireUser has verified the bearer with Supabase and rejects aal1 when a factor is enrolled.
export async function platformAdminAccess(
	env: Env,
	user: AuthenticatedUser,
	role: unknown,
	source: "staff" | "layout" = "staff",
): Promise<boolean> {
	const admin = String(role ?? "").toLowerCase() === "admin";
	if (!admin && source === "layout") return false;
	const mfa = user.factors?.some(factor => factor.status === "verified") && user.assuranceLevel === "aal2";
	const permitted = admin && (env.PLATFORM_ADMIN_REQUIRE_MFA !== "true" || Boolean(mfa));
	// The account layout stays reachable so the admin can enrol and recover access.
	const event = !admin ? "Staff access denied for a non-admin"
		: !mfa && !permitted && source === "staff" ? "Admin access blocked. MFA required"
		: mfa ? "Admin session observed with MFA" : "Admin session observed without MFA";
	if (alertsConfigured(env)) {
		try {
			const actor = (await fingerprint(user.id)).slice(0, 16);
			const session = admin && user.sessionId ? user.sessionId : "";
			const route = !permitted && source === "staff" ? requestRoute.getStore() : undefined;
			const endpoint = route && /^(GET|HEAD|POST|PUT|PATCH|DELETE) \/api\/[a-zA-Z0-9_/:.-]+$/.test(route) ? " Endpoint " + route + "." : "";
			await queueAlert(env, [event, user.id, session].join("/"),
				event + ". Account reference " + actor + "." + endpoint + " Review Supabase Auth sessions and staff activity.",
				session ? 86400 : 900);
		} catch {
			// Alert transport cannot grant access or take the staff tools offline.
			console.error("security_alert_enqueue_failed", { event });
		}
	}
	return permitted;
}
