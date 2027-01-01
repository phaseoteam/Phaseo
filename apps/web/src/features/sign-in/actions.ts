// app/(auth)/sign-in/actions.ts
import { reportSignInSignal } from "@/lib/server/signInSignal";
import { createServerFn } from "@tanstack/react-start";
import { serverAction, serverAuthRedirectAction } from "@/lib/serverFn/actionMiddleware";
import { currentRequestHeaders } from "@/lib/server/currentRequest";
import { redirect } from "@/lib/navigation";
import { createClient } from "@/utils/supabase/server";
import {
	configuredAuthOriginsFromEnv,
	resolveAuthCallbackUrl,
	resolveAuthOrigin,
	resolveLocalDevAuthOrigin,
	stripTrailingSlash,
} from "@/lib/auth/authOrigin";
import { sanitizeReturnUrl } from "@/lib/auth/return-url";
import { finalizePostLogin } from "@/lib/auth/post-login";
import { sendConfirmationEmail } from "@/lib/server/confirmationEmail";
import {
	buildStartSsoRequest,
	mapSsoAuthErrorMessage,
	type StartSsoInput,
} from "@/lib/auth/sso";
import { samlSsoFlag } from "@/lib/flags";
import { defaultLocale, type PublicLocale } from "@/i18n/routing";
import type { AuthErrorCode } from "@/lib/auth/errorMessage";
import {
	buildLocalizedAuthPath,
	readAuthLocale,
	resolveAuthLocale,
	withAuthLocale,
} from "@/lib/auth/localized-paths";

const OAUTH_PROVIDERS = ["google", "github", "gitlab"] as const;
type OAuthProvider = (typeof OAUTH_PROVIDERS)[number];

export type { StartSsoInput } from "@/lib/auth/sso";

async function resolveSafeReturnUrl(formData: FormData): Promise<string | undefined> {
	const fromForm = sanitizeReturnUrl(formData.get("returnUrl"), "/");
	if (fromForm !== "/") return fromForm;

	const headerStore = currentRequestHeaders();
	const referer = headerStore.get("referer");
	if (!referer) return undefined;

	try {
		const refererUrl = new URL(referer);
		const refererOrigin = stripTrailingSlash(refererUrl.origin);
		const configuredOrigins = configuredAuthOriginsFromEnv();
		const isAllowedRefererOrigin =
			configuredOrigins.length > 0
				? configuredOrigins.includes(refererOrigin)
				: process.env.NODE_ENV !== "production" &&
					refererOrigin ===
						resolveLocalDevAuthOrigin({
							originHeader: headerStore.get("origin"),
							hostHeader:
								headerStore.get("x-forwarded-host") ?? headerStore.get("host"),
						});
		if (!isAllowedRefererOrigin) return undefined;

		const fromReferer = sanitizeReturnUrl(refererUrl.searchParams.get("returnUrl"), "/");
		return fromReferer === "/" ? undefined : fromReferer;
	} catch {
		return undefined;
	}
}

function buildAuthErrorRedirect(
	locale: PublicLocale,
	code: AuthErrorCode = "default",
) {
	return buildLocalizedAuthPath(locale, "/error", { code });
}

function preserveLocaleForTechnicalAuthPath(
	pathname: string,
	locale: PublicLocale,
): string {
	return pathname.startsWith("/auth/verify-mfa")
		? withAuthLocale(pathname, locale)
		: pathname;
}

function mapSsoAuthErrorCode(error: unknown): AuthErrorCode {
	const message = mapSsoAuthErrorMessage(error);
	if (message.includes("not configured")) return "sso-not-configured";
	if (message.includes("currently disabled")) return "sso-disabled";
	if (message.includes("managed by SSO")) return "sso-managed";
	return "default";
}

