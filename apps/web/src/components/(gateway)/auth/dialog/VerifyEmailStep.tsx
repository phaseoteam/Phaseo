// "Check your email" in the auth dialog: after an email sign-up (or a sign-in on an account that
// was never confirmed), the person types the 6-digit code from the confirmation email. Unlike
// the email's link this works on any device, and it signs them in here.
import { useEffect, useState, type ElementType } from "react";
import { ExternalLink, Loader2, MailCheck } from "lucide-react";
import {
	FALLBACK_PROVIDERS,
	consumerProvider,
	emailDomain,
	inboxLinks,
	type InboxProvider,
} from "@/lib/auth/emailInboxLinks";
import { useTranslations } from "@/i18n/react";
import type { PublicLocale } from "@/i18n/routing";
import { Button } from "@/components/ui/button";
import { InputOTP, InputOTPGroup, InputOTPSlot } from "@/components/ui/input-otp";
import { lookupInboxProviders, resendEmailCode, verifyEmailCode } from "@/features/sign-up/actions";
import { openAuthDialog } from "./authDialogStore";

/** Supabase Auth's email OTP length (Authentication > Sign In / Providers > Email). */
const CODE_LENGTH = 6;
/** Supabase sends at most one confirmation email a minute to an address. */
const RESEND_COOLDOWN_SECONDS = 60;

type StatusKind =
	| "idle"
	| "invalid-code"
	| "too-many-attempts"
	| "daily-limit"
	| "unavailable"
	| "workspace-setup"
	| "resent"
	| "rate-limited";
type Status = { kind: StatusKind };

/** Message key and whether it is an error, per status. */
type MessageKey =
	| "invalidCode"
	| "tooManyAttempts"
	| "dailyLimit"
	| "unavailable"
	| "setupFailed"
	| "rateLimited"
	| "resent";
const MESSAGES: Partial<Record<StatusKind, { key: MessageKey; alert: boolean }>> = {
	"invalid-code": { key: "invalidCode", alert: true },
	"too-many-attempts": { key: "tooManyAttempts", alert: true },
	"daily-limit": { key: "dailyLimit", alert: true },
	unavailable: { key: "unavailable", alert: true },
	"workspace-setup": { key: "setupFailed", alert: true },
	"rate-limited": { key: "rateLimited", alert: true },
	resent: { key: "resent", alert: false },
};

