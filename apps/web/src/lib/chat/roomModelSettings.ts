import {
	normalizeParameterSpecs,
	parameterOptions,
	resolveParameterSpec,
	type ParameterOption,
	type ParameterSelection,
	type ParameterSpec,
	type ParameterSpecs,
	type ParameterType,
	type ParameterValue,
} from "@/lib/models/modelParameters";

export type AudioMode = "speech" | "transcription" | "translation" | "music";
export const CHAT_AUDIO_SPEECH_FORMAT = "mp3";

export type AudioModeSupport = {
	speech: boolean;
	transcription: boolean;
	translation: boolean;
	music: boolean;
};

export type ImageRoomParams = {
	size: string;
	quality: string;
	style: string;
	background: string;
	/** `output_format`; empty (or missing in older saved settings) leaves the provider default. */
	outputFormat?: string;
	/**
	 * The OpenAI text model that writes GPT Image's SVG output (`svg.model`); used only
	 * with SVG output on routes that take it. Missing means DEFAULT_SVG_AUTHOR_MODEL.
	 */
	svgModel?: string;
	n: number;
	/**
	 * Other settings the catalogue lists for the route (seed, negative_prompt, steps…),
	 * by request field. A missing field leaves the provider's default.
	 */
	extra?: Record<string, ParameterValue>;
};

export type VideoRoomParams = {
	duration: number;
	size: string;
	n: number;
};

export type AudioRoomParams = {
	speechVoice: string;
	speechFormat: string;
	speechSpeed: number;
	transcriptionLanguage: string;
	transcriptionPrompt: string;
	transcriptionResponseFormat: string;
	translationPrompt: string;
	translationResponseFormat: string;
};

export type ModerationRoomParams = {
	scoreThreshold: number;
};

export type EmbeddingsRoomParams = {
	dimensions: number | null;
	encodingFormat: "float" | "base64";
};

type ImageModelSchema = {
	/**
	 * `google-image`: `sizeOptions` are aspect ratios and `qualityOptions` are the
	 * Gemini `imageSize` values (the room labels them as such).
	 */
	variant: "dalle2" | "dalle3" | "gpt-image" | "hy-image" | "google-image" | "generic";
	sizeOptions: string[];
	/** What `size` holds, which sets its label: pixel sizes, or aspect ratios (Gemini). */
	sizeKind: "resolution" | "aspect_ratio";
	/** The request field for the size: `aspect_ratio` when the route stores only that. */
	sizeParam: "size" | "aspect_ratio";
	defaultSize?: string;
	qualityOptions: string[];
	/** What `quality` holds: a quality level, or an image size tier such as 2K (Gemini). */
	qualityKind: "quality" | "image_size";
	/** Used when the stored quality isn't offered; the first quality option otherwise. */
	defaultQuality?: string;
	styleOptions: string[];
	/** Sends `background` without a list of values (GPT Image's built-in schema). */
	supportsBackground: boolean;
	/** Background values the catalogue lists; when set, only these are sent. */
	backgroundOptions: string[];
	defaultBackground?: string;
	/** Output formats the catalogue lists (`output_format`); empty leaves the provider's default. */
	outputFormatOptions: string[];
	defaultOutputFormat?: string;
	/**
	 * SVG output needs a text model to write it (`svg.model`, GPT Image 2.6). Nano Banana 3
	 * writes SVG itself and stores no `svg` parameter.
	 */
	svgAuthorRequired: boolean;
	maxCount: number;
	/** Every image setting the catalogue stores for the route; empty for built-in schemas. */
	specs: ParameterSpecs;
};

type VideoModelSchema = {
	sizeOptions: string[];
	durationOptions: number[];
	durationOptionsBySize?: Record<string, number[]>;
	maxCount: number;
	defaultSize?: string;
	defaultDuration?: number;
};

type AudioModelSchema = {
	voiceOptions: string[];
	/** Display names for voice ids, when the catalogue gives them. */
	voiceLabels?: Record<string, string>;
	/** Any voice id is accepted (ElevenLabs voice libraries); voiceOptions are suggestions. */
	customVoice?: boolean;
	formatOptions: string[];
	supportsSpeechSpeed: boolean;
	/** The provider's speed range, when it is narrower than 0.25 to 4. */
	speedRange?: { min: number; max: number };
	supportsLanguageHint: boolean;
};

const DEFAULT_SPEED_RANGE = { min: 0.25, max: 4 };

export type CapabilityParamsById = Record<string, unknown> | null | undefined;

const AUDIO_MODE_SUPPORT_FALLBACK: AudioModeSupport = {
	speech: true,
	transcription: true,
	translation: true,
	music: false,
};

type EmbeddingsModelSchema = {
	supportsDimensions: boolean;
	maxDimensions: number;
};

function modelIdIncludes(modelId: string, hints: string[]) {
	const normalized = modelId.toLowerCase();
	return hints.some((hint) => normalized.includes(hint));
}


function dedupeStrings(values: string[]): string[] {
	return Array.from(
		new Set(values.map((value) => value.trim()).filter(Boolean)),
	);
}

/** Voice ids (default first is applied by the caller) from a route's stored params. */
function readVoiceSpec(params: unknown): ParameterSpec | undefined {
	const specs = normalizeParameterSpecs(params);
	return specs.voice ?? specs.voices;
}

function readVoiceIdsFromParams(params: unknown): string[] {
	return dedupeStrings(parameterOptions(readVoiceSpec(params)).map((option) => String(option.value)));
}

function readDefaultVoiceFromParams(params: unknown): string | null {
	const value = readVoiceSpec(params)?.default;
	return typeof value === "string" && value.trim() ? value.trim() : null;
}

function getCapabilityParams(
	paramsById: CapabilityParamsById,
	capabilityIds: string[],
): unknown {
	if (!paramsById) return null;
	for (const capabilityId of capabilityIds) {
		const params = paramsById[capabilityId];
		if (params) return params;
	}
	return null;
}

/** Stored speed bounds replace the built-in ones; either bound may be stored alone. */
function applySpeedParams(schema: AudioModelSchema, params: unknown): AudioModelSchema {
	const speed = normalizeParameterSpecs(params).speed;
	if (!speed || (speed.min === undefined && speed.max === undefined)) return schema;
	const current = schema.speedRange ?? DEFAULT_SPEED_RANGE;
	return { ...schema, speedRange: { min: speed.min ?? current.min, max: speed.max ?? current.max } };
}

