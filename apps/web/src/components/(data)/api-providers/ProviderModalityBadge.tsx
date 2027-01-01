import type { LucideIcon } from "lucide-react";
import { useTranslations } from "@/i18n/react";
import { HoverCard, HoverCardContent, HoverCardHeader, HoverCardRows, HoverCardTrigger } from "@/components/ui/hover-card";
import { getModalityTone } from "@/lib/models/modalityStyles";
import { cn } from "@/lib/utils";
import { DisplayNumber } from "@/components/display/DisplayValue";

type ProviderModalityBadgeProps = {
	showLabel?: boolean;
	count?: number;
	label: string;
	modality: string;
	icon: LucideIcon;
	inputCount: number;
	outputCount: number;
};

export function ProviderModalityBadge({
	showLabel = false,
	count,
	label,
	modality,
	icon: Icon,
	inputCount,
	outputCount,
}: ProviderModalityBadgeProps) {
	const tone = getModalityTone(modality);
	const t = useTranslations("Catalogue.providerModelList");

	return (
		<HoverCard>
			<HoverCardTrigger asChild>
				{/* A button, so the surrounding provider card's click guard skips it. */}
				<button
					type="button"
					aria-label={label}
					className={cn(
						"inline-flex cursor-default items-center justify-center rounded-md outline-none ring-offset-background focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2",
						showLabel ? "gap-1 px-1.5 py-0.5 text-[11px] font-medium" : "size-6 p-0",
						tone.badgeClassName,
					)}
				>
					<Icon className={cn(showLabel ? "size-3" : "size-3.5", tone.iconClassName)} />
					{showLabel && label}
					{showLabel && count != null && <DisplayNumber value={count} />}
				</button>
			</HoverCardTrigger>
			<HoverCardContent className="w-56 space-y-2.5">
				<HoverCardHeader icon={<Icon className={tone.iconClassName} />} title={label} />
				<HoverCardRows
					rows={[
						{ key: "input", label: t("input"), value: <DisplayNumber value={inputCount} /> },
						{ key: "output", label: t("output"), value: <DisplayNumber value={outputCount} /> },
					]}
				/>
			</HoverCardContent>
		</HoverCard>
	);
}
