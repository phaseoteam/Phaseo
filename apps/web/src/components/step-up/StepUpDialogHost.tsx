// "Confirm it's you" before a sensitive action: opened by lib/client/stepUpPrompt when the server
// refuses an action until the person confirms (their Security settings, the workspace's policy,
// or Auto Top-Up). Once confirmed, the action runs again. Mounted once in the settings layout.
import { useEffect, useSyncExternalStore } from "react";
import { useTranslations } from "@/i18n/react";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { ConfirmItsYouForm } from "@/components/step-up/ConfirmItsYouForm";
import { sendActionStepUpCode } from "@/features/step-up/actions";
import { currentStepUpPrompt, registerStepUpHost, subscribeStepUpPrompt } from "@/lib/client/stepUpPrompt";

export default function StepUpDialogHost() {
	const t = useTranslations("SettingsUI");
	const pending = useSyncExternalStore(subscribeStepUpPrompt, currentStepUpPrompt, () => null);

	useEffect(() => registerStepUpHost(), []);

	if (!pending) return null;
	const { action, methods } = pending.required;
	const method = methods.includes("totp") ? "totp" : "email";
	const reason = t(`stepUp.dialog.reasons.${action}` as never);
	const description = action === "auto_top_up" && method === "totp"
		? t("stepUp.dialog.autoTopUp" as never)
		: t(`stepUp.dialog.${method === "totp" ? "descriptionTotp" : "descriptionEmail"}` as never, { reason } as never);

	return (
		<Dialog open onOpenChange={(open) => { if (!open) pending.settle(false); }}>
			<DialogContent className="overflow-hidden p-0 sm:max-w-md">
				<DialogDescription className="sr-only">{description}</DialogDescription>
				<ConfirmItsYouForm
					// A new request gets a fresh form (and, by email, a fresh code).
					key={pending.id}
					method={method}
					requestKey={String(pending.id)}
					sendCode={() => sendActionStepUpCode({ data: { action } })}
					header={<DialogTitle className="font-heading text-xl leading-none font-medium">{t("credits.stepUp.title" as never)}</DialogTitle>}
					description={description}
					confirmLabel={t("stepUp.dialog.confirm" as never)}
					whyAsked={t("stepUp.dialog.whyAsked" as never)}
					onConfirmed={() => pending.settle(true)}
				/>
			</DialogContent>
		</Dialog>
	);
}