export function VerifyEmailStep({
	email,
	returnUrl,
	locale,
	Heading,
}: {
	email: string;
	returnUrl?: string;
	locale: PublicLocale;
	Heading: ElementType;
}) {
	const t = useTranslations("Auth.verifyEmail");
	// Known consumer domains name their webmail; other domains are looked up from their MX
	// records (no buttons until that answers, so they never flash in and change).
	const knownProvider = consumerProvider(email);
	const [lookedUp, setLookedUp] = useState<{ domain: string; providers: InboxProvider[] } | null>(null);
	const domain = emailDomain(email);
	useEffect(() => {
		if (knownProvider || !domain) return;
		let cancelled = false;
		lookupInboxProviders({ data: { domain } })
			// No recognised provider (or no answer): offer the two most custom domains use.
			.then((result) => (result.providers?.length ? result.providers : FALLBACK_PROVIDERS))
			.catch(() => FALLBACK_PROVIDERS)
			.then((providers) => {
				if (!cancelled) setLookedUp({ domain, providers });
			});
		return () => {
			cancelled = true;
		};
	}, [knownProvider, domain]);
	const providers = knownProvider ? [knownProvider] : lookedUp?.domain === domain ? lookedUp.providers : [];
	const links = inboxLinks(providers, email);
	const [code, setCode] = useState("");
	const [verifying, setVerifying] = useState(false);
	const [resending, setResending] = useState(false);
	const [status, setStatus] = useState<Status>({ kind: "idle" });
	// The first email went out a moment ago, so "Send a new code" starts on its cooldown.
	const [cooldown, setCooldown] = useState(RESEND_COOLDOWN_SECONDS);

	useEffect(() => {
		if (cooldown <= 0) return;
		const timer = window.setTimeout(() => setCooldown((seconds) => seconds - 1), 1000);
		return () => window.clearTimeout(timer);
	}, [cooldown]);

	const verify = async (value = code) => {
		if (value.length !== CODE_LENGTH || verifying) return;
		setVerifying(true);
		setStatus({ kind: "idle" });
		try {
			const result = await verifyEmailCode({
				data: { email, code: value, returnUrl: returnUrl ?? "/", localeInput: locale },
			});
			if (result.redirectPath) {
				// A full page load, as after the two-factor step: the new session's data loads fresh.
				window.location.replace(result.redirectPath);
				return;
			}
			setStatus({ kind: result.error ?? "invalid-code" });
		} catch {
			setStatus({ kind: "invalid-code" });
		}
		setCode("");
		setVerifying(false);
	};

	const resend = async () => {
		if (resending || cooldown > 0) return;
		setResending(true);
		try {
			const result = await resendEmailCode({ data: { email, returnUrl: returnUrl ?? "/", localeInput: locale } });
			setStatus({ kind: "error" in result ? result.error : "resent" });
		} catch {
			setStatus({ kind: "rate-limited" });
		}
		setCode("");
		setCooldown(RESEND_COOLDOWN_SECONDS);
		setResending(false);
	};

	const shown = MESSAGES[status.kind];
	const message = shown ? { text: t(shown.key), alert: shown.alert } : null;
	// Out of tries: no more checks on this code (a new one lifts it), or none at all today.
	const codeLocked = status.kind === "too-many-attempts" || status.kind === "daily-limit";
	const resendLocked = status.kind === "daily-limit";

	return (
		<div className="flex flex-col gap-4">
			<div className="flex flex-col items-center gap-1.5 text-center">
				<div className="mb-2 flex size-12 items-center justify-center rounded-md bg-primary/10">
					<MailCheck className="size-6 text-primary" aria-hidden="true" />
				</div>
				<Heading className="text-[1.375rem] font-bold">{t("title")}</Heading>
				<p className="text-sm text-muted-foreground">{t("description")}</p>
				<p className="break-all text-sm font-medium text-foreground" dir="ltr">
					{email}
				</p>
				<div className="mt-2 flex min-h-7 flex-wrap justify-center gap-2">
					{links.map((link) => (
						<Button key={link.provider} variant="outline" size="sm" asChild>
							<a href={link.href} target="_blank" rel="noopener noreferrer">
								<img src={link.logo} alt="" width={16} height={16} className="me-1.5 size-4 object-contain" />
								{t("openInbox", { provider: link.label })}
								<ExternalLink className="ms-1.5 size-3.5" aria-hidden="true" />
							</a>
						</Button>
					))}
				</div>
			</div>

			<div className="flex flex-col items-center gap-3">
				<InputOTP
					maxLength={CODE_LENGTH}
					dir="ltr"
					inputMode="numeric"
					pattern="^[0-9]*$"
					autoComplete="one-time-code"
					value={code}
					onChange={(value) => {
						setCode(value);
						if (status.kind !== "idle" && !codeLocked) setStatus({ kind: "idle" });
					}}
					onComplete={verify}
					disabled={verifying || codeLocked}
					aria-label={t("codeLabel")}
					// oxlint-disable-next-line jsx-a11y/no-autofocus -- steps swap in place inside the open sign-in dialog, so its initialFocus cannot reach this field
					autoFocus
				>
					<InputOTPGroup>
						{Array.from({ length: CODE_LENGTH }, (_, index) => (
							<InputOTPSlot key={index} index={index} className="size-11 text-lg" />
						))}
					</InputOTPGroup>
				</InputOTP>
				{message ? (
					<p
						className={`text-center text-sm ${message.alert ? "text-red-600" : "text-muted-foreground"}`}
						role={message.alert ? "alert" : "status"}
						aria-live="polite"
					>
						{message.text}
					</p>
				) : (
					<p className="text-center text-xs text-muted-foreground">{t("spamHint")}</p>
				)}
			</div>

			<div className="grid gap-2">
				<Button className="w-full" onClick={() => verify()} disabled={code.length !== CODE_LENGTH || verifying || codeLocked}>
					{verifying ? (
						<>
							<Loader2 className="me-2 size-4 animate-spin" aria-hidden="true" />
							{t("verifying")}
						</>
					) : (
						t("verify")
					)}
				</Button>
				<Button variant="ghost" className="w-full" onClick={resend} disabled={resending || cooldown > 0 || verifying || resendLocked}>
					{cooldown > 0 ? t("resendIn", { seconds: cooldown }) : t("resend")}
				</Button>
			</div>

			<p className="text-center text-sm text-muted-foreground">
				{t("wrongEmail")}{" "}
				<button
					type="button"
					className="underline underline-offset-4 hover:text-foreground"
					onClick={() => openAuthDialog({ step: "sign-up", returnUrl })}
				>
					{t("useDifferentEmail")}
				</button>
			</p>
		</div>
	);
}
