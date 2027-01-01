// "Confirm it's you" before a sensitive action handled by a website route (the account API has
// its own copy in apps/web-api/src/auth/stepUp.ts). The person's Security settings, or their
// workspace's policy, say which actions ask (public.step_up_required).
import { createAdminClient } from "@/utils/supabase/admin";
import type { createClient } from "@/utils/supabase/server";
import { authenticatorConfirms, type StepUpAction, type StepUpMethod } from "@/lib/stepUp/stepUpActions";
import { emailConfirms, sessionIdFromClaims, totpConfirms } from "./stepUp";

type SupabaseServerClient = Awaited<ReturnType<typeof createClient>>;

export type ActionStepUpRequired = { error: "step_up_required"; action: StepUpAction; methods: StepUpMethod[]; message: string };

/**
 * Returns the 403 body when this person must confirm before the action and hasn't in the last
 * 10 minutes, or null to go ahead. If the settings can't be read, the action goes ahead (logged).
 */
export async function checkActionStepUp(args: {
	supabase: SupabaseServerClient;
	userId: string;
	workspaceId: string | null;
	action: StepUpAction;
}): Promise<ActionStepUpRequired | null> {
	const { data: required, error } = await createAdminClient().rpc("step_up_required", {
		p_user_id: args.userId,
		p_workspace_id: args.workspaceId,
		p_action: args.action,
	});
	// Settings that can't be read ask for a confirmation rather than skip one the person chose.
	if (error) console.error("[step-up] settings not read; asking", { action: args.action, message: error.message });
	else if (required !== true) return null;

	const [{ data: claimsData }, { data: factors }] = await Promise.all([
		args.supabase.auth.getClaims(),
		args.supabase.auth.mfa.listFactors(),
	]);
	const claims = (claimsData?.claims ?? null) as Record<string, unknown> | null;
	const hasTotp = authenticatorConfirms(factors?.totp);
	if (hasTotp && totpConfirms(claims, { since: null, assessmentId: null })) return null;
	const sessionId = sessionIdFromClaims(claims);
	// Accounts with an authenticator confirm with it; an emailed code would be the weaker factor.
	// (A new one, under a day old, can't yet: email codes until then.)
	if (!hasTotp && sessionId && await emailConfirms({ userId: args.userId, sessionId, assessmentId: null, purpose: "action" })) return null;
	return {
		error: "step_up_required",
		action: args.action,
		methods: [hasTotp ? "totp" : "email"],
		message: "Confirm it's you to continue. Your settings ask for a code before this action.",
	};
}