function applyVoiceParams(
	builtIn: AudioModelSchema,
	params: unknown,
): AudioModelSchema {
	const schema = applySpeedParams(builtIn, params);
	const voiceOptions = readVoiceIdsFromParams(params);
	if (voiceOptions.length === 0) return schema;
	const voiceSpec = readVoiceSpec(params);
	const voiceLabels = Object.fromEntries(
		parameterOptions(voiceSpec)
			.filter((option) => typeof option.label === "string" && option.label.trim())
			.map((option) => [String(option.value), String(option.label)]),
	);
	const defaultVoice = readDefaultVoiceFromParams(params);
	const orderedVoiceOptions =
		defaultVoice && voiceOptions.includes(defaultVoice)
			? [defaultVoice, ...voiceOptions.filter((voice) => voice !== defaultVoice)]
			: voiceOptions;
	// A stored list decides whether other ids are allowed: the gateway rejects ids
	// outside a closed list, so the built-in custom-voice field is dropped then.
	return {
		...schema,
		voiceOptions: orderedVoiceOptions,
		...(Object.keys(voiceLabels).length > 0 ? { voiceLabels } : {}),
		customVoice: Boolean(voiceSpec?.open),
	};
}

// Gemini 3 Pro Image and 2.5 Flash Image take these 10 aspect ratios; the newer
// Gemini image models (3.1 Flash Image, Nano Banana 2.1 and 3) add 1:4, 4:1, 1:8
// and 8:1. Mirrors googleImageAspectRatios in the gateway's Google image endpoint.
const GOOGLE_IMAGE_STANDARD_RATIOS = ["1:1", "2:3", "3:2", "3:4", "4:3", "4:5", "5:4", "9:16", "16:9", "21:9"];
const GOOGLE_IMAGE_EXTENDED_RATIOS = [...GOOGLE_IMAGE_STANDARD_RATIOS, "1:4", "4:1", "1:8", "8:1"];

/** Gemini image models, which take an aspect ratio and an `imageSize` instead of pixel sizes. */
function getGoogleImageSchema(modelId: string): ImageModelSchema | null {
	const id = modelId.toLowerCase();
	if (!/nano-banana|gemini[^/]*image/.test(id)) return null;
	const legacy = /gemini-3-pro-image|gemini-2[.-]5-flash-image/.test(id);
	// https://aistudio.google.com/docs/image-generation: 8K is Nano Banana 3 only, and 512 is
	// Gemini 3.1 Flash Image only ("not supported on Gemini Nano Banana 3 or Gemini Nano Banana 2.1").
	const qualityOptions = /nano-banana-3/.test(id)
		? ["1K", "2K", "4K", "8K"]
		: /gemini-2[.-]5-flash-image/.test(id)
			? []
			: /gemini-3[.-]1-flash-image/.test(id)
				? ["512", "1K", "2K", "4K"]
				: ["1K", "2K", "4K"];
	return imageSchema({
		variant: "google-image",
		sizeOptions: legacy ? GOOGLE_IMAGE_STANDARD_RATIOS : GOOGLE_IMAGE_EXTENDED_RATIOS,
		sizeKind: "aspect_ratio",
		qualityOptions,
		qualityKind: "image_size",
		defaultQuality: qualityOptions.includes("1K") ? "1K" : undefined,
		maxCount: 4,
	});
}

function imageSchema(
	schema: Pick<ImageModelSchema, "variant" | "sizeOptions" | "qualityOptions" | "maxCount"> & Partial<ImageModelSchema>,
): ImageModelSchema {
	return {
		sizeKind: "resolution",
		sizeParam: "size",
		qualityKind: "quality",
		styleOptions: [],
		supportsBackground: false,
		backgroundOptions: [],
		outputFormatOptions: [],
		svgAuthorRequired: false,
		specs: {},
		...schema,
	};
}

function getBuiltInImageModelSchema(modelId: string): ImageModelSchema {
	const google = getGoogleImageSchema(modelId);
	if (google) return google;
	if (modelIdIncludes(modelId, ["hy-image-v3.5-preview"])) {
		return imageSchema({
			variant: "hy-image",
			sizeOptions: ["1024x1024", "1536x1536", "2048x2048"],
			qualityOptions: [],
			maxCount: 1,
		});
	}
	if (modelIdIncludes(modelId, ["dall-e-2"])) {
		return imageSchema({
			variant: "dalle2",
			sizeOptions: ["256x256", "512x512", "1024x1024"],
			qualityOptions: ["standard"],
			maxCount: 10,
		});
	}
	if (modelIdIncludes(modelId, ["dall-e-3"])) {
		return imageSchema({
			variant: "dalle3",
			sizeOptions: ["1024x1024", "1792x1024", "1024x1792"],
			qualityOptions: ["standard", "hd"],
			styleOptions: ["vivid", "natural"],
			maxCount: 1,
		});
	}
	if (modelIdIncludes(modelId, ["gpt-image"])) {
		return imageSchema({
			variant: "gpt-image",
			sizeOptions: ["1024x1024", "1536x1024", "1024x1536", "auto"],
			qualityOptions: ["low", "medium", "high", "auto"],
			supportsBackground: true,
			maxCount: 4,
		});
	}
	return imageSchema({
		variant: "generic",
		sizeOptions: ["1024x1024", "1280x720", "720x1280"],
		qualityOptions: ["standard"],
		maxCount: 4,
	});
}

const IMAGE_CAPABILITY_IDS = ["image.generate", "image.generation", "image.generations", "images.generations"];

function stringOptions(spec: ParameterSpec | undefined): string[] {
	return dedupeStrings(
		parameterOptions(spec)
			.map((option) => option.value)
			.filter((value): value is string => typeof value === "string"),
	);
}

function stringDefault(spec: ParameterSpec | undefined, options: string[]): string | undefined {
	return typeof spec?.default === "string" && options.includes(spec.default) ? spec.default : undefined;
}

/**
 * Image options stored for a route in `v2_route_capabilities.params` (sizes, qualities,
 * styles, backgrounds, output formats, their defaults and the image count limit), laid
 * over the built-in schema. Any part the catalogue leaves out keeps the built-in value,
 * so a new value added to the catalogue shows up in the room without a code change.
 */
