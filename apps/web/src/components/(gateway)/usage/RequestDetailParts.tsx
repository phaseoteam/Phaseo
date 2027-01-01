// Small pieces of the request detail dialog: the header, label/value rows and copyable text.

import React from "react";
import { useLocale, useTranslations } from "@/i18n/react";
import { useDisplayFormatters } from "@/components/providers/DisplayPreferencesProvider";
import { Info } from "lucide-react";
import {
	DialogTitle,
} from "@/components/ui/dialog";
import { Separator } from "@/components/ui/separator";
import {
	Tooltip,
	TooltipContent,
	TooltipTrigger,
} from "@/components/ui/tooltip";
import {
	RequestRow,
} from "@/features/gateway/usage/server-actions";
import { cn } from "@/lib/utils";
import { writeClipboardText } from "@/lib/clipboard";

export function RequestHeader({
	request,
	headerNavigation,
	actions,
}: {
	request: RequestRow;
	headerNavigation?: React.ReactNode;
	actions?: React.ReactNode;
}) {
	const t = useTranslations("SettingsUI");
	const locale = useLocale();
	const format = useDisplayFormatters();
	const timestamp = format.dateTime(request.created_at);
	return (
		<div>
			{/* pr-14 keeps the actions clear of the dialog's close button. */}
			<div className="flex items-start gap-3 px-5 py-4 pr-14 sm:px-6 sm:py-5 sm:pr-14">
				<div className="min-w-0 flex-1">
					<DialogTitle className="text-base font-semibold">{t("strings.Job details")}</DialogTitle>
					<div className="mt-2 flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground">
						<span>{timestamp}</span>
						<span aria-hidden="true">·</span>
						<CopyableText value={request.request_id} ariaLabel={t("strings.Copy generation id" as never)} />
					</div>
				</div>
				{actions || headerNavigation ? (
					<div className="flex shrink-0 items-center gap-2">
						{actions}
						{headerNavigation}
					</div>
				) : null}
			</div>
			<Separator />
		</div>
	);
}

export function DetailRows({
	items,
}: {
	items: Array<{ label: string; value: React.ReactNode; description?: string }>;
}) {
	const t = useTranslations("SettingsUI");
	const aboutLabel = (label: string) =>
		t("strings.About label" as never, { label } as never);

	return (
		<div className="space-y-2">
			{items.map((item) => (
				<div
					key={item.label}
					className="grid min-h-6 min-w-0 gap-1 sm:grid-cols-[minmax(0,1fr)_auto] sm:items-center sm:gap-4"
				>
					<div className="flex items-center gap-1.5 text-[11px] leading-5 text-muted-foreground">
						<span>{item.label}</span>
						{item.description ? (
							<Tooltip>
								<TooltipTrigger asChild>
									<button type="button" className="inline-flex shrink-0 text-muted-foreground hover:text-foreground" aria-label={aboutLabel(item.label)}>
										<Info className="size-3" />
									</button>
								</TooltipTrigger>
								<TooltipContent side="top" className="max-w-64 text-xs">
									{item.description}
								</TooltipContent>
							</Tooltip>
						) : null}
					</div>
					<div className="flex min-w-0 justify-start break-words text-left text-sm font-medium text-foreground sm:max-w-[18rem] sm:justify-end sm:text-right [&>div]:min-w-0 [&_code]:break-all">
						{item.value}
					</div>
				</div>
			))}
		</div>
	);
}

export function CopyableText({ value, ariaLabel }: { value: string; ariaLabel: string }) {
	const t = useTranslations("SettingsUI");
	const [copied, setCopied] = React.useState(false);
	const copy = React.useCallback(() => {
		void writeClipboardText(value).then((ok) => {
			if (!ok) {
				setCopied(false);
				return;
			}
			setCopied(true);
			window.setTimeout(() => setCopied(false), 1500);
		});
	}, [value]);

	return (
		<button
			type="button"
			onClick={copy}
			className={cn(
				"min-w-0 max-w-full truncate font-mono text-xs underline decoration-dotted underline-offset-4 transition-colors hover:text-foreground",
				copied ? "text-emerald-500" : "text-foreground",
			)}
			title={copied ? t("strings.copied" as never) : t("strings.Click to copy" as never)}
			aria-label={ariaLabel}
		>
			{value}
			<span className="sr-only" aria-live="polite">{copied ? t("strings.copied" as never) : ""}</span>
		</button>
	);
}
