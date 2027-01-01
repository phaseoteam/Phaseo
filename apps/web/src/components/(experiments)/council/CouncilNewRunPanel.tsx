// Council start screen: greeting, starter prompts and the hidden preset editor.
import { useTranslations } from "@/i18n/react";
import { ArrowRight, Check, Loader2, Save, Trash2, X } from "lucide-react";
import { Logo } from "@/components/Logo";
import { Button } from "@/components/ui/button";
import { Callout } from "@/components/ui/callout";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";
import type { SetState } from "./councilTypes";
import { clampModels, getLogoId, pickLogoId, getPresetRef } from "./councilHelpers";
import { ModelSearchSelect } from "./ModelSearchSelect";
import { useCouncilErrorLocalizer } from "./useCouncilErrorLocalizer";
import type { CouncilModelDisplay } from "./useCouncilModels";
import type { CouncilPresetsState } from "./useCouncilPresets";

type CouncilNewRunPanelProps = {
	heading?: string;
	description?: string;
	dayPeriod: "morning" | "afternoon" | "evening";
	firstName: string | undefined;
	setPrompt: SetState<string>;
	errorMessage: string | null;
	shouldCenterComposer: boolean;
	presetState: CouncilPresetsState;
	modelOptions: string[];
	modelDisplay: CouncilModelDisplay;
};

