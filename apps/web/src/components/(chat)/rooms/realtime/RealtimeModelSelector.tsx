// Model picker for the realtime room.
import { useMemo, useState } from "react";
import { useTranslations } from "@/i18n/react";
import { useDisplayFormatters } from "@/components/providers/DisplayPreferencesProvider";
import { Check } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
	ModelSelector,
	ModelSelectorContent,
	ModelSelectorEmpty,
	ModelSelectorGroup,
	ModelSelectorInput,
	ModelSelectorItem,
	ModelSelectorList,
	ModelSelectorTrigger,
} from "@/components/ai-elements/model-selector";
import { Logo } from "@/components/Logo";
import { groupModelsByReleaseMonth } from "@/components/(chat)/playgroundConfig";
import { cn } from "@/lib/utils";
import type { RealtimeModel } from "./realtimeTypes";
import { getRealtimeModelDisplayName } from "./realtimeCatalog";

export function RealtimeModelSelector({
	models,
	selectedModel,
	onSelectModel,
	disabled,
}: {
	models: RealtimeModel[];
	selectedModel: RealtimeModel | null;
	onSelectModel: (modelId: string) => void;
	disabled: boolean;
}) {

	const t = useTranslations("Product.chatRooms");
	const tModelPicker = useTranslations("Product.chat.modelPicker");
	const format = useDisplayFormatters();
	const [open, setOpen] = useState(false);
	const [searchValue, setSearchValue] = useState("");
	const normalizedSearch = searchValue.trim().toLowerCase();
	const filteredModels = normalizedSearch
		? models.filter((model) =>
				[
					model.label,
					model.model,
					model.providerLabel,
					model.provider,
					model.defaultVoice,
					...model.voices.map((voice) => voice.id),
					model.transport,
				]
					.join(" ")
					.toLowerCase()
					.includes(normalizedSearch),
			)
		: models;
	const groupedModels = useMemo(
		() =>
			normalizedSearch
				? [{ heading: tModelPicker("results", { count: filteredModels.length }), items: filteredModels }]
				: groupModelsByReleaseMonth(
					filteredModels,
					(date) => format.dateParts(date, { month: "long", year: "numeric", timeZone: "UTC" }),
				),
		[filteredModels, format, normalizedSearch, tModelPicker],
	);

	const handleOpenChange = (nextOpen: boolean) => {
		setOpen(nextOpen);
		if (!nextOpen) setSearchValue("");
	};

	return (
		<ModelSelector open={open} onOpenChange={handleOpenChange}>
			<ModelSelectorTrigger asChild>
				<Button
					type="button"
					variant="ghost"
					size="sm"
					disabled={disabled}
					className="h-8 max-w-[min(64vw,360px)] justify-start gap-1.5 px-2"
				>
					{selectedModel ? (
						<Logo
							id={selectedModel.logoId}
							alt={selectedModel.providerLabel}
							width={14}
							height={14}
							className="shrink-0 rounded"
						/>
					) : null}
					<span className="truncate text-xs">
						{selectedModel
							? getRealtimeModelDisplayName(selectedModel)
							: t("selectRealtimeModel")}
					</span>
				</Button>
			</ModelSelectorTrigger>
			<ModelSelectorContent
				title={t("selectRealtimeModel")}
				className="w-[min(92vw,560px)] max-w-none sm:max-w-none"
				commandProps={{ shouldFilter: false }}
			>
				<ModelSelectorInput
									placeholder={t("searchRealtimeModels")}
					value={searchValue}
					onValueChange={setSearchValue}
				/>
				<ModelSelectorList className="max-h-[70vh]" viewportClassName="p-3">
									<ModelSelectorEmpty>{t("noRealtimeModels")}</ModelSelectorEmpty>
					{groupedModels.map((group, index) => (
						<ModelSelectorGroup
							key={`${group.heading}-${index}`}
							heading={group.heading}
							className="pb-2 [&_[cmdk-group-heading]]:font-semibold [&_[cmdk-group-heading]]:text-foreground"
						>
							{group.items.map((model) => (
								<ModelSelectorItem
									key={model.id}
									value={model.id}
									onSelect={() => {
										onSelectModel(model.id);
										setOpen(false);
									}}
									keywords={[
										model.label,
										model.model,
										model.providerLabel,
										model.defaultVoice,
										...model.voices.map((voice) => voice.id),
										model.transport,
									]}
									className={cn(
										"flex min-h-8 items-center gap-2 py-1",
										model.id === selectedModel?.id && "bg-foreground/5",
									)}
								>
									<Logo
										id={model.logoId}
										alt={model.providerLabel}
										width={18}
										height={18}
										className="shrink-0 rounded"
									/>
									<div className="flex min-w-0 flex-1 items-center gap-1.5">
										<span className="truncate text-sm font-medium">
											{getRealtimeModelDisplayName(model)}
										</span>
										{model.id === selectedModel?.id ? (
											<Check className="h-4 w-4 shrink-0 text-foreground/70" />
										) : null}
									</div>
								</ModelSelectorItem>
							))}
						</ModelSelectorGroup>
					))}
				</ModelSelectorList>
			</ModelSelectorContent>
		</ModelSelector>
	);
}
