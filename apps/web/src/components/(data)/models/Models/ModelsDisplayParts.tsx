// The /models filter checkbox list and empty state.

import {
	useState,
	type ReactNode,
} from "react";
import { useTranslations } from "@/i18n/react";
import {
	RotateCcw,
	SearchX,
} from "lucide-react";
import type { LucideIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { getModalityTone } from "@/lib/models/modalityStyles";
import type {
	OptionCount,
} from "./modelsDisplay.types";
import { toTitleCase } from "./modelsDisplayLabels";

export function ModelsEmptyState({
	hasActiveQuery,
	onReset,
}: {
	hasActiveQuery: boolean;
	onReset: () => void;
}) {
	const t = useTranslations("Catalogue.models");
	const tFilters = useTranslations("Catalogue.models.filtersUi");

	return (
		<div className="flex min-h-[22rem] items-center justify-center rounded-lg border border-dashed border-border/80 bg-muted/15 px-6 py-12 text-center">
			<div className="flex max-w-sm flex-col items-center">
				<span className="inline-flex h-10 w-10 items-center justify-center rounded-full bg-muted text-muted-foreground">
					<SearchX className="h-5 w-5" />
				</span>
				<h2 className="mt-4 text-lg font-semibold tracking-tight">
					{t("noResults")}
				</h2>
				<p className="mt-1 text-sm text-muted-foreground">
					{hasActiveQuery
						? t("tryDifferent")
						: t("noModelsAvailableForView")}
				</p>
				{hasActiveQuery ? (
					<Button
						type="button"
						size="sm"
						className="mt-5 gap-2"
						onClick={onReset}
					>
						<RotateCcw className="h-3.5 w-3.5" />
						{tFilters("resetFiltersAndSearch")}
					</Button>
				) : null}
			</div>
		</div>
	);
}

export function FilterCheckboxList({
	options,
	selected,
	onToggle,
	labelForValue,
	iconForValue,
	renderStart,
	toneForValue,
	collapsedLimit,
}: {
	options: OptionCount[];
	selected: string[];
	onToggle: (value: string) => void;
	labelForValue?: (value: string) => string;
	iconForValue?: (value: string) => LucideIcon;
	renderStart?: (options: {
		value: string;
		label: string;
		checked: boolean;
	}) => ReactNode;
	toneForValue?: (value: string) => ReturnType<typeof getModalityTone>;
	collapsedLimit?: number;
}) {
	const tFilters = useTranslations("Catalogue.models.filtersUi");
	const [expanded, setExpanded] = useState(false);

	const canCollapse =
		Number.isFinite(collapsedLimit) &&
		Number(collapsedLimit) > 0 &&
		options.length > Number(collapsedLimit);
	const visibleOptions =
		canCollapse && !expanded
			? options.slice(0, Number(collapsedLimit))
			: options;
	const hiddenCount = options.length - visibleOptions.length;

	return (
		<div className="space-y-1.5">
			{options.length === 0 ? (
				<div className="px-2 text-xs text-muted-foreground">{tFilters("noOptions")}</div>
			) : (
				visibleOptions.map((option) => {
					const checked = selected.includes(option.value);
					const label = labelForValue
						? labelForValue(option.value)
						: toTitleCase(option.value);
					const Icon = iconForValue?.(option.value);
					const start = renderStart?.({
						value: option.value,
						label,
						checked,
					});
					const tone = toneForValue?.(option.value);

					return (
						<button
							key={option.value}
							type="button"
							onClick={() => onToggle(option.value)}
							className={cn(
								"group flex w-full items-center justify-between gap-2 rounded-md px-2 py-1.5 cursor-pointer transition-colors",
								checked
									? "bg-muted/45 text-foreground hover:bg-muted/55"
									: "hover:bg-muted/50",
							)}
							aria-pressed={checked}
						>
							<span className="flex items-center gap-2 min-w-0">
								{start ??
									(Icon ? (
										tone ? (
											<span
												className={cn(
													"inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-md border border-border/60 bg-background text-muted-foreground transition-colors",
													tone.sidebarIconHoverClassName,
													checked && tone.sidebarIconSelectedClassName,
												)}
											>
												<Icon className="h-3 w-3" />
											</span>
										) : (
											<Icon
												className={cn(
													"h-3.5 w-3.5 shrink-0",
													checked ? "text-primary" : "text-muted-foreground",
												)}
											/>
										)
									) : null)}
								<span className="text-sm truncate">{label}</span>
							</span>
							<span
								className={cn(
									"inline-flex min-w-5 shrink-0 justify-center text-[11px] tabular-nums",
									checked ? "text-foreground" : "text-muted-foreground",
								)}
							>
								{option.count}
							</span>
						</button>
					);
				})
			)}
			{canCollapse ? (
				<Button
					type="button"
					variant="ghost"
					size="sm"
					className="h-7 w-full justify-center text-xs"
					onClick={() => setExpanded((current) => !current)}
				>
					{expanded
						? tFilters("showLess")
						: tFilters("showMore", { count: hiddenCount })}
				</Button>
			) : null}
		</div>
	);
}