function applyStoredImageParams(schema: ImageModelSchema, paramsById: CapabilityParamsById): ImageModelSchema {
	const params = getCapabilityParams(paramsById, IMAGE_CAPABILITY_IDS);
	if (!params) return schema;
	const specs = normalizeParameterSpecs(params);
	const next: ImageModelSchema = { ...schema, specs };

	const sizeSpec = specs.size ?? specs.aspect_ratio;
	const sizes = stringOptions(sizeSpec);
	if (sizes.length > 0) {
		next.sizeOptions = sizes;
		// xAI's Grok Imagine takes aspect_ratio, and reads size as its 1k/2k resolution.
		next.sizeParam = specs.size ? "size" : "aspect_ratio";
		next.defaultSize = stringDefault(sizeSpec, sizes);
		if (next.sizeParam === "aspect_ratio" || /aspect/i.test(sizeSpec?.upstream_name ?? "") || sizes.every((size) => /^\d+:\d+$/.test(size))) {
			next.sizeKind = "aspect_ratio";
		}
	}

	const qualities = stringOptions(specs.quality);
	// The generic built-in quality is a guess; a route that stores its settings without
	// a quality takes none.
	if (qualities.length === 0 && schema.variant === "generic" && Object.keys(specs).length > 0) {
		next.qualityOptions = [];
		next.defaultQuality = undefined;
	}
	if (qualities.length > 0) {
		next.qualityOptions = qualities;
		next.defaultQuality = stringDefault(specs.quality, qualities) ?? (qualities.includes(schema.defaultQuality ?? "") ? schema.defaultQuality : undefined);
		if (/imagesize|image_size/i.test(specs.quality?.upstream_name ?? "")) next.qualityKind = "image_size";
	}

	const styles = stringOptions(specs.style);
	if (styles.length > 0) next.styleOptions = styles;

	const backgrounds = stringOptions(specs.background);
	if (backgrounds.length > 0) {
		next.backgroundOptions = backgrounds;
		next.defaultBackground = stringDefault(specs.background, backgrounds);
	}

	const formats = stringOptions(specs.output_format);
	next.svgAuthorRequired = Boolean(specs.svg?.supported) && formats.includes("svg");
	if (formats.length > 0) {
		next.outputFormatOptions = formats;
		next.defaultOutputFormat = stringDefault(specs.output_format, formats);
	}

	const maxCount = specs.n?.max;
	if (typeof maxCount === "number" && Number.isFinite(maxCount) && maxCount >= 1) {
		next.maxCount = Math.floor(maxCount);
	}
	return next;
}

export function getImageModelSchema(modelId: string, capabilityParamsById?: CapabilityParamsById): ImageModelSchema {
	return applyStoredImageParams(getBuiltInImageModelSchema(modelId), capabilityParamsById);
}

/** The cheapest OpenAI text model the gateway prices for writing SVG output. */
export const DEFAULT_SVG_AUTHOR_MODEL = "openai/gpt-5-nano";

/** Settings the room shows with its own controls. */
const IMAGE_CORE_PARAMS = new Set(["size", "aspect_ratio", "quality", "style", "background", "output_format", "n"]);
/** Request fields that are not settings: inputs, transport, routing, and fields set elsewhere. */
const IMAGE_NON_SETTING_PARAMS = new Set([
	"model", "prompt", "response_format", "image", "images", "mask", "reference_images", "subject_reference",
	"stream", "partial_images", "user", "provider", "routing", "provider_options", "provider_params", "svg",
	"width", "height", "output_count", "input_dimension", "echo_upstream_request", "debug", "beta",
]);
/** Types for settings a route lists by name only, so the room can still offer them. */
const IMAGE_BARE_PARAM_TYPES: Record<string, ParameterType> = {
	seed: "integer",
	negative_prompt: "string",
	steps: "integer",
	num_inference_steps: "integer",
	guidance_scale: "number",
	cfg_scale: "number",
};
/** Shown first, in this order; the rest follow the catalogue's order. */
const IMAGE_EXTRA_ORDER = ["seed", "negative_prompt"];

export type ImageExtraField = {
	/** The request field. */
	name: string;
	control: "select" | "switch" | "number" | "seed" | "text";
	/** For `select`. */
	options: ParameterOption[];
	integer: boolean;
	min?: number;
	max?: number;
	step?: number;
	maxLength?: number;
	/** What is used when the setting is left unset (Phaseo's default, else the provider's). */
	defaultValue?: ParameterValue;
};

function scalarType(spec: ParameterSpec, name: string): ParameterType | undefined {
	const types = Array.isArray(spec.type) ? spec.type : spec.type ? [spec.type] : [];
	const scalar = types.find((type) => type !== "array" && type !== "object" && type !== "file");
	if (scalar) return scalar;
	return types.length === 0 ? IMAGE_BARE_PARAM_TYPES[name] : undefined;
}

/** The request fields the room sends for a selection, which the catalogue's `when` rules read. */
function imageSelection(schema: ImageModelSchema, params: ImageRoomParams): ParameterSelection {
	const selection: ParameterSelection = { ...(params.extra ?? {}) };
	if (params.size) selection[schema.sizeParam] = params.size;
	if (params.quality) selection.quality = params.quality;
	if (params.style) selection.style = params.style;
	if (params.background) selection.background = params.background;
	if (params.outputFormat) selection.output_format = params.outputFormat;
	return selection;
}

/**
 * The spec with the rules that match the selection applied, or null when the setting
 * can't be sent. A rule that turns the setting off for some value of another setting
 * also turns it off while that setting is left to the provider: output_compression is
 * offered once JPEG is picked, not while the provider might pick PNG.
 */
function availableImageSpec(spec: ParameterSpec, selection: ParameterSelection, specs: ParameterSpecs): ParameterSpec | null {
	if (!spec.supported) return null;
	for (const rule of spec.when ?? []) {
		if (rule.supported !== false) continue;
		const unknown = Object.keys(rule.if).some((name) =>
			selection[name] === undefined && specs[name]?.default === undefined && specs[name]?.provider_default === undefined);
		if (unknown) return null;
	}
	const resolved = resolveParameterSpec(spec, selection, specs);
	return resolved.supported ? resolved : null;
}