export function CouncilNewRunPanel({
	heading,
	description,
	dayPeriod,
	firstName,
	setPrompt,
	errorMessage,
	shouldCenterComposer,
	presetState,
	modelOptions,
	modelDisplay,
}: CouncilNewRunPanelProps) {
	const t = useTranslations("Product.experimentsCouncil");
	const chatT = useTranslations("Product.chat");
	const localizeCouncilError = useCouncilErrorLocalizer();
	const {
		corePresets,
		customUserPresets,
		selectedPreset,
		setSelectedPresetRef,
		isSavingPresetInline,
		setIsSavingPresetInline,
		presetNameDraft,
		setPresetNameDraft,
		isCreatingCustomPreset,
		isUpdatingCustomPreset,
		isDeletingCustomPreset,
		canSaveCustomPreset,
		canUpdateSelectedCustomPreset,
		canDeleteSelectedCustomPreset,
		updatePresetModels,
		removePresetModel,
		createCustomPreset,
		updateSelectedCustomPreset,
		deleteSelectedCustomPreset,
	} = presetState;
	const {
		modelMetaById,
		getLabel,
		getOptionLogoId,
		isFavoriteModel,
	} = modelDisplay;
	return (
		<div className={cn("mx-auto w-full max-w-3xl", shouldCenterComposer ? "flex flex-1 items-center" : "")}>
			<div className="w-full space-y-8">
				<div className="space-y-2 text-center">
					<h1 className="text-2xl font-semibold tracking-tight sm:text-3xl">
						{heading ?? chatT("greeting", { period: chatT(dayPeriod), name: firstName ? `, ${firstName}` : "" })}
					</h1>
					<p className="text-sm text-muted-foreground">
						{description ?? t("promptDescription")}
					</p>
</div>
<div className="grid gap-2 sm:grid-cols-2">
	{[
		{ label: t("starterPrompts.compareApproaches"), prompt: t("starterPrompts.compareApproachesPrompt") },
		{ label: t("starterPrompts.challengeIdea"), prompt: t("starterPrompts.challengeIdeaPrompt") },
		{ label: t("starterPrompts.reachRecommendation"), prompt: t("starterPrompts.reachRecommendationPrompt") },
		{ label: t("starterPrompts.exploreQuestion"), prompt: t("starterPrompts.exploreQuestionPrompt") },
	].map(({ label, prompt: starterPrompt }) => (
						<button
							key={label}
							type="button"
							onClick={() => setPrompt(starterPrompt)}
							className="group flex min-h-12 items-center justify-between gap-3 rounded-md border border-border bg-card px-3 py-2.5 text-left text-sm transition-colors hover:bg-muted/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
						>
							<span>{label}</span>
							<ArrowRight className="h-4 w-4 text-muted-foreground group-hover:text-foreground" />
						</button>
					))}
				</div>
				{errorMessage ? (
					<Callout tone="critical" role="alert">
						{localizeCouncilError(errorMessage)}
					</Callout>
				) : null}
				<div className="hidden space-y-5">
					<div className="space-y-2">
						<div className="flex flex-wrap items-center gap-1">
							{corePresets.map((preset) => {
								const isActive =
									selectedPreset && getPresetRef(selectedPreset) === getPresetRef(preset);
								return (
									<Button
										key={getPresetRef(preset)}
										type="button"
										variant="ghost"
										size="sm"
										className={cn(
											"h-7 rounded-md px-2.5 text-xs",
											isActive
												? "bg-primary text-primary-foreground hover:bg-primary/90 hover:text-primary-foreground"
												: "text-muted-foreground hover:bg-muted hover:text-foreground",
										)}
										onClick={() => setSelectedPresetRef(getPresetRef(preset))}
									>
										{preset.name}
									</Button>
								);
							})}

							{customUserPresets.length > 0 ? (
								<>
									<span className="px-1 text-xs text-muted-foreground">|</span>
									{customUserPresets.map((preset) => {
										const isActive =
											selectedPreset && getPresetRef(selectedPreset) === getPresetRef(preset);
										return (
											<Button
												key={getPresetRef(preset)}
												type="button"
												variant="ghost"
												size="sm"
												className={cn(
													"h-7 rounded-md px-2.5 text-xs",
													isActive
														? "bg-primary text-primary-foreground hover:bg-primary/90 hover:text-primary-foreground"
														: "text-muted-foreground hover:bg-muted hover:text-foreground",
												)}
												onClick={() => setSelectedPresetRef(getPresetRef(preset))}
											>
												{preset.name}
											</Button>
										);
									})}
								</>
							) : null}

							{canSaveCustomPreset ||
							canUpdateSelectedCustomPreset ||
							canDeleteSelectedCustomPreset ? (
								<>
									<span className="px-1 text-xs text-muted-foreground">|</span>
									{isSavingPresetInline ? (
										<div className="inline-flex items-center gap-1">
											<Input
												value={presetNameDraft}
												onChange={(event) => setPresetNameDraft(event.target.value)}
												placeholder={t("presetName")}
												className="h-7 w-32 text-xs"
												onKeyDown={(event) => {
													if (event.key === "Enter") {
														event.preventDefault();
														void createCustomPreset(presetNameDraft);
													}
													if (event.key === "Escape") {
														event.preventDefault();
														setIsSavingPresetInline(false);
														setPresetNameDraft("");
													}
												}}
											/>
											<Button
												type="button"
												variant="ghost"
												size="sm"
												className="h-7 rounded-md px-1.5 text-muted-foreground hover:bg-muted hover:text-foreground"
												onClick={() => {
													void createCustomPreset(presetNameDraft);
												}}
												disabled={isCreatingCustomPreset || presetNameDraft.trim().length === 0}
						aria-label={t("saveCustomPreset")}
											>
												{isCreatingCustomPreset ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Check className="h-3.5 w-3.5" />}
											</Button>
											<Button
												type="button"
												variant="ghost"
												size="sm"
												className="h-7 rounded-md px-1.5 text-muted-foreground hover:bg-muted hover:text-foreground"
												onClick={() => {
													setIsSavingPresetInline(false);
													setPresetNameDraft("");
												}}
												disabled={isCreatingCustomPreset}
						aria-label={t("cancelSavingPreset")}
											>
												<X className="h-3.5 w-3.5" />
											</Button>
										</div>
									) : (
										<>
											{canSaveCustomPreset ? (
												<Button
													type="button"
													variant="ghost"
													size="sm"
													className="h-7 gap-1.5 rounded-md px-2 text-xs text-muted-foreground hover:bg-muted hover:text-foreground"
													onClick={() => {
														setIsSavingPresetInline(true);
														setPresetNameDraft(t("defaultPresetName"));
													}}
												>
													<Save className="h-3 w-3" />
							{t("saveGroup")}
												</Button>
											) : null}
											{canUpdateSelectedCustomPreset ? (
												<Button
													type="button"
													variant="ghost"
													size="sm"
													className="h-7 rounded-md px-1.5 text-muted-foreground hover:bg-muted hover:text-foreground"
													onClick={() => {
														void updateSelectedCustomPreset();
													}}
													disabled={isUpdatingCustomPreset || isDeletingCustomPreset}
						aria-label={t("updatePreset")}
												>
													{isUpdatingCustomPreset ? (
														<Loader2 className="h-3.5 w-3.5 animate-spin" />
													) : (
														<Save className="h-3.5 w-3.5" />
													)}
												</Button>
											) : null}
											{canDeleteSelectedCustomPreset ? (
												<Button
													type="button"
													variant="ghost"
													size="sm"
													className="h-7 rounded-md px-1.5 text-muted-foreground hover:bg-destructive/10 hover:text-destructive"
													onClick={() => {
														void deleteSelectedCustomPreset();
													}}
													disabled={isDeletingCustomPreset || isUpdatingCustomPreset}
						aria-label={t("deletePreset")}
												>
													{isDeletingCustomPreset ? (
														<Loader2 className="h-3.5 w-3.5 animate-spin" />
													) : (
														<Trash2 className="h-3.5 w-3.5" />
													)}
												</Button>
											) : null}
										</>
									)}
								</>
							) : null}
						</div>
					</div>

					<div>
						<div className="flex flex-wrap items-center gap-2">
							{(selectedPreset?.sourceModels ?? []).map((model, index) => (
								<div key={`${index}-${model}`} className="group inline-flex items-center gap-1 rounded-md border border-border bg-background px-2 py-1">
									<span className="inline-flex h-5 w-5 items-center justify-center rounded-md border border-border bg-background">
										<Logo
											id={getLogoId(
												pickLogoId(
													modelMetaById.get(model)?.organisationId ?? null,
													modelMetaById.get(model)?.providerId ?? "unknown",
												),
											)}
											alt={model}
											width={12}
											height={12}
													className="h-3 w-3 rounded-none object-contain"
										/>
									</span>
									<ModelSearchSelect
										value={model}
										options={modelOptions}
										onSelect={(next) => {
											const updated = (selectedPreset?.sourceModels ?? []).map((entry, i) => (i === index ? next : entry));
											void updatePresetModels(updated);
										}}
										getLabel={getLabel}
										getLogoIdForOption={getOptionLogoId}
										isFavorite={isFavoriteModel}
										showChevron={false}
										className="h-6 min-w-0 w-auto border-0 bg-transparent px-0 text-sm shadow-none hover:bg-transparent"
									/>
									<Button
										type="button"
										size="icon"
										variant="ghost"
										className="h-5 w-0 overflow-hidden rounded-md p-0 opacity-0 transition-all duration-150 group-hover:w-5 group-hover:opacity-100 group-focus-within:w-5 group-focus-within:opacity-100 focus-visible:w-5 focus-visible:opacity-100"
										onClick={() => removePresetModel(index)}
									>
										<X className="h-3 w-3" />
									</Button>
								</div>
							))}
							{(selectedPreset?.sourceModels.length ?? 0) < 4 ? (
								<div className="inline-flex items-center gap-0.5 rounded-md border border-dashed border-border bg-muted/30 px-2 py-1">
									<ModelSearchSelect
										value=""
										options={modelOptions.filter((option) => !(selectedPreset?.sourceModels ?? []).includes(option))}
										onSelect={(next) => {
											const current = clampModels(selectedPreset?.sourceModels ?? []);
											void updatePresetModels([...current, next]);
										}}
										getLabel={getLabel}
										getLogoIdForOption={getOptionLogoId}
										isFavorite={isFavoriteModel}
										showChevron={false}
										placeholder={t("searchAddModel")}
										className="h-6 min-w-0 w-auto px-0 text-sm"
									/>
								</div>
							) : null}
						</div>
					</div>

						{errorMessage ? (
							<Callout tone="critical" role="alert">
								{localizeCouncilError(errorMessage)}
							</Callout>
						) : null}
				</div>
			</div>
		</div>
	);
}
