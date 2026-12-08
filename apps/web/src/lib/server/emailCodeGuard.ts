// Guess limits for sign-up confirmation codes (public.email_code_guard). Supabase Auth limits
// code checks per IP, but the web app checks codes from its own servers, so that limit does not
// apply per visitor: this caps wrong codes per address instead (5 per code sent, 20 a day).
import { createAdminClient } from "@/utils/supabase/admin";

/** attempt: reserve a try before checking a code (atomic); check: read only. */
export type EmailCodeGuardEvent = "attempt" | "check" | "reset" | "success";
/** "unavailable" when the guard could not be reached; callers refuse the check (fail closed). */
export type EmailCodeGuardResult = "ok" | "too_many" | "daily_limit" | "unavailable";

export async function emailCodeGuard(email: string, event: EmailCodeGuardEvent): Promise<EmailCodeGuardResult> {
	try {
		const { data, error } = await createAdminClient().rpc("email_code_guard", { p_email: email, p_event: event });
		if (error) {
			console.error("email_code_guard failed", { event, message: error.message });
			return "unavailable";
		}
		return data === "too_many" || data === "daily_limit" ? data : "ok";
	} catch (error) {
		console.error("email_code_guard failed", { event, message: error instanceof Error ? error.message : String(error) });
		return "unavailable";
	}
}