/** Whether a core setting's value is allowed with the rest of the selection. */
function coreValueAllowed(schema: ImageModelSchema, name: string, value: string, selection: ParameterSelection): boolean {
	const spec = schema.specs[name];
	if (!spec) return true;
	const resolved = availableImageSpec(spec, selection, schema.specs);
	if (!resolved) return false;
	if (!resolved.values?.length || resolved.open) return true;
	return resolved.values.some((allowed) => String(allowed).toLowerCase() === value.toLowerCase());
}

/**
 * The values of a core setting (size, quality, style, background, output_format) that
 * the catalogue's rules allow with the rest of the selection.
 */
export function filterImageCoreOptions(
	modelId: string,
	name: "size" | "quality" | "style" | "background" | "output_format",
	options: string[],
	params: ImageRoomParams,
	capabilityParamsById?: CapabilityParamsById,
): string[] {
	const schema = getImageModelSchema(modelId, capabilityParamsById);
	const selection = imageSelection(schema, params);
	const specName = name === "size" ? schema.sizeParam : name;
	return options.filter((option) => coreValueAllowed(schema, specName, option, selection));
}

function isAliased(name: string, specs: ParameterSpecs): boolean {
	if (specs[name]?.alias_of) return true;
	return Object.entries(specs).some(([other, spec]) => other !== name && spec.aliases?.includes(name));
}

function extraField(name: string, spec: ParameterSpec): ImageExtraField | null {
	const type = scalarType(spec, name);
	if (!type || spec.media) return null;
	// Only a listed set of values is a select; a numeric range is a number field.
	const options = spec.values?.length ? parameterOptions(spec) : [];
	const step = spec.step ?? spec.multiple_of;
	const defaultValue = spec.default ?? spec.provider_default;
	const base = {
		name,
		options: [] as ParameterOption[],
		integer: type === "integer",
		...(spec.min !== undefined ? { min: spec.min } : {}),
		...(spec.max !== undefined ? { max: spec.max } : {}),
		...(step !== undefined ? { step } : {}),
		...(defaultValue !== undefined ? { defaultValue } : {}),
	};
	if (type === "boolean") {
		// A single allowed value (BytePlus always optimises prompts) is not a choice.
		if (options.length === 1) return null;
		return { ...base, control: "switch" };
	}
	if ((name === "seed" || name.endsWith("_seed")) && options.length === 0 && (type === "integer" || type === "number")) {
		return { ...base, integer: true, control: "seed" };
	}
	if (options.length >= 2) return { ...base, options, control: "select" };
	if (options.length === 1 || spec.values?.length) return null;
	if (type === "integer" || type === "number") return { ...base, control: "number" };
	if (type === "string") return { ...base, control: "text", ...(spec.max_length ? { maxLength: spec.max_length } : {}) };
	return null;
}

/**
 * Settings beyond the core ones that the catalogue lists for the route, as controls:
 * a list of values is a select, a boolean a switch, a number a number field, free text
 * a text field, and a seed a number field that can be left random. Rules that depend
 * on the rest of the selection hide or narrow them.
 */
export function getImageExtraFields(
	modelId: string,
	params: ImageRoomParams,
	capabilityParamsById?: CapabilityParamsById,
): ImageExtraField[] {
	const schema = getImageModelSchema(modelId, capabilityParamsById);
	const selection = imageSelection(schema, params);
	const fields: ImageExtraField[] = [];
	for (const [name, spec] of Object.entries(schema.specs)) {
		if (IMAGE_CORE_PARAMS.has(name) || IMAGE_NON_SETTING_PARAMS.has(name) || isAliased(name, schema.specs)) continue;
		const resolved = availableImageSpec(spec, selection, schema.specs);
		const field = resolved ? extraField(name, resolved) : null;
		if (field) fields.push(field);
	}
	const rank = (name: string) => {
		const index = IMAGE_EXTRA_ORDER.indexOf(name);
		return index < 0 ? IMAGE_EXTRA_ORDER.length : index;
	};
	return fields.sort((a, b) => rank(a.name) - rank(b.name));
}

/** The value to send for a setting, or undefined when it is unset or not allowed. */
function extraRequestValue(field: ImageExtraField, value: ParameterValue | undefined): ParameterValue | undefined {
	if (value === undefined || value === "") return undefined;
	switch (field.control) {
		case "select":
			return field.options.find((option) => String(option.value) === String(value))?.value;
		case "switch":
			return value === true || value === "true";
		case "text": {
			const text = String(value).trim();
			return text ? text.slice(0, field.maxLength ?? text.length) : undefined;
		}
		default: {
			let number = typeof value === "number" ? value : Number(value);
			if (!Number.isFinite(number)) return undefined;
			if (field.integer) number = Math.trunc(number);
			if (field.control === "seed" && !Number.isSafeInteger(number)) return undefined;
			if (field.min !== undefined) number = Math.max(field.min, number);
			if (field.max !== undefined) number = Math.min(field.max, number);
			return number;
		}
	}
}

const VIDEO_CAPABILITY_IDS = ["video.generate", "video.generation", "video.generations"];

/**
 * Video options stored for a route (size and duration lists or ranges, their
 * defaults, and duration rules that depend on the size), laid over the built-in
 * schema for the model. Any part the catalogue leaves out keeps the built-in value.
 */
function applyStoredVideoParams(schema: VideoModelSchema, paramsById: CapabilityParamsById): VideoModelSchema {
	const params = getCapabilityParams(paramsById, VIDEO_CAPABILITY_IDS);
	if (!params) return schema;
	const specs = normalizeParameterSpecs(params);
	const sizeSpec = specs.size ?? specs.resolution;
	const durationSpec = specs.duration ?? specs.seconds ?? specs.duration_seconds;
	// Some rows list a size in two cases (480P and 480p); offer it once.
	const seenSizes = new Set<string>();
	const sizes = dedupeStrings(parameterOptions(sizeSpec).map((option) => option.value).filter((value): value is string => typeof value === "string"))
		.filter((size) => !seenSizes.has(size.toLowerCase()) && Boolean(seenSizes.add(size.toLowerCase())));
	const durationsFor = (spec: ParameterSpec | undefined) =>
		Array.from(new Set(parameterOptions(spec).map((option) => Number(option.value)).filter((value) => Number.isFinite(value) && value > 0)));
	const durations = durationsFor(durationSpec);
	const next: VideoModelSchema = { ...schema };
	if (sizes.length > 0) {
		next.sizeOptions = sizes;
		// Per-size durations written for other sizes no longer apply.
		next.durationOptionsBySize = undefined;
	}
	if (durations.length > 0) next.durationOptions = durations;
	if (durationSpec?.when?.length) {
		const bySize: Record<string, number[]> = {};
		for (const size of next.sizeOptions) {
			const options = durationsFor(resolveParameterSpec(durationSpec, { size }, specs));
			if (options.length > 0 && options.join() !== next.durationOptions.join()) bySize[size] = options;
		}
		if (Object.keys(bySize).length > 0) next.durationOptionsBySize = bySize;
	}
	const defaultSize = typeof sizeSpec?.default === "string" ? sizeSpec.default : undefined;
	if (defaultSize && next.sizeOptions.includes(defaultSize)) next.defaultSize = defaultSize;
	const defaultDuration = Number(durationSpec?.default);
	if (next.durationOptions.includes(defaultDuration)) next.defaultDuration = defaultDuration;
	return next;
}

