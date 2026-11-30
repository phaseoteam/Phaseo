// Council header: the source model picker, or the result title once a run is open.
import { useTranslations } from "@/i18n/react";
import { ChevronsUpDown, X } from "lucide-react";
import { Logo } from "@/components/Logo";
import { RoomModelSelector } from "@/components/(chat)/RoomModelSelector";
import { Button } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { SidebarTrigger } from "@/components/ui/sidebar";
import type { GatewaySupportedModel } from "@/lib/fetchers/gateway/getGatewaySupportedModelIds";
import type { ExperimentsCouncilRunRecord } from "@/lib/indexeddb/experimentsCouncil";
import { getPresetRef } from "./councilHelpers";
import { ModelSearchSelect } from "./ModelSearchSelect";
import type { CouncilModelDisplay } from "./useCouncilModels";
import type { CouncilPresetsState } from "./useCouncilPresets";

type CouncilHeaderProps = {
	selectedRun: ExperimentsCouncilRunRecord | null;
	availableModels: GatewaySupportedModel[];
	modelOptions: string[];
	presetState: CouncilPresetsState;
	modelDisplay: CouncilModelDisplay;
};

export function CouncilHeader({
	selectedRun,
	availableModels,
	modelOptions,
	presetState,
	modelDisplay,
}: CouncilHeaderProps) {
	const t = useTranslations("Product.experimentsCouncil");
	const {
		corePresets,
		selectedPreset,
		setSelectedPresetRef,
		updatePresetModels,
		removePresetModel,
	} = presetState;
	const {
		getLabel,
		getOptionLogoId,
		isFavoriteModel,
	} = modelDisplay;
	return (
		<header className="flex shrink-0 items-center justify-between gap-2 border-b border-border px-3 py-3 md:px-5">
			<div className="flex min-w-0 flex-1 items-center gap-1">
				<SidebarTrigger className="group -ml-1" />
				{selectedRun ? (
					<p className="truncate text-sm font-medium leading-8">{t("fusionResult")}</p>
				) : (
					<>
						<RoomModelSelector
							models={availableModels}
							selectedModelIds={selectedPreset?.sourceModels ?? []}
							onSelectModel={(modelId) => {
								const current = selectedPreset?.sourceModels ?? [];
								if (current.includes(modelId) || current.length >= 4) return;
								void updatePresetModels([...current, modelId]);
							}}
							onRemoveModel={(modelId) => {
								void updatePresetModels(
									(selectedPreset?.sourceModels ?? []).filter((id) => id !== modelId),
								);
							}}
							onRemoveAllModels={() => void updatePresetModels([])}
						/>
						<div className="hidden">
					<Popover>
						<PopoverTrigger asChild>
							<Button variant="outline" className="h-9 gap-2 rounded-md px-2.5">
								<div className="flex -space-x-1.5">
									{(selectedPreset?.sourceModels ?? []).slice(0, 3).map((model) => (
									<span key={model} className="inline-flex h-5 w-5 items-center justify-center rounded-md border border-background bg-muted">
											<Logo
												id={getOptionLogoId(model)}
												alt=""
												width={12}
												height={12}
												className="h-3 w-3 rounded-none object-contain"
											/>
										</span>
									))}
								</div>
				<span className="text-sm">{t("modelsCount", { count: selectedPreset?.sourceModels.length ?? 0 })}</span>
								<ChevronsUpDown className="h-3.5 w-3.5 text-muted-foreground" />
							</Button>
						</PopoverTrigger>
						<PopoverContent align="start" className="w-[min(92vw,380px)] rounded-md p-3">
							<div className="space-y-4">
								<div>
					<p className="text-sm font-medium">{t("fusionModels")}</p>
					<p className="text-xs text-muted-foreground">{t("fusionModelsDescription")}</p>
								</div>
								<div className="flex flex-wrap gap-1">
									{corePresets.map((preset) => (
										<Button
											key={getPresetRef(preset)}
											type="button"
											variant={selectedPreset && getPresetRef(selectedPreset) === getPresetRef(preset) ? "secondary" : "ghost"}
											size="sm"
											className="h-7 rounded-md px-2 text-xs"
											onClick={() => setSelectedPresetRef(getPresetRef(preset))}
										>
											{preset.name}
										</Button>
									))}
								</div>
								<div className="space-y-1.5">
									{(selectedPreset?.sourceModels ?? []).map((model, index) => (
										<div key={`${model}-${index}`} className="flex items-center gap-2 rounded-md border border-border p-1.5">
									<Logo id={getOptionLogoId(model)} alt="" width={16} height={16} className="h-4 w-4 rounded-none object-contain" />
											<ModelSearchSelect
												value={model}
												options={modelOptions}
												onSelect={(next) => void updatePresetModels((selectedPreset?.sourceModels ?? []).map((entry, itemIndex) => itemIndex === index ? next : entry))}
												getLabel={getLabel}
												getLogoIdForOption={getOptionLogoId}
												isFavorite={isFavoriteModel}
												className="h-7 min-w-0 flex-1 justify-start border-0 px-1 shadow-none"
											/>
											<Button type="button" variant="ghost" size="icon" className="h-7 w-7 rounded-md" onClick={() => removePresetModel(index)} aria-label={`Remove ${getLabel(model)}`}>
												<X className="h-3.5 w-3.5" />
											</Button>
										</div>
									))}
								</div>
								{(selectedPreset?.sourceModels.length ?? 0) < 4 ? (
									<ModelSearchSelect
										value=""
										options={modelOptions.filter((model) => !(selectedPreset?.sourceModels ?? []).includes(model))}
										onSelect={(next) => void updatePresetModels([...(selectedPreset?.sourceModels ?? []), next])}
										getLabel={getLabel}
										getLogoIdForOption={getOptionLogoId}
										isFavorite={isFavoriteModel}
											placeholder={t("searchAddModel")}
										className="w-full justify-start rounded-md"
									/>
								) : null}
							</div>
						</PopoverContent>
					</Popover>
						</div>
					</>
				)}
			</div>
		</header>
	);
}
