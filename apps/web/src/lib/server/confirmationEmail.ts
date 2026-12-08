// Sends Supabase Auth's sign-up confirmation email again. Its code confirms the account in the
// auth dialog's "Check your email" step (features/sign-up/actions.ts, verifyEmailCode).
import type { PublicLocale } from "@/i18n/routing";
import { resolveAuthCallbackUrl } from "@/lib/auth/authOrigin";
import { sanitizeReturnUrl } from "@/lib/auth/return-url";
import { createClient } from "@/utils/supabase/server";
import { emailCodeGuard } from "./emailCodeGuard";

export type ConfirmationEmailResult = { ok: true } | { error: "rate-limited" | "daily-limit" };

/**
 * The reply never says whether the address has an account; only Supabase's per-address rate
 * limit is reported, so the "Send a new code" button can ask the person to wait.
 */
export async function sendConfirmationEmail(
	email: string,
	returnUrl: unknown,
	locale: PublicLocale,
): Promise<ConfirmationEmailResult> {
	// An address that used up today's wrong guesses gets no new code until tomorrow.
	if ((await emailCodeGuard(email, "check")) === "daily_limit") return { error: "daily-limit" };
	const safe = sanitizeReturnUrl(returnUrl, "/");
	const callbackUrl = await resolveAuthCallbackUrl(safe === "/" ? undefined : safe, locale);
	const supabase = await createClient();
	const { error } = await supabase.auth.resend({
		type: "signup",
		email,
		options: { emailRedirectTo: callbackUrl },
	});
	if (error) {
		const status = (error as { status?: number }).status;
		const code = (error as { code?: string }).code;
		if (status === 429 || code === "over_email_send_rate_limit" || code === "over_request_rate_limit") {
			return { error: "rate-limited" };
		}
		console.warn("Resending the confirmation email failed", { message: error.message, status, code });
		return { ok: true };
	}
	// A new code: it gets its own 5 tries (the daily count stays).
	await emailCodeGuard(email, "reset");
	return { ok: true };
}
