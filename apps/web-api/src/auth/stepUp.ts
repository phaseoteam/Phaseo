// "Confirm it's you" before sensitive actions. Each person chooses the actions in Security
// settings, and a workspace owner can require them for every member (public.step_up_required).
// Accounts with an authenticator app confirm with it: the website verifies a code with Supabase
// Auth, which adds a "totp" entry to the session token's sign-in methods (amr). Other accounts
// confirm with an emailed code, which grants the session 10 minutes (public.step_up_grant_active).
import type { AuthenticatedUser } from "@/auth/requireUser";

export const STEP_UP_ACTIONS = ["purchases", "api_keys", "provider_keys", "payment_methods", "deletions", "members"] as const;
export type StepUpAction = (typeof STEP_UP_ACTIONS)[number];

/** How long a confirmation lets the session go on without asking again. */
export const STEP_UP_GRACE_SECONDS = 10 * 60;

export type StepUpMethod = "totp" | "email";
/** Auto Top-Up isn't a setting: turning it on or changing it always needs a fresh authenticator code. */
export type StepUpRequiredBody = { error: "step_up_required"; action: StepUpAction | "auto_top_up"; methods: StepUpMethod[]; message: string };

type RpcClient = { rpc: (name: string, args: Record<string, unknown>) => PromiseLike<{ data: unknown; error: unknown }> };

export function hasVerifiedTotp(user: Pick<AuthenticatedUser, "factors">): boolean {
	return (user.factors ?? []).some((factor) => factor.factor_type === "totp" && factor.status === "verified");
}

/** Did this session verify an authenticator-app code in the last 10 minutes? */
export function recentTotp(user: Pick<AuthenticatedUser, "latestTotpAt">, now = Date.now()): boolean {
	const latest = user.latestTotpAt;
	if (typeof latest !== "number") return false;
	const age = now / 1000 - latest;
	return age >= -60 && age <= STEP_UP_GRACE_SECONDS;
}

export function stepUpRequiredBody(action: StepUpAction, user: Pick<AuthenticatedUser, "factors">): StepUpRequiredBody {
	return {
		error: "step_up_required",
		action,
		methods: [hasVerifiedTotp(user) ? "totp" : "email"],
		message: "Confirm it's you to continue. Your settings ask for a code before this action.",
	};
}

/** Has the person confirmed in the last 10 minutes, in a way their account allows? */
export async function stepUpConfirmed(client: RpcClient, user: AuthenticatedUser): Promise<boolean> {
	if (recentTotp(user)) return true;
	// Accounts with an authenticator confirm with it; an emailed code would be the weaker factor.
	if (hasVerifiedTotp(user) || !user.sessionId) return false;
	try {
		const { data, error } = await client.rpc("step_up_grant_active", {
			p_user_id: user.id,
			p_session_id: user.sessionId,
			p_purpose: "action",
			p_assessment_id: null,
		});
		return !error && data === true;
	} catch {
		return false;
	}
}

/**
 * Returns the 403 body when this person must confirm before the action and hasn't in the last
 * 10 minutes, or null to go ahead. If the settings can't be read, the action goes ahead (logged):
 * the same as the purchase risk check, so a database hiccup doesn't block every key change.
 */
export async function requireStepUp(args: {
	client: RpcClient;
	user: AuthenticatedUser;
	workspaceId: string | null;
	action: StepUpAction;
}): Promise<StepUpRequiredBody | null> {
	let required = false;
	try {
		const { data, error } = await args.client.rpc("step_up_required", {
			p_user_id: args.user.id,
			p_workspace_id: args.workspaceId,
			p_action: args.action,
		});
		if (error) {
			console.error("[step-up] settings not read; going ahead", { action: args.action, message: (error as { message?: unknown }).message });
			return null;
		}
		required = data === true;
	} catch (error) {
		console.error("[step-up] settings not read; going ahead", { action: args.action, error });
		return null;
	}
	if (!required) return null;
	if (await stepUpConfirmed(args.client, args.user)) return null;
	return stepUpRequiredBody(args.action, args.user);
}