// react-doctor-disable-next-line
export const handleOAuthRedirect = createServerFn({ method: "POST" })
	.middleware([serverAuthRedirectAction])
	.validator((formData: FormData) => formData)
	.handler(async ({ data: formData }) => {
		const locale = readAuthLocale(formData);
		const supabase = await createClient();
		const rawProvider = String(formData.get("provider") ?? "google").toLowerCase();
		if (!(OAUTH_PROVIDERS as readonly string[]).includes(rawProvider)) {
			redirect(buildAuthErrorRedirect(locale));
		}
		const provider = rawProvider as OAuthProvider;
		const safeReturnUrl = await resolveSafeReturnUrl(formData);
		const redirectTo = await resolveAuthCallbackUrl(safeReturnUrl, locale);

		const { data, error } = await supabase.auth.signInWithOAuth({
			provider: provider as any,
			options: { redirectTo },
		});

		if (error || !data?.url) {
			redirect(buildAuthErrorRedirect(locale));
		}
		redirect(data.url as any);
	});

// react-doctor-disable-next-line
export const handlePasswordSignIn = createServerFn({ method: "POST" })
	.middleware([serverAuthRedirectAction])
	.validator((formData: FormData) => formData)
	.handler(async ({ data: formData }) => {
		const locale = readAuthLocale(formData);
		const supabase = await createClient();
		const email = String(formData.get("email") ?? "").trim();
		const password = String(formData.get("password") ?? "");
		const safeReturnUrl = await resolveSafeReturnUrl(formData);

		const inDialog = formData.get("surface") === "dialog";
		const { data, error } = await supabase.auth.signInWithPassword({ email, password });
		if (error) {
			if (error.code === "invalid_credentials") await reportSignInSignal("password", email);
			// Right password, unconfirmed email: send a fresh code and ask for it in place. Supabase
			// only reports this once the password matches, so it reveals nothing to a guesser.
			if (inDialog && (error as { code?: string }).code === "email_not_confirmed") {
				await sendConfirmationEmail(email, safeReturnUrl, locale);
				return { step: "verify-email" as const };
			}
			// The sign-in dialog shows the error in place instead of loading /sign-in.
			if (inDialog) return { error: "auth-failed" as const };
			redirect(
				buildLocalizedAuthPath(locale, "/sign-in", {
					error: "auth-failed",
					returnUrl: safeReturnUrl,
				}),
			);
		}

		let redirectPath = safeReturnUrl ?? "/";
		let errorRedirectUrl: string | null = null;
		try {
			const result = await finalizePostLogin({
				supabaseUser: supabase,
				user: data.user,
				session: data.session,
				returnUrl: safeReturnUrl ?? "/",
				source: "server_action",
			});
			redirectPath = preserveLocaleForTechnicalAuthPath(
				result.redirectPath,
				locale,
			);
		} catch (postLoginError) {
			console.error("Failed to finalize post-login state after password sign-in", {
				error:
					postLoginError instanceof Error
						? postLoginError.message
						: String(postLoginError),
			});
			errorRedirectUrl = buildAuthErrorRedirect(locale, "workspace-setup");
		}
		if (errorRedirectUrl) redirect(errorRedirectUrl);
		// The dialog asks for the two-factor code in place; the session stays gated until then.
		if (inDialog && redirectPath.startsWith("/auth/verify-mfa")) return { step: "mfa" as const };
		redirect(redirectPath);
	});

/** Completes server-side provisioning after a browser passkey ceremony. */
export const completePasskeySignIn = createServerFn({ method: "POST" })
	.middleware([serverAction])
	.validator((input: { returnUrl?: string; localeInput?: string }) => input)
	.handler(async ({ data: { returnUrl, localeInput = defaultLocale } }) => {
		const locale = resolveAuthLocale(localeInput);
		const supabase = await createClient();
		const {
			data: { user },
		} = await supabase.auth.getUser();
		if (!user) {
			throw new Error("Passkey sign-in did not create a session");
		}

		const {
			data: { session },
		} = await supabase.auth.getSession();
		const result = await finalizePostLogin({
			supabaseUser: supabase,
			user,
			session,
			returnUrl: sanitizeReturnUrl(returnUrl, "/"),
			source: "server_action",
		});

		return {
			redirectPath: preserveLocaleForTechnicalAuthPath(
				result.redirectPath,
				locale,
			),
		};
	});

