import { useTranslations } from "@/i18n/react";

import { useEffect, useMemo } from "react";
import { Dices } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import {
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "@/components/ui/select";
import {
	RoomModelSettingsShell,
} from "@/components/(chat)/rooms/settings/RoomModelSettingsShell";
import type {
	RoomBaseModelSettings,
	RoomModelProfile,
} from "@/components/(chat)/rooms/useRoomModelSettings";
import {
	DEFAULT_SVG_AUTHOR_MODEL,
	filterImageCoreOptions,
	getImageExtraFields,
	getImageModelSchema,
	type CapabilityParamsById,
	type ImageExtraField,
	type ImageRoomParams,
} from "@/lib/chat/roomModelSettings";
import type { ParameterOption, ParameterValue } from "@/lib/models/modelParameters";

type ImageModelSettingsDialogProps = {
	open: boolean;
	onOpenChange: (open: boolean) => void;
	settings: RoomModelProfile<ImageRoomParams>;
	modelChoices: Array<{
		id: string;
		label: string;
		orgId: string;
		orgName: string;
	}>;
	selectedModelId?: string | null;
	/** The image options the catalogue stores for the model, laid over the built-in ones. */
	capabilityParamsById?: CapabilityParamsById;
	/** Text models that can write SVG output, for models that need one (GPT Image 2.6). */
	svgAuthorChoices?: Array<{ id: string; label: string }>;
	onModelChange: (modelId: string) => void;
	providerOptions: Array<{ id: string; name: string }>;
	supportedProvidersForModel?: string[];
	onUpdateBase: (partial: Partial<RoomBaseModelSettings>) => void;
	onUpdateParams: (partial: Partial<ImageRoomParams>) => void;
	onReset: () => void;
};

type ImageSettingsFormParams = Required<Pick<ImageRoomParams, "size" | "quality" | "style" | "background" | "outputFormat">>;

const BACKGROUND_LABEL_KEYS = {
	auto: "mediaStudio.backgroundAuto",
	transparent: "mediaStudio.backgroundTransparent",
	opaque: "mediaStudio.backgroundOpaque",
} as const;

function isKnownBackground(value: string): value is keyof typeof BACKGROUND_LABEL_KEYS {
	return Object.prototype.hasOwnProperty.call(BACKGROUND_LABEL_KEYS, value);
}

/** Translated names for settings several models share; others are shown from their field name. */
const PARAM_LABEL_KEYS = {
	seed: "mediaStudio.paramSeed",
	negative_prompt: "mediaStudio.paramNegativePrompt",
	steps: "mediaStudio.paramSteps",
	num_inference_steps: "mediaStudio.paramSteps",
	guidance: "mediaStudio.paramGuidance",
	guidance_scale: "mediaStudio.paramGuidance",
	cfg_scale: "mediaStudio.paramGuidance",
	output_compression: "mediaStudio.paramOutputCompression",
	complexity: "mediaStudio.paramComplexity",
	prompt_optimizer: "mediaStudio.paramPromptOptimizer",
	prompt_extend: "mediaStudio.paramPromptOptimizer",
	disable_prompt_enhanced: "mediaStudio.paramDisablePromptEnhanced",
	watermark: "mediaStudio.paramWatermark",
	safety_tolerance: "mediaStudio.paramSafetyTolerance",
	moderation: "mediaStudio.paramModeration",
	resolution: "mediaStudio.imageSize",
	area: "mediaStudio.imageSize",
	frame_count: "mediaStudio.paramFrameCount",
	frame_duration_ms: "mediaStudio.paramFrameDuration",
	scale_factor: "mediaStudio.paramScaleFactor",
} as const;

function isKnownParam(name: string): name is keyof typeof PARAM_LABEL_KEYS {
	return Object.prototype.hasOwnProperty.call(PARAM_LABEL_KEYS, name);
}

function humanizeParamName(name: string): string {
	const words = name.replace(/[_.-]+/g, " ").trim();
	return words.charAt(0).toUpperCase() + words.slice(1);
}

function pick(options: string[], current: string | undefined, fallback: string | undefined): string {
	if (current && options.includes(current)) return current;
	if (fallback && options.includes(fallback)) return fallback;
	return options[0] ?? "";
}

export function ImageModelSettingsDialog({
	open,
	onOpenChange,
	settings,
	modelChoices,
	selectedModelId,
	capabilityParamsById,
	svgAuthorChoices = [],
	onModelChange,
	providerOptions,
	supportedProvidersForModel,
	onUpdateBase,
	onUpdateParams,
	onReset,
}: ImageModelSettingsDialogProps) {
	const t = useTranslations("Product.chatRooms");
	const schema = useMemo(
		() => getImageModelSchema(selectedModelId ?? "", capabilityParamsById),
		[selectedModelId, capabilityParamsById],
	);
	const isAspectRatio = schema.sizeKind === "aspect_ratio";
	const isImageSize = schema.qualityKind === "image_size";
	const sizeLabel = isAspectRatio ? t("mediaStudio.aspectRatio") : t("resolution");
	const sizePlaceholder = isAspectRatio ? t("selectAspectRatio") : t("selectResolution");
	const qualityLabel = isImageSize ? t("mediaStudio.imageSize") : t("mediaStudio.quality");
	const qualityPlaceholder = isImageSize ? t("selectImageSize") : t("selectQuality");
	// Values the catalogue's rules allow with the rest of the selection (no transparent
	// background with JPEG, for example).
	const allowed = useMemo(() => {
		const filter = (name: Parameters<typeof filterImageCoreOptions>[1], options: string[]) =>
			filterImageCoreOptions(selectedModelId ?? "", name, options, settings.params, capabilityParamsById);
		return {
			quality: filter("quality", schema.qualityOptions),
			style: filter("style", schema.styleOptions),
			background: filter("background", schema.backgroundOptions),
			outputFormat: filter("output_format", schema.outputFormatOptions),
		};
	}, [schema, selectedModelId, settings.params, capabilityParamsById]);
	const normalizedParams = useMemo(() => {
		const size = pick(schema.sizeOptions, settings.params.size, schema.defaultSize) || "1024x1024";
		const quality = pick(allowed.quality, settings.params.quality, schema.defaultQuality);
		const style = allowed.style.length === 0 ? "" : pick(allowed.style, settings.params.style, undefined);
		const background = schema.backgroundOptions.length === 0
			? settings.params.background
			: pick(allowed.background, settings.params.background, schema.defaultBackground);
		// An empty output format leaves the provider's default, so it is a valid choice.
		const outputFormat = settings.params.outputFormat && allowed.outputFormat.includes(settings.params.outputFormat)
			? settings.params.outputFormat
			: (schema.defaultOutputFormat ?? "");
		return { size, quality, style, background, outputFormat } satisfies ImageSettingsFormParams;
	}, [schema, allowed, settings.params]);
	const extraFields = useMemo(
		() => getImageExtraFields(selectedModelId ?? "", settings.params, capabilityParamsById),
		[selectedModelId, settings.params, capabilityParamsById],
	);
	// Only GPT Image 2.6 needs a text model to write its SVG, and only when SVG is chosen.
	const showSvgAuthor = schema.svgAuthorRequired && normalizedParams.outputFormat === "svg";
	const svgAuthorOptions = useMemo(
		() => svgAuthorChoices.some((choice) => choice.id === DEFAULT_SVG_AUTHOR_MODEL)
			? svgAuthorChoices
			: [{ id: DEFAULT_SVG_AUTHOR_MODEL, label: DEFAULT_SVG_AUTHOR_MODEL }, ...svgAuthorChoices],
		[svgAuthorChoices],
	);
	const svgAuthorValue = settings.params.svgModel && svgAuthorOptions.some((option) => option.id === settings.params.svgModel)
		? settings.params.svgModel
		: DEFAULT_SVG_AUTHOR_MODEL;
	// A saved writer that is no longer offered falls back to the default, so what the
	// dialog shows is what the room sends. An empty list means the models haven't loaded.
	useEffect(() => {
		if (svgAuthorChoices.length > 0 && settings.params.svgModel && settings.params.svgModel !== svgAuthorValue) {
			onUpdateParams({ svgModel: svgAuthorValue });
		}
	}, [svgAuthorChoices.length, settings.params.svgModel, svgAuthorValue, onUpdateParams]);
	const svgAuthorLabel = (id: string) => svgAuthorOptions.find((option) => option.id === id)?.label ?? id;
	const extra = settings.params.extra ?? {};
	const setExtra = (name: string, value: ParameterValue | undefined) => {
		const next = { ...extra };
		if (value === undefined || value === "") delete next[name];
		else next[name] = value;
		onUpdateParams({ extra: next });
	};

	useEffect(() => {
		const patch: Partial<ImageRoomParams> = {};
		if (settings.params.size !== normalizedParams.size) patch.size = normalizedParams.size;
		if (settings.params.quality !== normalizedParams.quality) patch.quality = normalizedParams.quality;
		if (settings.params.style !== normalizedParams.style) patch.style = normalizedParams.style;
		if (settings.params.background !== normalizedParams.background) patch.background = normalizedParams.background;
		if ((settings.params.outputFormat ?? "") !== normalizedParams.outputFormat) patch.outputFormat = normalizedParams.outputFormat;
		if (Object.keys(patch).length > 0) {
			onUpdateParams(patch);
		}
	}, [normalizedParams, onUpdateParams, settings.params]);

	const backgroundLabel = (value: string) =>
		isKnownBackground(value) ? t(BACKGROUND_LABEL_KEYS[value]) : value;
	const fieldLabel = (name: string) =>
		isKnownParam(name) ? t(PARAM_LABEL_KEYS[name]) : humanizeParamName(name);
	const optionLabel = (option: ParameterOption) => {
		if (typeof option.label === "string" && option.label.trim()) return option.label;
		if (typeof option.value === "boolean") return option.value ? t("mediaStudio.optionOn") : t("mediaStudio.optionOff");
		return String(option.value);
	};
	const defaultOptionLabel = (field: ImageExtraField) =>
		field.defaultValue === undefined
			? t("mediaStudio.outputFormatDefault")
			: `${t("mediaStudio.outputFormatDefault")} (${optionLabel({ value: field.defaultValue })})`;
	const defaultHint = (field: ImageExtraField) =>
		field.defaultValue === undefined || typeof field.defaultValue === "boolean"
			? t("mediaStudio.outputFormatDefault")
			: String(field.defaultValue);

	return (
		<RoomModelSettingsShell
			open={open}
			onOpenChange={onOpenChange}
			title={t("imageSettings")}
			description={t("imageSettingsDescription")}
			settings={settings}
			modelChoices={modelChoices}
			selectedModelId={selectedModelId}
			onModelChange={onModelChange}
			providerOptions={providerOptions}
			supportedProvidersForModel={supportedProvidersForModel}
			onUpdateBase={onUpdateBase}
			onReset={onReset}
		>
			<div className="grid gap-3">
				<div className="grid gap-1.5">
					<Label>{sizeLabel}</Label>
					<Select
						value={normalizedParams.size}
						onValueChange={(value) => onUpdateParams({ size: value })}
					>
						<SelectTrigger>
							<SelectValue placeholder={sizePlaceholder} />
						</SelectTrigger>
						<SelectContent>
							{schema.sizeOptions.map((size) => (
								<SelectItem key={size} value={size}>
									{size}
								</SelectItem>
							))}
						</SelectContent>
					</Select>
				</div>
				{schema.qualityOptions.length > 0 ? (
					<div className="grid gap-1.5">
						<Label>{qualityLabel}</Label>
						<Select
							value={normalizedParams.quality}
							onValueChange={(value) => onUpdateParams({ quality: value })}
						>
							<SelectTrigger>
								<SelectValue placeholder={qualityPlaceholder} />
							</SelectTrigger>
							<SelectContent>
								{allowed.quality.map((quality) => (
									<SelectItem key={quality} value={quality}>
										{quality}
									</SelectItem>
								))}
							</SelectContent>
						</Select>
					</div>
				) : null}
				{schema.styleOptions.length > 0 ? (
					<div className="grid gap-1.5">
						<Label>{t("mediaStudio.style")}</Label>
						<Select
							value={normalizedParams.style}
							onValueChange={(value) => onUpdateParams({ style: value })}
						>
							<SelectTrigger>
								<SelectValue placeholder={t("selectStyle")} />
							</SelectTrigger>
							<SelectContent>
								{allowed.style.map((style) => (
									<SelectItem key={style} value={style}>
										{style}
									</SelectItem>
								))}
							</SelectContent>
						</Select>
					</div>
				) : null}
				{schema.backgroundOptions.length > 0 ? (
					<div className="grid gap-1.5">
						<Label>{t("mediaStudio.background")}</Label>
						<Select
							value={normalizedParams.background}
							onValueChange={(value) => onUpdateParams({ background: value })}
						>
							<SelectTrigger>
								<SelectValue placeholder={t("selectBackground")}>
									{backgroundLabel(normalizedParams.background)}
								</SelectValue>
							</SelectTrigger>
							<SelectContent>
								{allowed.background.map((background) => (
									<SelectItem key={background} value={background}>
										{backgroundLabel(background)}
									</SelectItem>
								))}
							</SelectContent>
						</Select>
					</div>
				) : null}
				{schema.outputFormatOptions.length > 0 ? (
					<div className="grid gap-1.5">
						<Label>{t("mediaStudio.outputFormat")}</Label>
						<Select
							value={normalizedParams.outputFormat || "default"}
							onValueChange={(value) => onUpdateParams({ outputFormat: value === "default" ? "" : value })}
						>
							<SelectTrigger>
								<SelectValue placeholder={t("selectOutputFormat")}>
									{normalizedParams.outputFormat
										? normalizedParams.outputFormat.toUpperCase()
										: t("mediaStudio.outputFormatDefault")}
								</SelectValue>
							</SelectTrigger>
							<SelectContent>
								{schema.defaultOutputFormat ? null : (
									<SelectItem value="default">{t("mediaStudio.outputFormatDefault")}</SelectItem>
								)}
								{allowed.outputFormat.map((format) => (
									<SelectItem key={format} value={format}>
										{format.toUpperCase()}
									</SelectItem>
								))}
							</SelectContent>
						</Select>
					</div>
				) : null}
				{showSvgAuthor ? (
					<div className="grid gap-1.5">
						<Label htmlFor="image-svg-author">{t("mediaStudio.svgAuthorModel")}</Label>
						<Select
							value={svgAuthorValue}
							onValueChange={(value) => onUpdateParams({ svgModel: value })}
						>
							<SelectTrigger id="image-svg-author">
								<SelectValue>{svgAuthorLabel(svgAuthorValue)}</SelectValue>
							</SelectTrigger>
							<SelectContent>
								{svgAuthorOptions.map((option) => (
									<SelectItem key={option.id} value={option.id}>
										{option.label}
									</SelectItem>
								))}
							</SelectContent>
						</Select>
						<p className="text-xs text-muted-foreground">{t("mediaStudio.svgAuthorHint")}</p>
					</div>
				) : null}
				{extraFields.map((field) => {
					const id = `image-param-${field.name}`;
					const value = extra[field.name];
					if (field.control === "switch") {
						const checked = typeof value === "boolean" ? value : field.defaultValue === true;
						return (
							<div key={field.name} className="flex items-center justify-between gap-3">
								<Label htmlFor={id}>{fieldLabel(field.name)}</Label>
								<Switch id={id} checked={checked} onCheckedChange={(next) => setExtra(field.name, next)} />
							</div>
						);
					}
					return (
						<div key={field.name} className="grid gap-1.5">
							<Label htmlFor={id}>{fieldLabel(field.name)}</Label>
							{field.control === "select" ? (
								<Select
									value={value === undefined ? "default" : String(value)}
									onValueChange={(next) => {
										const option = field.options.find((entry) => String(entry.value) === next);
										setExtra(field.name, option?.value);
									}}
								>
									<SelectTrigger id={id}>
										<SelectValue>
											{value === undefined
												? defaultOptionLabel(field)
												: optionLabel(field.options.find((option) => String(option.value) === String(value)) ?? { value })}
										</SelectValue>
									</SelectTrigger>
									<SelectContent>
										<SelectItem value="default">{defaultOptionLabel(field)}</SelectItem>
										{field.options.map((option) => (
											<SelectItem key={String(option.value)} value={String(option.value)}>
												{optionLabel(option)}
											</SelectItem>
										))}
									</SelectContent>
								</Select>
							) : field.control === "text" ? (
								<Input
									id={id}
									value={typeof value === "string" ? value : ""}
									maxLength={field.maxLength}
									onChange={(event) => setExtra(field.name, event.target.value)}
								/>
							) : (
								<div className="flex gap-2">
									<Input
										id={id}
										type="number"
										inputMode="numeric"
										min={field.min}
										max={field.max}
										step={field.step ?? (field.integer ? 1 : "any")}
										value={typeof value === "number" ? value : ""}
										placeholder={field.control === "seed" ? t("mediaStudio.seedRandom") : defaultHint(field)}
										onChange={(event) => {
											const raw = event.target.value.trim();
											const number = Number(raw);
											setExtra(field.name, raw === "" || !Number.isFinite(number) ? undefined : number);
										}}
									/>
									{field.control === "seed" ? (
										<Button
											type="button"
											variant="outline"
											size="icon"
											aria-label={t("mediaStudio.seedPickRandom")}
											title={t("mediaStudio.seedPickRandom")}
											onClick={() => setExtra(field.name, Math.floor(Math.random() * 2_147_483_647))}
										>
											<Dices />
										</Button>
									) : null}
								</div>
							)}
						</div>
					);
				})}
			</div>
		</RoomModelSettingsShell>
	);
}
