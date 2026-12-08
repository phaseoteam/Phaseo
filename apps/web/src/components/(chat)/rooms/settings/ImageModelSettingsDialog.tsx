import { useTranslations } from "@/i18n/react";

import { useEffect, useMemo } from "react";
import { Label } from "@/components/ui/label";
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
	getImageModelSchema,
	type CapabilityParamsById,
	type ImageRoomParams,
} from "@/lib/chat/roomModelSettings";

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
	const normalizedParams = useMemo(() => {
		const size = pick(schema.sizeOptions, settings.params.size, schema.defaultSize) || "1024x1024";
		const quality = pick(schema.qualityOptions, settings.params.quality, schema.defaultQuality);
		const style = schema.styleOptions.length === 0 ? "" : pick(schema.styleOptions, settings.params.style, undefined);
		const background = schema.backgroundOptions.length === 0
			? settings.params.background
			: pick(schema.backgroundOptions, settings.params.background, schema.defaultBackground);
		// An empty output format leaves the provider's default, so it is a valid choice.
		const outputFormat = settings.params.outputFormat && schema.outputFormatOptions.includes(settings.params.outputFormat)
			? settings.params.outputFormat
			: (schema.defaultOutputFormat ?? "");
		return { size, quality, style, background, outputFormat } satisfies ImageSettingsFormParams;
	}, [schema, settings.params]);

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
								{schema.qualityOptions.map((quality) => (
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
								{schema.styleOptions.map((style) => (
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
								<SelectValue placeholder={t("selectBackground")} />
							</SelectTrigger>
							<SelectContent>
								{schema.backgroundOptions.map((background) => (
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
								<SelectValue placeholder={t("selectOutputFormat")} />
							</SelectTrigger>
							<SelectContent>
								{schema.defaultOutputFormat ? null : (
									<SelectItem value="default">{t("mediaStudio.outputFormatDefault")}</SelectItem>
								)}
								{schema.outputFormatOptions.map((format) => (
									<SelectItem key={format} value={format}>
										{format.toUpperCase()}
									</SelectItem>
								))}
							</SelectContent>
						</Select>
					</div>
				) : null}
			</div>
		</RoomModelSettingsShell>
	);
}