export function getVideoModelSchema(modelId: string, capabilityParamsById?: CapabilityParamsById): VideoModelSchema {
	return applyStoredVideoParams(getBuiltInVideoModelSchema(modelId), capabilityParamsById);
}

function getBuiltInVideoModelSchema(modelId: string): VideoModelSchema {
	if (modelIdIncludes(modelId, ["minimax/hailuo-2.3-fast", "hailuo-2.3-fast"])) {
		return {
			sizeOptions: ["768P", "1080P"],
			durationOptions: [6, 10],
			durationOptionsBySize: {
				"768P": [6, 10],
				"1080P": [6],
			},
			maxCount: 1,
		};
	}
	if (modelIdIncludes(modelId, ["minimax/hailuo-2.3", "hailuo-2.3"])) {
		return {
			sizeOptions: ["768P", "1080P"],
			durationOptions: [6, 10],
			durationOptionsBySize: {
				"768P": [6, 10],
				"1080P": [6],
			},
			maxCount: 1,
		};
	}
	if (modelIdIncludes(modelId, ["minimax/hailuo-02", "hailuo-02"])) {
		return {
			sizeOptions: ["512P", "768P", "1080P"],
			durationOptions: [6, 10],
			durationOptionsBySize: {
				"512P": [6, 10],
				"768P": [6, 10],
				"1080P": [6],
			},
			maxCount: 1,
		};
	}
	if (modelIdIncludes(modelId, ["veo-3.1", "veo-3-1"])) {
		return {
			sizeOptions: ["720p", "1080p", "4k"],
			durationOptions: [4, 6, 8],
			durationOptionsBySize: {
				"720p": [4, 6, 8],
				"1080p": [8],
				"4k": [8],
			},
			maxCount: 1,
		};
	}
	if (
		modelIdIncludes(modelId, [
			"veo-3.0",
			"veo-3-preview",
			"veo-3-fast",
			"veo-3-generate",
			"veo-3",
		])
	) {
		return {
			sizeOptions: ["720p", "1080p", "4k"],
			durationOptions: [4, 6, 8],
			durationOptionsBySize: {
				"720p": [4, 6, 8],
				"1080p": [8],
				"4k": [8],
			},
			maxCount: 1,
		};
	}
	if (modelIdIncludes(modelId, ["veo-2.0", "veo-2", "veo2"])) {
		return {
			sizeOptions: ["720p"],
			durationOptions: [5, 6, 8],
			durationOptionsBySize: {
				"720p": [5, 6, 8],
			},
			maxCount: 1,
		};
	}
	if (modelIdIncludes(modelId, ["sora-2-pro"])) {
		return {
			sizeOptions: [
				"720x1280",
				"1280x720",
				"1024x1792",
				"1792x1024",
				"1080x1920",
				"1920x1080",
			],
			durationOptions: [4, 8, 12],
			maxCount: 1,
		};
	}
	if (modelIdIncludes(modelId, ["sora-2"])) {
		return {
			sizeOptions: ["720x1280", "1280x720"],
			durationOptions: [4, 8, 12],
			maxCount: 1,
		};
	}
	if (modelIdIncludes(modelId, ["sora"])) {
		return {
			sizeOptions: ["720x1280", "1280x720"],
			durationOptions: [4, 8, 12],
			maxCount: 1,
		};
	}
	return {
		sizeOptions: ["1280x720", "1920x1080"],
		durationOptions: [5, 10],
		maxCount: 1,
	};
}

function getVideoDurationOptionsForSchema(
	schema: VideoModelSchema,
	size: string,
): number[] {
	const durationOptions = schema.durationOptionsBySize?.[size];
	if (Array.isArray(durationOptions) && durationOptions.length > 0) {
		return durationOptions;
	}
	return schema.durationOptions;
}

export function getVideoDurationOptions(
	modelId: string,
	size?: string | null,
	capabilityParamsById?: CapabilityParamsById,
): number[] {
	const schema = getVideoModelSchema(modelId, capabilityParamsById);
	const normalizedSize =
		typeof size === "string" && schema.sizeOptions.includes(size)
			? size
			: (schema.sizeOptions[0] ?? "");
	return getVideoDurationOptionsForSchema(schema, normalizedSize);
}

export function getAudioModelSchema(
	modelId: string,
	capabilityParamsById?: CapabilityParamsById,
): AudioModelSchema {
	const speechParams = getCapabilityParams(capabilityParamsById, [
		"audio.speech",
		"audio",
		"audio.generate",
	]);
	return applyVoiceParams(getBuiltInSpeechSchema(modelId), speechParams);
}

