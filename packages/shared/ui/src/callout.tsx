import type { ReactNode } from "react";
import { CALLOUT_TONES as CALLOUT_TONE_CLASSES, type CalloutTone } from "@phaseo/app-kit/ui-recipes";
import { AlertCircle, AlertTriangle, CheckCircle2, Info, type LucideIcon } from "lucide-react";
import { Alert, AlertAction, AlertDescription, AlertTitle } from "./alert";
import { cn } from "./cn";

// The coloured, icon-led box the model pages use for notices. Use it for any
// explanation, warning or error shown inline on a page, instead of a grey box
// with a coloured left edge. The tone classes are shared with the mobile app's
// Callout (packages/shared/app-kit/src/ui-recipes/callout.ts).

export type { CalloutTone };

const CALLOUT_ICONS: Record<CalloutTone, LucideIcon> = {
	info: Info,
	success: CheckCircle2,
	warning: AlertTriangle,
	critical: AlertCircle,
};

const toneStyle = (tone: CalloutTone) => ({
	icon: CALLOUT_ICONS[tone],
	className: `${CALLOUT_TONE_CLASSES[tone].surface} ${CALLOUT_TONE_CLASSES[tone].title}`,
	descriptionClassName: CALLOUT_TONE_CLASSES[tone].description,
});

export const CALLOUT_TONES: Record<CalloutTone, { icon: LucideIcon; className: string; descriptionClassName: string }> = {
	info: toneStyle("info"),
	success: toneStyle("success"),
	warning: toneStyle("warning"),
	critical: toneStyle("critical"),
};

// With an action, the alert's absolutely placed action slot becomes a grid cell instead: a third
// column beside the text from `sm` up, and a row under the text (wrapping) below that, so buttons
// of any width never overlap the message.
const CALLOUT_WITH_ACTION = "has-data-[slot=alert-action]:pr-4 sm:has-[>svg]:grid-cols-[auto_1fr_auto]";
const CALLOUT_ACTION =
	"static col-start-2 mt-2 flex flex-wrap items-center gap-2 sm:col-start-3 sm:row-span-2 sm:row-start-1 sm:mt-0 sm:ml-2 sm:justify-end sm:self-center";

export function Callout({
	tone = "info",
	title,
	icon,
	role = "note",
	className,
	children,
	action,
}: {
	tone?: CalloutTone;
	title?: ReactNode;
	/** Replaces the tone's icon. */
	icon?: LucideIcon;
	/** "note" for static explanations; "status" or "alert" when the box appears in response to something. */
	role?: "note" | "status" | "alert";
	className?: string;
	children?: ReactNode;
	/** Buttons or links for the notice: at the right on wide screens, under the text on narrow ones. */
	action?: ReactNode;
}) {
	const style = CALLOUT_TONES[tone];
	const Icon = icon ?? style.icon;
	return (
		<Alert role={role} className={cn(style.className, action ? CALLOUT_WITH_ACTION : null, className)}>
			<Icon className="h-4 w-4" aria-hidden="true" />
			{title ? <AlertTitle>{title}</AlertTitle> : null}
			{children ? <AlertDescription className={style.descriptionClassName}>{children}</AlertDescription> : null}
			{action ? <AlertAction className={CALLOUT_ACTION}>{action}</AlertAction> : null}
		</Alert>
	);
}
