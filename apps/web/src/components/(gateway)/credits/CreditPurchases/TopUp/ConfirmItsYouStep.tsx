// "Confirm it's you" inside the purchase dialog: the risk score found this purchase unlike the
// account's usual ones, so the person proves it's them before paying. Accounts with two-factor
// sign-in enter a code from their authenticator app; others get a 6-digit code by email.
import { useEffect, useRef, useState } from "react";
import { ArrowLeft, Loader2, ShieldCheck } from "lucide-react";
import { useTranslations } from "@/i18n/react";
import { Button } from "@/components/ui/button";
import { InputOTP, InputOTPGroup, InputOTPSlot } from "@/components/ui/input-otp";
import {
	sendPurchaseStepUpCode,
	verifyPurchaseStepUpCode,
	verifyStepUpAuthenticatorCode,
} from "@/features/step-up/actions";

const CODE_LENGTH = 6;
const RESEND_COOLDOWN_SECONDS = 60;

export type PurchaseStepUp = {
	assessmentId: string;
	workspaceId: string;
	amountCents: number;
	methods: Array<"totp" | "email">;
};

type MessageKey =
	| "wrongCode"
	| "tooManyEmail"
	| "tooManyTotp"
	| "expired"
	| "wait"
	| "rateLimited"
	| "unavailable"
	| "codeSent";

export function ConfirmItsYouStep({
	stepUp,
	onConfirmed,
	onBack,
}: {
	stepUp: PurchaseStepUp;
	/** Called once confirmed; the dialog retries the purchase. */
	onConfirmed: () => Promise<void> | void;
	onBack: () => void;
}) {
	const t = useTranslations("SettingsUI");
	const text = (key: string, values?: Record<string, string | number>) => t(`credits.stepUp.${key}` as never, values as never);
	const method = stepUp.methods.includes("totp") ? "totp" : "email";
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
			const result = await sendPurchaseStepUpCode({
				data: { assessmentId: stepUp.assessmentId, workspaceId: stepUp.workspaceId, amountCents: stepUp.amountCents },
			});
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

	// The emailed code goes out as soon as this step opens (once per purchase).
	useEffect(() => {
		if (method !== "email" || sentFor.current === stepUp.assessmentId) return;
		sentFor.current = stepUp.assessmentId;
		void send();
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [method, stepUp.assessmentId]);

	const verify = async (value = code) => {
		if (value.length !== CODE_LENGTH || busy || locked) return;
		if (method === "email" && !challengeId) return;
		setBusy(true);
		setMessage(null);
		try {
			const result = method === "totp"
				? await verifyStepUpAuthenticatorCode({ data: { code: value } })
				: await verifyPurchaseStepUpCode({ data: { challengeId: challengeId!, code: value } });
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
			<div className="flex items-center gap-2">
				<Button
					type="button"
					variant="ghost"
					size="icon-sm"
					className="-ml-2 rounded-md text-muted-foreground hover:text-foreground"
					onClick={onBack}
					aria-label={text("back")}
				>
					<ArrowLeft className="size-4" />
				</Button>
				<h2 className="font-heading text-xl leading-none font-medium">{text("title")}</h2>
			</div>

			<div className="flex flex-col items-center gap-2 text-center">
				<div className="flex size-12 items-center justify-center rounded-md bg-primary/10">
					<ShieldCheck className="size-6 text-primary" aria-hidden="true" />
				</div>
				<p className="text-sm text-muted-foreground">
					{method === "totp" ? text("descriptionTotp") : text("descriptionEmail")}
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
					// oxlint-disable-next-line jsx-a11y/no-autofocus -- this step replaces the payment step inside the open dialog, so its initial focus cannot reach the field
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
						text("confirmAndPay")
					)}
				</Button>
				{method === "email" ? (
					<Button variant="ghost" className="w-full rounded-md" onClick={send} disabled={sending || cooldown > 0 || busy}>
						{sending ? text("sending") : cooldown > 0 ? text("resendIn", { seconds: cooldown }) : text("resend")}
					</Button>
				) : null}
			</div>

			<p className="text-center text-xs text-muted-foreground">{text("whyAsked")}</p>
		</div>
	);
}