// Fallback speech options per model family, from each provider's docs (checked
// 2026-11-05). Routes with stored voice params use those instead, so the long
// lists here are a documented subset, not every voice.
const GEMINI_TTS_VOICES = [
	"Zephyr", "Puck", "Charon", "Kore", "Fenrir", "Leda", "Orus", "Aoede", "Callirrhoe", "Autonoe",
	"Enceladus", "Iapetus", "Umbriel", "Algieba", "Despina", "Erinome", "Algenib", "Rasalgethi",
	"Laomedeia", "Achernar", "Alnilam", "Schedar", "Gacrux", "Pulcherrima", "Achird",
	"Zubenelgenubi", "Vindemiatrix", "Sadachbia", "Sadaltager", "Sulafat",
];
const GROK_TTS_VOICES = [
	"eve", "ara", "leo", "rex", "sal", "carina", "zagan", "helix", "orion", "luna", "iris", "altair",
	"zenith", "perseus", "helios", "lux", "kepler", "rigel", "cosmo", "celeste", "ursa", "sirius",
	"lumen", "castor", "naksh", "atlas", "aurora", "liora",
];
const ELEVENLABS_VOICE_LABELS: Record<string, string> = {
	"21m00Tcm4TlvDq8ikWAM": "Rachel",
	AZnzlk1XvdvUeBnXmlld: "Domi",
	EXAVITQu4vr4xnSDxMaL: "Bella",
	ErXwobaYiN019PkySvjV: "Antoni",
	MF3mGyEYCl7XYWbV9V6O: "Elli",
	TxGEqnHWrfWFTfGW9XjX: "Josh",
	VR6AewLTigWG4xSOukaG: "Arnold",
	pNInz6obpgDQGcFmaJgB: "Adam",
	yoZ06aMxZJJ28mfd3POQ: "Sam",
};
const RIVA_VOICES: Record<string, string[]> = {
	"en-us": [
		"English-US.Female-1", "English-US.Male-1", "English-US.Female-Calm", "English-US.Female-Neutral",
		"English-US.Female-Happy", "English-US.Female-Angry", "English-US.Female-Fearful",
		"English-US.Female-Sad", "English-US.Male-Calm", "English-US.Male-Neutral",
		"English-US.Male-Happy", "English-US.Male-Angry",
	],
	"de-de": ["German-DE-Male-1"],
	"es-es": ["Spanish-ES-Female-1", "Spanish-ES-Male-1"],
	"it-it": ["Italian-IT-Female-1", "Italian-IT-Male-1"],
};

function speechSchema(
	voiceOptions: string[],
	formatOptions: string[],
	speedRange: { min: number; max: number } | null,
	extra: Partial<AudioModelSchema> = {},
): AudioModelSchema {
	return {
		voiceOptions,
		formatOptions,
		supportsSpeechSpeed: speedRange !== null,
		...(speedRange ? { speedRange } : {}),
		supportsLanguageHint: false,
		...extra,
	};
}

function getBuiltInSpeechSchema(modelId: string): AudioModelSchema {
	const id = modelId.toLowerCase();
	// Xiaomi MiMo: VoiceDesign takes no voice and VoiceClone takes a voice sample, so
	// neither has a list. Non-streaming output is wav.
	if (id.includes("mimo-v2.5-tts-voicedesign") || id.includes("mimo-v2.5-tts-voiceclone")) {
		return speechSchema([], ["wav"], null);
	}
	if (id.includes("mimo-v2.5-tts")) {
		return speechSchema(["mimo_default", "冰糖", "茉莉", "苏打", "白桦", "Mia", "Chloe", "Milo", "Dean"], ["wav"], null);
	}
	if (id.includes("mimo-v2-tts")) {
		return speechSchema(["mimo_default", "default_zh", "default_en"], ["wav"], null);
	}
	if (id.includes("grok-tts")) {
		// xAI also takes mulaw and alaw, which the gateway's response_format does not.
		return speechSchema(GROK_TTS_VOICES, ["mp3", "wav", "pcm"], { min: 0.7, max: 1.5 }, { supportsLanguageHint: true });
	}
	if (id.includes("gemini") && id.includes("tts")) {
		// Gemini 3.8 TTS also takes custom voice ids (voice_... and voicekey_...).
		const custom = /gemini-3\.8-flash(?:-lite)?-tts/.test(id);
		return speechSchema(GEMINI_TTS_VOICES, ["wav", "pcm"], null, { supportsLanguageHint: true, ...(custom ? { customVoice: true } : {}) });
	}
	if (id.includes("eleven-labs/") || id.includes("elevenlabs")) {
		// Any voice in the account's library works by id; v4 has no speed setting.
		const speed = /eleven-v4/.test(id) ? null : { min: 0.7, max: 1.2 };
		return speechSchema(Object.keys(ELEVENLABS_VOICE_LABELS), ["mp3", "wav", "pcm"], speed, {
			voiceLabels: ELEVENLABS_VOICE_LABELS,
			customVoice: true,
		});
	}
	if (id.includes("minimax/speech-")) {
		return speechSchema([
			"English_expressive_narrator", "English_radiant_girl", "English_magnetic_voiced_man",
			"English_compelling_lady1", "English_Aussie_Bloke", "English_captivating_female1",
			"English_Upbeat_Woman", "English_Trustworth_Man", "English_CalmWoman", "English_Gentle-voiced_man",
		], ["mp3", "wav", "flac", "pcm"], { min: 0.5, max: 2 });
	}
	if (id.includes("kokoro")) {
		return speechSchema([
			"af_heart", "af_bella", "af_nicole", "af_sarah", "af_sky", "am_michael", "am_fenrir",
			"am_puck", "bf_emma", "bf_isabella", "bm_george", "bm_fable",
		], ["mp3", "wav", "opus", "flac", "pcm"], DEFAULT_SPEED_RANGE);
	}
	if (id.includes("qwen3-tts-voicedesign")) {
		// The voice is a free-text description; there are no preset voices.
		return speechSchema([], ["mp3", "wav", "opus", "flac", "pcm"], null);
	}
	if (id.includes("qwen3-tts")) {
		return speechSchema(
			["Vivian", "Serena", "Uncle_Fu", "Dylan", "Eric", "Ryan", "Aiden", "Ono_Anna", "Sohee"],
			["mp3", "wav", "opus", "flac", "pcm"],
			null,
		);
	}
	if (id.includes("stepfun/") && id.includes("tts")) {
		// Voices shared by step-tts-mini, step-tts-2 and stepaudio-2.5-tts.
		return speechSchema([
			"elegantgentle-female", "livelybreezy-female", "wenrounansheng", "wenrougongzi",
			"yuanqinansheng", "jingdiannvsheng", "wenroushunv", "tianmeinvsheng", "qingchunshaonv",
			"cixingnansheng",
		], ["mp3", "wav", "flac", "opus", "pcm"], { min: 0.5, max: 2 });
	}
	if (id.includes("voxtral") && id.includes("tts")) {
		// Voices shared by Voxtral TTS and Voxtral TTS 3.
		return speechSchema([
			"en_paul_neutral", "en_paul_cheerful", "gb_jane_neutral", "gb_jane_confident",
			"gb_oliver_neutral", "gb_oliver_cheerful", "fr_marie_neutral", "fr_marie_happy",
		], ["mp3", "wav", "flac", "opus", "pcm"], null);
	}
	if (id.includes("riva-tts")) {
		const locale = Object.keys(RIVA_VOICES).find((key) => id.endsWith(key));
		return speechSchema(locale ? RIVA_VOICES[locale] : [], ["wav"], null);
	}
	if (id.includes("gpt-4o-mini-tts") || id.includes("gpt-4o-audio")) {
		return {
			voiceOptions: [
				"marin",
				"cedar",
				"alloy",
				"ash",
				"ballad",
				"coral",
				"echo",
				"fable",
				"nova",
				"onyx",
				"sage",
				"shimmer",
				"verse",
			],
			formatOptions: ["mp3", "wav", "opus"],
			supportsSpeechSpeed: true,
			supportsLanguageHint: true,
		};
	}
	if (id.includes("tts-1")) {
		return {
			voiceOptions: [
				"alloy",
				"ash",
				"coral",
				"echo",
				"fable",
				"onyx",
				"nova",
				"sage",
				"shimmer",
			],
			formatOptions: ["mp3", "wav", "opus"],
			supportsSpeechSpeed: true,
			supportsLanguageHint: false,
		};
	}
	// Unknown models: OpenAI-compatible defaults.
	return {
		voiceOptions: ["alloy"],
		formatOptions: ["mp3", "wav"],
		supportsSpeechSpeed: true,
		supportsLanguageHint: true,
	};
}

