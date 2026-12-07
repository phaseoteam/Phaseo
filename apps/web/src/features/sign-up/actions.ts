import { createServerFn } from "@tanstack/react-start";
import { serverAuthRedirectAction } from "@/lib/serverFn/actionMiddleware";
import { redirect } from '@/lib/navigation'
import { createClient } from '@/utils/supabase/server'
import { resolveAuthCallbackUrl } from '@/lib/auth/authOrigin'
import { sanitizeReturnUrl } from '@/lib/auth/return-url'
import { buildLocalizedAuthPath, readAuthLocale } from '@/lib/auth/localized-paths'
import type { PublicLocale } from '@/i18n/routing'
import { currentRequestHeaders } from '@/lib/server/currentRequest'
import { issueSignupIntent, verifyTurnstileToken } from '@/lib/server/signupGate'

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

		// Bots: Turnstile first, then the pass Supabase Auth's before-user-created hook requires.
		const headers = currentRequestHeaders()
		const turnstile = await verifyTurnstileToken(
			formData.get('cf-turnstile-response') as string | null,
			headers.get('cf-connecting-ip'),
		)
		if (!turnstile.ok) {
			console.warn('Email signup refused: Turnstile check failed', { reason: turnstile.reason })
			return { error: 'captcha' as const }
		}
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
				if (inDialog) return { notice: 'check-email' as const }
				redirect(
					buildLocalizedAuthPath(locale, '/sign-in', {
						signup: 'check-email',
						returnUrl: safeReturnUrl,
					})
				)
			}
			redirect(buildLocalizedAuthPath(locale, '/error', { code: 'default' }))
		}

		if (data?.session) {
			redirect(buildCallbackPath({ returnUrl: safeReturnUrl, type: 'email', locale }))
		}
		if (inDialog) return { notice: 'check-email' as const }
		redirect(
			buildLocalizedAuthPath(locale, '/sign-in', {
				signup: 'check-email',
				returnUrl: safeReturnUrl,
			})
		)
	});
