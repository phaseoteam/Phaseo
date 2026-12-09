// "Confirm it's you" inside the purchase dialog: the risk score found this purchase unlike the
// account's usual ones, so the person proves it's them before paying.
import { ArrowLeft } from "lucide-react";
import { useTranslations } from "@/i18n/react";
import { Button } from "@/components/ui/button";
import { ConfirmItsYouForm } from "@/components/step-up/ConfirmItsYouForm";
import { sendPurchaseStepUpCode } from "@/features/step-up/actions";

export type PurchaseStepUp = {
	assessmentId: string;
	workspaceId: string;
	amountCents: number;
	methods: Array<"totp" | "email">;
};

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
	const text = (key: string) => t(`credits.stepUp.${key}` as never);
	const method = stepUp.methods.includes("totp") ? "totp" : "email";
	return (
		<ConfirmItsYouForm
			method={method}
			requestKey={stepUp.assessmentId}
			sendCode={() => sendPurchaseStepUpCode({
				data: { assessmentId: stepUp.assessmentId, workspaceId: stepUp.workspaceId, amountCents: stepUp.amountCents },
			})}
			header={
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
			}
			description={method === "totp" ? text("descriptionTotp") : text("descriptionEmail")}
			confirmLabel={text("confirmAndPay")}
			whyAsked={text("whyAsked")}
			onConfirmed={onConfirmed}
		/>
	);
}
