import { createServerFn } from "@tanstack/react-start";
import { serverAction, serverAuthRedirectAction } from "@/lib/serverFn/actionMiddleware";
import { redirect } from '@/lib/navigation'
import { createClient } from '@/utils/supabase/server'
import { resolveAuthCallbackUrl } from '@/lib/auth/authOrigin'
import { sanitizeReturnUrl } from '@/lib/auth/return-url'
import { finalizePostLogin } from '@/lib/auth/post-login'
import { isBlockedEmailDomainError } from '@/lib/auth/errorMessage'
import { sendConfirmationEmail } from '@/lib/server/confirmationEmail'
import { emailCodeGuard, type EmailCodeGuardResult } from '@/lib/server/emailCodeGuard'
import { lookupMailProviders } from '@/lib/server/mailProviderLookup'
import {
	buildLocalizedAuthPath,
	readAuthLocale,
	resolveAuthLocale,
	withAuthLocale,
} from '@/lib/auth/localized-paths'
import type { PublicLocale } from '@/i18n/routing'
import { issueSignupIntent } from '@/lib/server/signupGate'

const OAUTH_PROVIDERS = ['google', 'github', 'gitlab'] as const

function buildCallbackPath(params: {
	returnUrl?: string
	type?: 'email'
	locale: PublicLocale
}) {
	const url = new URL('/auth/callback', 'http://localhost')
	if (params.returnUrl) url.searchParams.set('returnUrl', params.returnUrl)
	if (params.type) url.searchParams.set('type', params.type)
	url.searchParams.set('locale', params.locale)
	return `${url.pathname}${url.search}`
}

export const handleOAuthRedirect = createServerFn({ method: "POST" })
	.middleware([serverAuthRedirectAction])
	.validator((formData: FormData) => formData)
	.handler(async ({ data: formData }) => {
		const locale = readAuthLocale(formData)
		const supabase = await createClient()
		const provider = String(formData.get('provider') ?? 'google').toLowerCase()
		if (!(OAUTH_PROVIDERS as readonly string[]).includes(provider)) {
			redirect(buildLocalizedAuthPath(locale, '/error', { code: 'default' }))
		}
		const returnUrl = sanitizeReturnUrl(formData.get('returnUrl'), '/')
		const safeReturnUrl = returnUrl === '/' ? undefined : returnUrl
		const redirectTo = await resolveAuthCallbackUrl(safeReturnUrl, locale)

		const { data, error } = await supabase.auth.signInWithOAuth({
			provider: provider as any,
			options: { redirectTo },
		})

		if (error || !data?.url) {
			console.error('OAuth redirect initialization failed', {
				provider,
				message: error?.message ?? null,
				status: (error as { status?: number } | null)?.status ?? null,
				code: (error as { code?: string } | null)?.code ?? null,
			})
			redirect(buildLocalizedAuthPath(locale, '/error', { code: 'default' }))
		}
		redirect(data.url as any)
	});

export const handleEmailSignup = createServerFn({ method: "POST" })
	.middleware([serverAuthRedirectAction])
	.validator((formData: FormData) => formData)
	.handler(async ({ data: formData }) => {
		const locale = readAuthLocale(formData)
		const supabase = await createClient()
		const email = String(formData.get('email') ?? '')
		const password = String(formData.get('password') ?? '')
		const returnUrl = sanitizeReturnUrl(formData.get('returnUrl'), '/')
		const safeReturnUrl = returnUrl === '/' ? undefined : returnUrl
		const callbackUrl = await resolveAuthCallbackUrl(safeReturnUrl, locale)
		// The sign-up dialog shows "check your email" in place instead of loading /sign-in.
		const inDialog = formData.get('surface') === 'dialog'

		// The pass Supabase Auth's before-user-created hook requires for email sign-ups.
		try {
			await issueSignupIntent(email)
		} catch (intentError) {
			// The hook refuses the sign-up without a pass; log here so the cause is visible.
			console.error('Email signup: could not issue the sign-up pass', {
				message: intentError instanceof Error ? intentError.message : String(intentError),
			})
		}

		// Supabase signUp may return "User already registered" for duplicate emails.
		const { data, error } = await supabase.auth.signUp({
			email,
			password,
			options: { emailRedirectTo: callbackUrl },
		})
		if (error) {
			console.error('Email signup failed', {
				message: error.message,
				status: (error as { status?: number }).status,
				code: (error as { code?: string }).code,
				emailDomain: email.includes('@') ? email.split('@')[1] : null,
			})
			const message = (error.message ?? '').toLowerCase()
			if (message.includes('already registered') || message.includes('already exists')) {
				// Keep outward response identical to avoid account enumeration.
				if (inDialog) return { step: 'verify-email' as const }
				redirect(
					buildLocalizedAuthPath(locale, '/sign-in', {
						signup: 'check-email',
						returnUrl: safeReturnUrl,
					})
				)
			}
			// The before-user-created hook refused a blocklisted domain: say so, not "try again".
			if (isBlockedEmailDomainError(error.message)) {
				if (inDialog) return { error: 'email-not-allowed' as const }
				redirect(buildLocalizedAuthPath(locale, '/error', { code: 'email-not-allowed' }))
			}
			redirect(buildLocalizedAuthPath(locale, '/error', { code: 'default' }))
		}

		if (data?.session) {
			redirect(buildCallbackPath({ returnUrl: safeReturnUrl, type: 'email', locale }))
		}
		// Supabase just sent a code: it gets its own 5 tries (a re-sign-up of an unconfirmed address).
		await emailCodeGuard(email, 'reset')
		// The dialog asks for the 6-digit code from the confirmation email in place.
		if (inDialog) return { step: 'verify-email' as const }
		redirect(
			buildLocalizedAuthPath(locale, '/sign-in', {
				signup: 'check-email',
				returnUrl: safeReturnUrl,
			})
		)
	});

