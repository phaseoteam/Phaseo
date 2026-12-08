// Email-and-password sign-ups only go through phaseo.app's sign-up form. The form's server action
// issues a short-lived pass for the address (public.issue_signup_intent). Supabase Auth's
// before-user-created hook (public.hook_before_user_created) refuses an email sign-up without one,
// so a script calling the public Auth API directly can't create accounts.
import { createAdminClient } from "@/utils/supabase/admin";

/** Records the pass the before-user-created hook needs for this address. */
export async function issueSignupIntent(email: string): Promise<void> {
	const { error } = await createAdminClient().rpc("issue_signup_intent", { p_email: email });
	if (error) throw new Error(`issue_signup_intent failed: ${error.message}`);
}