function normalizeCapabilityId(value: string): string {
	return value.trim().toLowerCase();
}

function hasCapabilityMatch(
	capabilities: string[],
	hints: string[],
): boolean {
	return capabilities.some((capabilityId) =>
		hints.some((hint) => capabilityId.includes(hint)),
	);
}

function hasAnyAudioCapability(capabilities: string[]): boolean {
	return capabilities.some(
		(capabilityId) =>
			capabilityId === "audio" ||
			capabilityId === "music" ||
			capabilityId.startsWith("audio.") ||
			capabilityId.startsWith("music."),
	);
}

export function getAudioModeSupportForCapabilities(
	capabilityIds: string[] | null | undefined,
): AudioModeSupport {
	const normalized = Array.from(
		new Set((capabilityIds ?? []).map(normalizeCapabilityId).filter(Boolean)),
	);
	if (normalized.length === 0) {
		return { ...AUDIO_MODE_SUPPORT_FALLBACK };
	}
	if (!hasAnyAudioCapability(normalized)) {
		return { ...AUDIO_MODE_SUPPORT_FALLBACK };
	}
	const hasGenericAudio = normalized.includes("audio");
	const hasGenericMusic = normalized.includes("music");
	if (hasGenericAudio) {
		return {
			...AUDIO_MODE_SUPPORT_FALLBACK,
			music:
				hasGenericMusic ||
				hasCapabilityMatch(normalized, ["music.generate", "music"]),
		};
	}
	return {
		speech: hasCapabilityMatch(normalized, ["audio.speech", "audio.generate"]),
		transcription: hasCapabilityMatch(normalized, [
			"audio.transcription",
			"audio.transcribe",
		]),
		translation: hasCapabilityMatch(normalized, [
			"audio.translation",
			"audio.translate",
		]),
		music: hasCapabilityMatch(normalized, ["music.generate", "music"]),
	};
}

export function mergeAudioModeSupport(
	support: AudioModeSupport[],
): AudioModeSupport {
	if (support.length === 0) {
		return { ...AUDIO_MODE_SUPPORT_FALLBACK };
	}
	const merged = support.reduce<AudioModeSupport>(
		(acc, current) => ({
			speech: acc.speech || current.speech,
			transcription: acc.transcription || current.transcription,
			translation: acc.translation || current.translation,
			music: acc.music || current.music,
		}),
		{ speech: false, transcription: false, translation: false, music: false },
	);
	if (
		!merged.speech &&
		!merged.transcription &&
		!merged.translation &&
		!merged.music
	) {
		return { ...AUDIO_MODE_SUPPORT_FALLBACK };
	}
	return merged;
}

export function getEmbeddingsModelSchema(modelId: string): EmbeddingsModelSchema {
	if (modelIdIncludes(modelId, ["text-embedding-3-large"])) {
		return {
			supportsDimensions: true,
			maxDimensions: 3072,
		};
	}
	if (modelIdIncludes(modelId, ["text-embedding-3-small"])) {
		return {
			supportsDimensions: true,
			maxDimensions: 1536,
		};
	}
	if (modelIdIncludes(modelId, ["embedding", "embed"])) {
		return {
			supportsDimensions: true,
			maxDimensions: 4096,
		};
	}
	return {
		supportsDimensions: false,
		maxDimensions: 0,
	};
}

export function getDefaultImageRoomParams(
	modelId: string,
	capabilityParamsById?: CapabilityParamsById,
): ImageRoomParams {
	const schema = getImageModelSchema(modelId, capabilityParamsById);
	return {
		size: schema.defaultSize ?? schema.sizeOptions[0] ?? "1024x1024",
		quality: schema.defaultQuality ?? schema.qualityOptions[0] ?? "",
		style: schema.styleOptions[0] ?? "",
		background: schema.defaultBackground ?? "auto",
		outputFormat: schema.defaultOutputFormat ?? "",
		n: 1,
	};
}

export function getDefaultVideoRoomParams(
	modelId: string,
	capabilityParamsById?: CapabilityParamsById,
): VideoRoomParams {
	const schema = getVideoModelSchema(modelId, capabilityParamsById);
	const size = schema.defaultSize ?? schema.sizeOptions[0] ?? "1280x720";
	const durationOptions = getVideoDurationOptionsForSchema(schema, size);
	const duration = schema.defaultDuration != null && durationOptions.includes(schema.defaultDuration)
		? schema.defaultDuration
		: durationOptions[0];
	return {
		duration: duration ?? schema.durationOptions[0] ?? 5,
		size,
		n: 1,
	};
}

