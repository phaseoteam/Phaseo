// The "Confirm it's you" code form, used by the purchase dialog and by the dialog shown before
// sensitive actions. Accounts with two-factor sign-in enter a code from their authenticator app;
// others get a 6-digit code by email, sent as soon as the form opens.
import { useEffect, useRef, useState, type ReactNode } from "react";
import { Loader2, ShieldCheck } from "lucide-react";
import { useTranslations } from "@/i18n/react";
import { Button } from "@/components/ui/button";
import { InputOTP, InputOTPGroup, InputOTPSlot } from "@/components/ui/input-otp";
import {
	verifyStepUpAuthenticatorCode,
	verifyStepUpEmailCode,
	type StepUpSendResult,
} from "@/features/step-up/actions";

const CODE_LENGTH = 6;
const RESEND_COOLDOWN_SECONDS = 60;

type MessageKey =
	| "wrongCode"
	| "tooManyEmail"
	| "tooManyTotp"
	| "expired"
	| "wait"
	| "rateLimited"
	| "unavailable"
	| "codeSent";

export function ConfirmItsYouForm({
	method,
	requestKey,
	sendCode,
	header,
	description,
	confirmLabel,
	whyAsked,
	onConfirmed,
}: {
	method: "totp" | "email";
	/** The email code is sent once per key (a purchase, or one request to confirm). */
	requestKey: string;
	sendCode: () => Promise<StepUpSendResult>;
	header: ReactNode;
	description: string;
	confirmLabel: string;
	whyAsked: string;
	/** Called once confirmed; the caller retries what it was doing. */
	onConfirmed: () => Promise<void> | void;
}) {
	const t = useTranslations("SettingsUI");
	const text = (key: string, values?: Record<string, string | number>) => t(`credits.stepUp.${key}` as never, values as never);
	const [code, setCode] = useState("");
	const [busy, setBusy] = useState(false);
	const [sending, setSending] = useState(false);
	const [challengeId, setChallengeId] = useState<string | null>(null);
	const [message, setMessage] = useState<{ key: MessageKey; alert: boolean } | null>(null);
	const [locked, setLocked] = useState(false);
	const [cooldown, setCooldown] = useState(0);
	const sentFor = useRef<string | null>(null);

	useEffect(() => {
		if (cooldown <= 0) return;
		const timer = window.setTimeout(() => setCooldown((seconds) => seconds - 1), 1000);
		return () => window.clearTimeout(timer);
	}, [cooldown]);

	const send = async () => {
		if (sending) return;
		setSending(true);
		setMessage(null);
		try {
			const result = await sendCode();
			if (result.status === "sent") {
				setChallengeId(result.challengeId);
				setLocked(false);
				setCode("");
				setMessage({ key: "codeSent", alert: false });
				setCooldown(RESEND_COOLDOWN_SECONDS);
			} else if (result.status === "wait") {
				setMessage({ key: "wait", alert: false });
				setCooldown(RESEND_COOLDOWN_SECONDS);
			} else {
				setMessage({ key: result.status === "rate_limited" ? "rateLimited" : "unavailable", alert: true });
			}
		} catch {
			setMessage({ key: "unavailable", alert: true });
		}
		setSending(false);
	};

	// The emailed code goes out as soon as the form opens (once per request).
	useEffect(() => {
		if (method !== "email" || sentFor.current === requestKey) return;
		sentFor.current = requestKey;
		void send();
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [method, requestKey]);

	const verify = async (value = code) => {
		if (value.length !== CODE_LENGTH || busy || locked) return;
		if (method === "email" && !challengeId) return;
		setBusy(true);
		setMessage(null);
		try {
			const result = method === "totp"
				? await verifyStepUpAuthenticatorCode({ data: { code: value } })
				: await verifyStepUpEmailCode({ data: { challengeId: challengeId!, code: value } });
			if (result.status === "ok") {
				await onConfirmed();
				setBusy(false);
				return;
			}
			if (result.status === "too_many") {
				setLocked(method === "email");
				setMessage({ key: method === "email" ? "tooManyEmail" : "tooManyTotp", alert: true });
			} else if (result.status === "expired") {
				setLocked(true);
				setMessage({ key: "expired", alert: true });
			} else {
				setMessage({ key: result.status === "wrong" ? "wrongCode" : "unavailable", alert: true });
			}
		} catch {
			setMessage({ key: "unavailable", alert: true });
		}
		setCode("");
		setBusy(false);
	};

	return (
		<div className="flex flex-col gap-5 px-6 py-6">
			{header}

			<div className="flex flex-col items-center gap-2 text-center">
				<div className="flex size-12 items-center justify-center rounded-md bg-primary/10">
					<ShieldCheck className="size-6 text-primary" aria-hidden="true" />
				</div>
				<p className="text-sm text-muted-foreground">
					{description}
				</p>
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
						if (message?.alert && !locked) setMessage(null);
					}}
					onComplete={verify}
					disabled={busy || locked || (method === "email" && !challengeId)}
					aria-label={text("codeLabel")}
					// oxlint-disable-next-line jsx-a11y/no-autofocus -- the form replaces the dialog's previous step (or opens it), so the field takes focus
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
						{text(message.key)}
					</p>
				) : null}
			</div>

			<div className="grid gap-2">
				<Button
					className="w-full rounded-md"
					onClick={() => verify()}
					disabled={code.length !== CODE_LENGTH || busy || locked || (method === "email" && !challengeId)}
				>
					{busy ? (
						<>
							<Loader2 className="me-2 size-4 animate-spin" aria-hidden="true" />
							{text("confirming")}
						</>
					) : (
						confirmLabel
					)}
				</Button>
				{method === "email" ? (
					<Button variant="ghost" className="w-full rounded-md" onClick={send} disabled={sending || cooldown > 0 || busy}>
						{sending ? text("sending") : cooldown > 0 ? text("resendIn", { seconds: cooldown }) : text("resend")}
					</Button>
				) : null}
			</div>

			<p className="text-center text-xs text-muted-foreground">{whyAsked}</p>
		</div>
	);
}