const EMAIL_CODE_PATTERN = /^\d{6,10}$/

function guardError(result: Exclude<EmailCodeGuardResult, 'ok'>) {
	if (result === 'too_many') return 'too-many-attempts' as const
	if (result === 'daily_limit') return 'daily-limit' as const
	return 'unavailable' as const
}

/**
 * Confirms a new account with the code from its confirmation email and signs it in.
 * Works on any device: unlike the email link, it needs no cookie from the browser that signed up.
 */
export const verifyEmailCode = createServerFn({ method: "POST" })
	.middleware([serverAction])
	.validator((input: { email: string; code: string; returnUrl?: string; localeInput?: string }) => input)
	.handler(async ({ data: input }) => {
		const locale = resolveAuthLocale(input.localeInput)
		const email = String(input.email ?? '').trim()
		const code = String(input.code ?? '').replace(/\s+/g, '')
		if (!email || !EMAIL_CODE_PATTERN.test(code)) return { error: 'invalid-code' as const }

		// Guess limit per address (lib/server/emailCodeGuard.ts): reserve this try before asking
		// Supabase, so simultaneous requests can't all slip under the limit. Refuses when the
		// guard can't be reached.
		const allowed = await emailCodeGuard(email, 'attempt')
		if (allowed !== 'ok') return { error: guardError(allowed) }

		const supabase = await createClient()
		// 'signup' accepts only sign-up confirmation codes, never magic-link sign-in codes, so a
		// guessed code can confirm a new account but never sign in to an existing one.
		const { data, error } = await supabase.auth.verifyOtp({ email, token: code, type: 'signup' })
		if (error || !data.user) {
			console.warn('Email code verification failed', {
				message: error?.message ?? 'no user',
				code: (error as { code?: string } | null)?.code ?? null,
			})
			// The try is already counted; say so now if it was the last one.
			const after = await emailCodeGuard(email, 'check')
			return { error: after === 'ok' || after === 'unavailable' ? ('invalid-code' as const) : guardError(after) }
		}
		await emailCodeGuard(email, 'success')

		try {
			const result = await finalizePostLogin({
				supabaseUser: supabase,
				user: data.user,
				session: data.session,
				returnUrl: sanitizeReturnUrl(input.returnUrl, '/'),
				source: 'server_action',
			})
			const redirectPath = result.redirectPath.startsWith('/auth/verify-mfa')
				? withAuthLocale(result.redirectPath, locale)
				: result.redirectPath
			return { redirectPath }
		} catch (postLoginError) {
			console.error('Failed to finalize post-login state after email code', {
				error: postLoginError instanceof Error ? postLoginError.message : String(postLoginError),
			})
			return { error: 'workspace-setup' as const }
		}
	});

/** The webmail a custom email domain uses, from its MX records, for the inbox buttons. */
export const lookupInboxProviders = createServerFn({ method: "POST" })
	.middleware([serverAction])
	.validator((input: { domain: string }) => input)
	.handler(async ({ data: input }) => ({ providers: await lookupMailProviders(String(input.domain ?? '')) }));

/** Sends a new confirmation email, with a fresh code (lib/server/confirmationEmail.ts). */
export const resendEmailCode = createServerFn({ method: "POST" })
	.middleware([serverAction])
	.validator((input: { email: string; returnUrl?: string; localeInput?: string }) => input)
	.handler(async ({ data: input }) => {
		const email = String(input.email ?? '').trim()
		if (!email) return { ok: true as const }
		return sendConfirmationEmail(email, input.returnUrl, resolveAuthLocale(input.localeInput))
	});