export function getDefaultAudioRoomParams(
	modelId: string,
	capabilityParamsById?: CapabilityParamsById,
): AudioRoomParams {
	const schema = getAudioModelSchema(modelId, capabilityParamsById);
	const defaultSpeechFormat = schema.formatOptions.includes(CHAT_AUDIO_SPEECH_FORMAT)
		? CHAT_AUDIO_SPEECH_FORMAT
		: (schema.formatOptions[0] ?? CHAT_AUDIO_SPEECH_FORMAT);
	return {
		speechVoice: schema.voiceOptions[0] ?? "alloy",
		speechFormat: defaultSpeechFormat,
		speechSpeed: 1,
		transcriptionLanguage: "",
		transcriptionPrompt: "",
		transcriptionResponseFormat: "json",
		translationPrompt: "",
		translationResponseFormat: "json",
	};
}

export function getDefaultModerationRoomParams(): ModerationRoomParams {
	return {
		scoreThreshold: 0.5,
	};
}

export function getDefaultEmbeddingsRoomParams(): EmbeddingsRoomParams {
	return {
		dimensions: null,
		encodingFormat: "float",
	};
}

export function buildImageRequestOptions(
	modelId: string,
	params: ImageRoomParams,
	capabilityParamsById?: CapabilityParamsById,
): Record<string, unknown> {
	const schema = getImageModelSchema(modelId, capabilityParamsById);
	const next: Record<string, unknown> = {};
	if (schema.sizeOptions.includes(params.size)) {
		next[schema.sizeParam] = params.size;
	}
	if (schema.qualityOptions.includes(params.quality)) {
		next.quality = params.quality;
	}
	if (schema.styleOptions.length > 0 && schema.styleOptions.includes(params.style)) {
		next.style = params.style;
	}
	if (schema.backgroundOptions.length > 0) {
		if (schema.backgroundOptions.includes(params.background)) next.background = params.background;
	} else if (schema.supportsBackground && params.background) {
		next.background = params.background;
	}
	if (params.outputFormat && schema.outputFormatOptions.includes(params.outputFormat)) {
		next.output_format = params.outputFormat;
	}
	// The catalogue's rules (no transparent background with JPEG, for example) drop a
	// value the provider would reject with the rest of the selection.
	const selection = imageSelection(schema, params);
	for (const name of ["quality", "style", "background"] as const) {
		const value = next[name];
		if (typeof value === "string" && !coreValueAllowed(schema, name, value, selection)) delete next[name];
	}
	if (next.output_format === "svg" && schema.svgAuthorRequired) {
		next.svg = { model: params.svgModel?.trim() || DEFAULT_SVG_AUTHOR_MODEL };
	}
	for (const field of getImageExtraFields(modelId, params, capabilityParamsById)) {
		const value = extraRequestValue(field, params.extra?.[field.name]);
		if (value !== undefined) next[field.name] = value;
	}
	const count = Math.max(1, Math.min(schema.maxCount, Math.floor(params.n || 1)));
	next.n = count;
	return next;
}

export function buildVideoRequestOptions(
	modelId: string,
	params: VideoRoomParams,
	capabilityParamsById?: CapabilityParamsById,
): Record<string, unknown> {
	const schema = getVideoModelSchema(modelId, capabilityParamsById);
	const defaults = getDefaultVideoRoomParams(modelId, capabilityParamsById);
	const next: Record<string, unknown> = {};
	const size = schema.sizeOptions.includes(params.size)
		? params.size
		: defaults.size;
	const durationOptions = getVideoDurationOptionsForSchema(schema, size);
	const duration = durationOptions.includes(params.duration)
		? params.duration
		: durationOptions.includes(defaults.duration)
			? defaults.duration
			: durationOptions[0] ?? schema.durationOptions[0] ?? 5;
	const count = Math.max(1, Math.min(schema.maxCount, Math.floor(params.n || 1)));
	next.duration = duration;
	next.size = size;
	next.n = count;
	return next;
}

export function buildAudioRequestOptions(
	mode: AudioMode,
	modelId: string,
	params: AudioRoomParams,
	capabilityParamsById?: CapabilityParamsById,
): Record<string, unknown> {
	const schema = getAudioModelSchema(modelId, capabilityParamsById);
	if (mode === "speech") {
		const next: Record<string, unknown> = {};
		if (schema.voiceOptions.includes(params.speechVoice) || (schema.customVoice && params.speechVoice.trim())) {
			next.voice = params.speechVoice.trim();
		}
		const normalizedSpeechFormat = schema.formatOptions.includes(CHAT_AUDIO_SPEECH_FORMAT)
			? CHAT_AUDIO_SPEECH_FORMAT
			: (schema.formatOptions[0] ?? CHAT_AUDIO_SPEECH_FORMAT);
		next.response_format = normalizedSpeechFormat;
		if (schema.supportsSpeechSpeed) {
			const { min, max } = schema.speedRange ?? DEFAULT_SPEED_RANGE;
			next.speed = Math.max(min, Math.min(max, Number(params.speechSpeed) || 1));
		}
		return next;
	}
	if (mode === "music") {
		return {};
	}
	if (mode === "transcription") {
		const next: Record<string, unknown> = {};
		if (schema.supportsLanguageHint && params.transcriptionLanguage.trim()) {
			next.language = params.transcriptionLanguage.trim();
		}
		if (params.transcriptionPrompt.trim()) {
			next.prompt = params.transcriptionPrompt.trim();
		}
		next.response_format = params.transcriptionResponseFormat || "json";
		return next;
	}
	const next: Record<string, unknown> = {};
	if (params.translationPrompt.trim()) {
		next.prompt = params.translationPrompt.trim();
	}
	next.response_format = params.translationResponseFormat || "json";
	return next;
}

export function buildEmbeddingsRequestOptions(
	modelId: string,
	params: EmbeddingsRoomParams,
): Record<string, unknown> {
	const schema = getEmbeddingsModelSchema(modelId);
	const next: Record<string, unknown> = {};
	if (
		schema.supportsDimensions &&
		typeof params.dimensions === "number" &&
		Number.isFinite(params.dimensions)
	) {
		const clamped = Math.max(
			1,
			Math.min(schema.maxDimensions, Math.floor(params.dimensions)),
		);
		next.dimensions = clamped;
	}
	next.encoding_format = params.encodingFormat;
	return next;
}

export function getModerationThreshold(params: ModerationRoomParams) {
	return Math.max(0, Math.min(1, Number(params.scoreThreshold) || 0.5));
}
