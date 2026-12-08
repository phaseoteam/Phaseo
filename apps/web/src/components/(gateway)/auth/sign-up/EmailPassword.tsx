import { useEffect, useMemo, useRef, useState, type FormEventHandler } from "react";
import Link from "@/components/link";
import { useFormStatus } from "react-dom";
import { useTranslations } from "@/i18n/react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { handleEmailSignup } from "@/features/sign-up/actions";
import { ArrowRight, Check, Eye, EyeOff, X } from "lucide-react";
import { captureProductEvent } from "@/lib/productAnalytics";
import { defaultLocale, type PublicLocale } from "@/i18n/routing";
import { buildLocalizedAuthPath } from "@/lib/auth/localized-paths";
import { openAuthDialog } from "../dialog/authDialogStore";
import { ReturningUserCallout } from "../ReturningUserCallout";
import { TURNSTILE_SITE_KEY, TurnstileWidget, type TurnstileWidgetHandle } from "./TurnstileWidget";

const SYMBOL_REGEX = /[!@#$%^&*()_+\-=[\]{};':"|<>?,./`~]/;
const LAST_AUTH_PROVIDER_STORAGE_KEY = "phaseo:last-auth-provider";

type PasswordChecks = {
	hasLower: boolean;
	hasUpper: boolean;
	hasNumber: boolean;
	hasSymbol: boolean;
};

type EmailPasswordProps = {
	onEmailFlowChange?: (active: boolean) => void;
	returnUrl?: string;
	locale?: PublicLocale;
	/** In the sign-up dialog "check your email" is shown in place instead of loading /sign-in. */
	surface?: "page" | "dialog";
};

function SubmitButton({ disabled, verifying }: { disabled: boolean; verifying: boolean }) {
	const { pending } = useFormStatus();
	const t = useTranslations("Auth.signUp");

	return (
		<Button type="submit" className="w-full" disabled={disabled || verifying || pending} aria-busy={verifying || pending}>
			{verifying ? t("captchaVerifying") : pending ? t("pending") : t("emailSubmit")}
		</Button>
	);
}

export default function EmailPassword({
	onEmailFlowChange,
	returnUrl,
	locale = defaultLocale,
	surface = "page",
}: EmailPasswordProps) {
	const shared = useTranslations("Auth.shared");
	const t = useTranslations("Auth.signUp");
	const [email, setEmail] = useState("");
	const [password, setPassword] = useState("");
	const [showPassword, setShowPassword] = useState(false);
	const [formError, setFormError] = useState<string | null>(null);
	const [showEmailHeading, setShowEmailHeading] = useState(false);
	const [showRequirements, setShowRequirements] = useState(false);
	// This browser last signed in with email: offer sign-in here, by the email form.
	// (A social provider gets the same offer under the provider buttons.)
	const [emailLastUsed, setEmailLastUsed] = useState(false);
	// Turnstile (bot check). Without a site key (local development) the form works without it.
	// It loads only once someone focuses or types in the email form, so Google/GitHub sign-ups
	// and visitors who never use the form load nothing extra.
	const [turnstileArmed, setTurnstileArmed] = useState(false);
	const armTurnstile = () => {
		if (TURNSTILE_SITE_KEY && !turnstileArmed) setTurnstileArmed(true);
	};
	const turnstileRef = useRef<TurnstileWidgetHandle>(null);
	// The button never waits silently on the check: pressing it before the token arrives shows
	// "Checking your browser…" and submits as soon as the token lands.
	const [awaitingTurnstile, setAwaitingTurnstile] = useState(false);
	const [turnstileFailed, setTurnstileFailed] = useState(false);
	// Bumped to remount the widget, retrying a script that was blocked or failed to load.
	const [turnstileAttempt, setTurnstileAttempt] = useState(0);
	const formRef = useRef<HTMLFormElement>(null);

	// The widget reads these handlers through refs updated every render, so `awaitingTurnstile` is current.
	const handleTurnstileToken = (token: string | null) => {
		if (token && awaitingTurnstile) {
			setAwaitingTurnstile(false);
			formRef.current?.requestSubmit();
		}
	};

	const handleTurnstileError = () => {
		setTurnstileFailed(true);
		if (awaitingTurnstile) {
			setAwaitingTurnstile(false);
			setFormError(t("captchaUnavailable"));
		}
	};

	useEffect(() => {
		try {
			setEmailLastUsed(window.localStorage.getItem(LAST_AUTH_PROVIDER_STORAGE_KEY) === "email");
		} catch {
			setEmailLastUsed(false);
		}
	}, []);

	const checks = useMemo<PasswordChecks>(() => {
		return {
			hasLower: /[a-z]/.test(password),
			hasUpper: /[A-Z]/.test(password),
			hasNumber: /[0-9]/.test(password),
			hasSymbol: SYMBOL_REGEX.test(password),
		};
	}, [password]);

	const passwordValid =
		checks.hasLower && checks.hasUpper && checks.hasNumber && checks.hasSymbol;
	const emailFlowActive = email.trim().length > 0 || password.length > 0;

	useEffect(() => {
		onEmailFlowChange?.(emailFlowActive);
	}, [emailFlowActive, onEmailFlowChange]);

	useEffect(() => {
		if (!emailFlowActive) {
			setShowEmailHeading(false);
			setShowRequirements(false);
			return;
		}

		const headingTimer = window.setTimeout(() => setShowEmailHeading(true), 180);
		const requirementsTimer = window.setTimeout(() => setShowRequirements(true), 560);

		return () => {
			window.clearTimeout(headingTimer);
			window.clearTimeout(requirementsTimer);
		};
	}, [emailFlowActive]);

	const handleSubmit: FormEventHandler<HTMLFormElement> = (event) => {
		if (!passwordValid) {
			event.preventDefault();
			setFormError(t("invalidPassword"));
			return;
		}
		// Read the field Turnstile fills, not React state, so a submit right after the callback sees it.
		const tokenField = event.currentTarget.elements.namedItem("cf-turnstile-response");
		const hasToken = tokenField instanceof HTMLInputElement && tokenField.value.length > 0;
		if (TURNSTILE_SITE_KEY && !hasToken) {
			event.preventDefault();
			setFormError(null);
			armTurnstile();
			if (turnstileFailed) {
				setTurnstileFailed(false);
				setTurnstileAttempt((attempt) => attempt + 1);
			}
			setAwaitingTurnstile(true);
			return;
		}
		try {
			window.localStorage.setItem(LAST_AUTH_PROVIDER_STORAGE_KEY, "email");
		} catch {
			// Ignore storage failures; auth still proceeds.
		}
		captureProductEvent("account_signup_started", { method: "email" });
		setFormError(null);
	};

	const checkItemClass = (ok: boolean) =>
		ok ? "text-emerald-600" : "text-muted-foreground";

	return (
		<div className="grid gap-3.5">
			<div className="flex items-center gap-2">
				<div className="flex-1 border-t border-border" />
				<span
					className={`inline-block px-2 text-sm transition-all duration-500 ease-out ${showEmailHeading
						? "text-foreground font-semibold tracking-[0.02em] opacity-100 translate-y-0"
						: "text-muted-foreground font-normal tracking-normal -translate-y-0.5"
					}`}
				>
					{showEmailHeading ? t("emailHeading") : t("emailDivider")}
				</span>
				<div className="flex-1 border-t border-border" />
			</div>

			{emailLastUsed ? (
				<ReturningUserCallout
					action={
						<Button
							type="button"
							variant="outline"
							className="h-8 gap-1.5 bg-background px-3"
							// Signing in needs the password, so this moves to sign-in with the typed email
							// carried over (in memory only), rather than promising a one-tap sign-in.
							onClick={() => openAuthDialog({ step: "sign-in", returnUrl, email: email.trim() || undefined })}
						>
							<span className="text-sm">{shared("signIn")}</span>
							<ArrowRight aria-hidden="true" className="size-4 rtl:rotate-180" />
						</Button>
					}
				/>
			) : null}

			<form
				action={async (formData) => {
					const result = await handleEmailSignup({ data: formData });
					// Each token works once: get a fresh one for any further attempt.
					turnstileRef.current?.reset();
					if (result && "error" in result && result.error === "captcha") {
						setFormError(t("captchaFailed"));
						return;
					}
					if (result && "notice" in result && result.notice) {
						openAuthDialog({ step: "sign-in", returnUrl: returnUrl ?? "/", notice: result.notice });
					}
				}}
				onSubmit={handleSubmit}
				ref={formRef}
				className="grid gap-3.5"
			>
				<input type="hidden" name="locale" value={locale} />
				{surface === "dialog" ? <input type="hidden" name="surface" value="dialog" /> : null}
				{returnUrl ? (
					<input type="hidden" name="returnUrl" value={returnUrl} />
				) : null}
				<div className="grid gap-1.5">
					<Label htmlFor="email">{shared("email")}</Label>
					<Input
						id="email"
						name="email"
						type="email"
						dir="ltr"
						autoComplete="email"
						autoCapitalize="none"
						spellCheck={false}
						placeholder={shared("emailPlaceholder")}
						value={email}
						onFocus={armTurnstile}
						onChange={(event) => {
							armTurnstile();
							setEmail(event.target.value);
						}}
						required
					/>
				</div>

				<div className="grid gap-1.5">
					<div className="flex items-center">
						<Label htmlFor="password">{shared("password")}</Label>
					</div>
					<div className="relative" dir="ltr">
						<Input
							id="password"
							name="password"
							type={showPassword ? "text" : "password"}
							dir="ltr"
							autoComplete="new-password"
							value={password}
							className={password.length > 0 ? "pe-10" : undefined}
							onFocus={armTurnstile}
							onChange={(event) => {
								armTurnstile();
								const next = event.target.value;
								setPassword(next);
								if (!next) setShowPassword(false);
								if (formError) setFormError(null);
							}}
							required
						/>
						{password.length > 0 ? (
							<button
								type="button"
								onClick={() => setShowPassword((value) => !value)}
								aria-label={
									showPassword
										? shared("hidePassword")
										: shared("showPassword")
								}
								aria-pressed={showPassword}
								className="absolute end-2 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground"
							>
								{showPassword ? (
									<EyeOff className="h-4 w-4" />
								) : (
									<Eye className="h-4 w-4" />
								)}
							</button>
						) : null}
					</div>
				</div>

				<div
					className={`grid transition-[grid-template-rows,opacity] duration-350 ease-out ${showRequirements ? "grid-rows-[1fr] opacity-100" : "grid-rows-[0fr] opacity-0"
					}`}
					aria-hidden={!showRequirements}
				>
					<div className="overflow-hidden">
						<div className="rounded-md border border-border bg-muted/40 px-3 py-2 text-xs">
							<p className="mb-2 font-medium text-foreground">
								{t("passwordRequirements")}
							</p>
							<ul className="space-y-1">
								<li className={`flex items-center gap-2 ${checkItemClass(checks.hasLower)}`}>
									{checks.hasLower ? (
										<Check className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
									) : (
										<X className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
									)}
									{t("lowercaseRequirement")}
								</li>
								<li className={`flex items-center gap-2 ${checkItemClass(checks.hasUpper)}`}>
									{checks.hasUpper ? (
										<Check className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
									) : (
										<X className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
									)}
									{t("uppercaseRequirement")}
								</li>
								<li className={`flex items-center gap-2 ${checkItemClass(checks.hasNumber)}`}>
									{checks.hasNumber ? (
										<Check className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
									) : (
										<X className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
									)}
									{t("numberRequirement")}
								</li>
								<li className={`flex items-center gap-2 ${checkItemClass(checks.hasSymbol)}`}>
									{checks.hasSymbol ? (
										<Check className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
									) : (
										<X className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
									)}
									{t("symbolRequirement")}
								</li>
							</ul>
						</div>
					</div>
				</div>

				{TURNSTILE_SITE_KEY && turnstileArmed ? (
					<TurnstileWidget
						key={turnstileAttempt}
						ref={turnstileRef}
						siteKey={TURNSTILE_SITE_KEY}
						onToken={handleTurnstileToken}
						onError={handleTurnstileError}
					/>
				) : null}

				{formError ? (
					<p className="text-sm text-red-600" role="alert" aria-live="polite">
						{formError}
					</p>
				) : null}

				<SubmitButton disabled={!email.trim() || !passwordValid} verifying={awaitingTurnstile} />
			</form>

			<div className="text-center text-sm">
				{t("existingAccount")} {" "}
				<Link
					href={buildLocalizedAuthPath(locale, "/sign-in", { returnUrl })}
					className="underline underline-offset-4"
				>
					{t("signInLink")}
				</Link>
			</div>
		</div>
	);
}