// react-doctor-disable-next-line
export const startSsoSignIn = createServerFn({ method: "POST" })
	.middleware([serverAuthRedirectAction])
	.validator((input: { input: StartSsoInput; localeInput?: string }) => input)
	.handler(async ({ data: { input, localeInput = defaultLocale } }) => {
		const locale = resolveAuthLocale(localeInput);
		if (!(await samlSsoFlag())) {
			redirect(buildAuthErrorRedirect(locale));
		}
		const supabase = await createClient();
		const returnUrl = sanitizeReturnUrl(input.returnUrl, "/");
		const safeReturnUrl = returnUrl === "/" ? undefined : returnUrl;
		const redirectTo = await resolveAuthCallbackUrl(safeReturnUrl, locale);
		let request: ReturnType<typeof buildStartSsoRequest> | null = null;
		let errorRedirectUrl: string | null = null;

		try {
			request = buildStartSsoRequest(input, redirectTo);
		} catch (error) {
			errorRedirectUrl = buildAuthErrorRedirect(
				locale,
				mapSsoAuthErrorCode(error),
			);
		}
		if (errorRedirectUrl) redirect(errorRedirectUrl);
		if (!request) redirect(buildAuthErrorRedirect(locale));

		if (request.kind === "oauth") {
			let data:
				| Awaited<ReturnType<typeof supabase.auth.signInWithOAuth>>["data"]
				| undefined;
			let error:
				| Awaited<ReturnType<typeof supabase.auth.signInWithOAuth>>["error"]
				| undefined;
			try {
				({ data, error } = await supabase.auth.signInWithOAuth(
					request.params as any,
				));
			} catch (error) {
				return redirect(
					buildAuthErrorRedirect(locale, mapSsoAuthErrorCode(error)),
				);
			}
			if (error || !data?.url) {
				return redirect(
					buildAuthErrorRedirect(locale, mapSsoAuthErrorCode(error)),
				);
			}
			return redirect(data.url as any);
		}

		let data:
			| Awaited<ReturnType<typeof supabase.auth.signInWithSSO>>["data"]
			| undefined;
		let error:
			| Awaited<ReturnType<typeof supabase.auth.signInWithSSO>>["error"]
			| undefined;
		try {
			({ data, error } = await supabase.auth.signInWithSSO(
				request.params as any,
			));
		} catch (error) {
			return redirect(
				buildAuthErrorRedirect(locale, mapSsoAuthErrorCode(error)),
			);
		}
		if (error || !data?.url) {
			return redirect(
				buildAuthErrorRedirect(locale, mapSsoAuthErrorCode(error)),
			);
		}
		return redirect(data.url as any);
	});

// react-doctor-disable-next-line
export const handleEnterpriseSsoRedirect = createServerFn({ method: "POST" })
	.middleware([serverAuthRedirectAction])
	.validator((formData: FormData) => formData)
	.handler(async ({ data: formData }) => {
		const domain = String(formData.get("domain") ?? "").trim();
		const returnUrl = String(formData.get("returnUrl") ?? "").trim();
		const locale = readAuthLocale(formData);
		return startSsoSignIn({
			data: {
				input: {
					mode: "saml",
					domain,
					returnUrl: returnUrl || undefined,
				},
				localeInput: locale,
			},
		});
	});

// react-doctor-disable-next-line
export const forgotPasswordAction = createServerFn({ method: "POST" })
	.middleware([serverAction])
	.validator((input: { email: string; localeInput?: string }) => input)
	.handler(async ({ data: { email, localeInput = defaultLocale } }) => {
		const locale = resolveAuthLocale(localeInput);
		const supabase = await createClient();
		const authOrigin = await resolveAuthOrigin();
		const resetPasswordUrl = new URL("/auth/reset-password", authOrigin);
		resetPasswordUrl.searchParams.set("locale", locale);

		const { error } = await supabase.auth.resetPasswordForEmail(email, {
			redirectTo: resetPasswordUrl.toString(),
		});

		if (error) {
			throw new Error("Failed to send password reset email");
		}

		return { success: true };
	});
