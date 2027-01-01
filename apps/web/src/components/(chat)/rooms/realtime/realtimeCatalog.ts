// Realtime voice models: the built-in list, voices, labels and conversion from gateway models.
import type { GatewaySupportedModel } from "@/lib/fetchers/gateway/getGatewaySupportedModelIds";
import { filterModelsForRoom } from "@/lib/chat/rooms";
import { MUSE_DEFAULT_VOICE, MUSE_VOICES } from "./realtimeVoiceLibrary";
import { LIVE_VOICE_OPTIONS } from "../LiveSettings";
import {
	normalizeParameterSpecs,
	parameterOptions,
	type ParameterSpec,
} from "@/lib/models/modelParameters";
import type {
	RealtimeProvider,
	RealtimeTranslate,
	RealtimeVoiceOption,
	RealtimeModel,
} from "./realtimeTypes";

export const MUSE_MODEL = "meta/muse-realtime-voice-1.0";

export const GOOGLE_LIVE_VOICES: RealtimeVoiceOption[] = [
	{ id: "Zephyr", label: "Zephyr", description: "Bright" },
	{ id: "Kore", label: "Kore", description: "Firm" },
	{ id: "Orus", label: "Orus", description: "Firm" },
	{ id: "Autonoe", label: "Autonoe", description: "Bright" },
	{ id: "Umbriel", label: "Umbriel", description: "Easy-going" },
	{ id: "Erinome", label: "Erinome", description: "Clear" },
	{ id: "Laomedeia", label: "Laomedeia", description: "Upbeat" },
	{ id: "Schedar", label: "Schedar", description: "Even" },
	{ id: "Achird", label: "Achird", description: "Friendly" },
	{ id: "Sadachbia", label: "Sadachbia", description: "Lively" },
	{ id: "Puck", label: "Puck", description: "Upbeat" },
	{ id: "Fenrir", label: "Fenrir", description: "Excitable" },
	{ id: "Aoede", label: "Aoede", description: "Breezy" },
	{ id: "Enceladus", label: "Enceladus", description: "Breathy" },
	{ id: "Algieba", label: "Algieba", description: "Smooth" },
	{ id: "Algenib", label: "Algenib", description: "Gravelly" },
	{ id: "Achernar", label: "Achernar", description: "Soft" },
	{ id: "Gacrux", label: "Gacrux", description: "Mature" },
	{ id: "Zubenelgenubi", label: "Zubenelgenubi", description: "Casual" },
	{ id: "Sadaltager", label: "Sadaltager", description: "Knowledgeable" },
	{ id: "Charon", label: "Charon", description: "Informative" },
	{ id: "Leda", label: "Leda", description: "Youthful" },
	{ id: "Callirrhoe", label: "Callirrhoe", description: "Easy-going" },
	{ id: "Iapetus", label: "Iapetus", description: "Clear" },
	{ id: "Despina", label: "Despina", description: "Smooth" },
	{ id: "Rasalgethi", label: "Rasalgethi", description: "Informative" },
	{ id: "Alnilam", label: "Alnilam", description: "Firm" },
	{ id: "Pulcherrima", label: "Pulcherrima", description: "Forward" },
	{ id: "Vindemiatrix", label: "Vindemiatrix", description: "Gentle" },
	{ id: "Sulafat", label: "Sulafat", description: "Warm" },
];

export const XAI_GROK_VOICES: RealtimeVoiceOption[] = [
	{ id: "eve", label: "Eve", description: "Energetic, upbeat" },
	{ id: "ara", label: "Ara", description: "Warm, friendly" },
	{ id: "leo", label: "Leo", description: "Authoritative, strong" },
	{ id: "rex", label: "Rex", description: "Confident, clear" },
	{ id: "sal", label: "Sal", description: "Smooth, balanced" },
	{ id: "altair", label: "Altair" },
	{ id: "atlas", label: "Atlas" },
	{ id: "aurora", label: "Aurora" },
	{ id: "carina", label: "Carina" },
	{ id: "castor", label: "Castor" },
	{ id: "celeste", label: "Celeste" },
	{ id: "cosmo", label: "Cosmo" },
	{ id: "helios", label: "Helios" },
	{ id: "helix", label: "Helix" },
	{ id: "iris", label: "Iris" },
	{ id: "kepler", label: "Kepler" },
	{ id: "liora", label: "Liora" },
	{ id: "lumen", label: "Lumen" },
	{ id: "luna", label: "Luna" },
	{ id: "lux", label: "Lux" },
	{ id: "naksh", label: "Naksh" },
	{ id: "orion", label: "Orion" },
	{ id: "perseus", label: "Perseus" },
	{ id: "rigel", label: "Rigel" },
	{ id: "sirius", label: "Sirius" },
	{ id: "ursa", label: "Ursa" },
	{ id: "zagan", label: "Zagan" },
	{ id: "zenith", label: "Zenith" },
];

export const REALTIME_VOICE_DESCRIPTION_KEYS = {
	Bright: "voiceDescriptions.bright",
	Firm: "voiceDescriptions.firm",
	"Easy-going": "voiceDescriptions.easyGoing",
	Clear: "voiceDescriptions.clear",
	Upbeat: "voiceDescriptions.upbeat",
	Even: "voiceDescriptions.even",
	Friendly: "voiceDescriptions.friendly",
	Lively: "voiceDescriptions.lively",
	Excitable: "voiceDescriptions.excitable",
	Breezy: "voiceDescriptions.breezy",
	Breathy: "voiceDescriptions.breathy",
	Smooth: "voiceDescriptions.smooth",
	Gravelly: "voiceDescriptions.gravelly",
	Soft: "voiceDescriptions.soft",
	Mature: "voiceDescriptions.mature",
	Casual: "voiceDescriptions.casual",
	Knowledgeable: "voiceDescriptions.knowledgeable",
	Informative: "voiceDescriptions.informative",
	Youthful: "voiceDescriptions.youthful",
	Forward: "voiceDescriptions.forward",
	Gentle: "voiceDescriptions.gentle",
	Warm: "voiceDescriptions.warm",
	"Energetic, upbeat": "voiceDescriptions.energeticUpbeat",
	"Warm, friendly": "voiceDescriptions.warmFriendly",
	"Authoritative, strong": "voiceDescriptions.authoritativeStrong",
	"Confident, clear": "voiceDescriptions.confidentClear",
	"Smooth, balanced": "voiceDescriptions.smoothBalanced",
} as const;

export const REALTIME_MODELS: RealtimeModel[] = [
	{
		id: "openai:gpt-realtime",
		label: "OpenAI GPT-Realtime",
		provider: "openai",
		providerLabel: "OpenAI",
		logoId: "openai",
		model: "gpt-realtime",
		releaseDate: "2025-08-28T00:00:00",
		defaultVoice: "marin",
		voices: [
			{ id: "marin", label: "Marin" },
			{ id: "cedar", label: "Cedar" },
			{ id: "alloy", label: "Alloy" },
			{ id: "ash", label: "Ash" },
			{ id: "ballad", label: "Ballad" },
			{ id: "coral", label: "Coral" },
			{ id: "echo", label: "Echo" },
			{ id: "sage", label: "Sage" },
			{ id: "shimmer", label: "Shimmer" },
			{ id: "verse", label: "Verse" },
		],
		transport: "WebSocket",
		billing: "OpenAI usage events",
	},
	{
		id: "openai:gpt-realtime-1.5",
		label: "OpenAI GPT-Realtime-1.5",
		provider: "openai",
		providerLabel: "OpenAI",
		logoId: "openai",
		model: "gpt-realtime-1.5",
		releaseDate: "2026-02-23T00:00:00",
		defaultVoice: "marin",
		voices: [
			{ id: "marin", label: "Marin" },
			{ id: "cedar", label: "Cedar" },
			{ id: "alloy", label: "Alloy" },
			{ id: "ash", label: "Ash" },
			{ id: "ballad", label: "Ballad" },
			{ id: "coral", label: "Coral" },
			{ id: "echo", label: "Echo" },
			{ id: "sage", label: "Sage" },
			{ id: "shimmer", label: "Shimmer" },
			{ id: "verse", label: "Verse" },
		],
		transport: "WebSocket",
		billing: "OpenAI usage events",
	},
	{
		id: "openai:gpt-realtime-2",
		label: "OpenAI GPT-Realtime-2",
		provider: "openai",
		providerLabel: "OpenAI",
		logoId: "openai",
		model: "gpt-realtime-2",
		releaseDate: "2026-05-07T00:00:00",
		defaultVoice: "marin",
		voices: [
			{ id: "marin", label: "Marin" },
			{ id: "cedar", label: "Cedar" },
			{ id: "alloy", label: "Alloy" },
			{ id: "ash", label: "Ash" },
			{ id: "ballad", label: "Ballad" },
			{ id: "coral", label: "Coral" },
			{ id: "echo", label: "Echo" },
			{ id: "sage", label: "Sage" },
			{ id: "shimmer", label: "Shimmer" },
			{ id: "verse", label: "Verse" },
		],
		transport: "WebSocket",
		billing: "OpenAI usage events",
	},
	{
		id: "openai:gpt-realtime-2.1",
		label: "OpenAI GPT-Realtime-2.1",
		provider: "openai",
		providerLabel: "OpenAI",
		logoId: "openai",
		model: "gpt-realtime-2.1",
		releaseDate: "2026-07-06T00:00:00",
		defaultVoice: "marin",
		voices: [
			{ id: "marin", label: "Marin" },
			{ id: "cedar", label: "Cedar" },
			{ id: "alloy", label: "Alloy" },
			{ id: "ash", label: "Ash" },
			{ id: "ballad", label: "Ballad" },
			{ id: "coral", label: "Coral" },
			{ id: "echo", label: "Echo" },
			{ id: "sage", label: "Sage" },
			{ id: "shimmer", label: "Shimmer" },
			{ id: "verse", label: "Verse" },
		],
		transport: "WebSocket",
		billing: "OpenAI usage events",
	},
	{
		id: "openai:gpt-realtime-2.1-mini",
		label: "OpenAI GPT-Realtime-2.1 Mini",
		provider: "openai",
		providerLabel: "OpenAI",
		logoId: "openai",
		model: "gpt-realtime-2.1-mini",
		releaseDate: "2026-07-06T00:00:00",
		defaultVoice: "marin",
		voices: [
			{ id: "marin", label: "Marin" },
			{ id: "cedar", label: "Cedar" },
			{ id: "alloy", label: "Alloy" },
			{ id: "ash", label: "Ash" },
			{ id: "ballad", label: "Ballad" },
			{ id: "coral", label: "Coral" },
			{ id: "echo", label: "Echo" },
			{ id: "sage", label: "Sage" },
			{ id: "shimmer", label: "Shimmer" },
			{ id: "verse", label: "Verse" },
		],
		transport: "WebSocket",
		billing: "OpenAI usage events",
	},
	{
		id: "xai:grok-voice-latest",
		label: "Grok Voice Latest",
		provider: "xai",
		providerLabel: "xAI",
		logoId: "xai",
		model: "grok-voice-latest",
		releaseDate: "2026-04-23T00:00:00",
		defaultVoice: "eve",
		voices: XAI_GROK_VOICES,
		transport: "WebSocket",
		billing: "xAI duration meter",
	},
	{
		id: "google:gemini-3.1-flash-live-preview",
		label: "Gemini 3.1 Flash Live Preview",
		provider: "google",
		providerLabel: "Google",
		logoId: "google",
		model: "gemini-3.1-flash-live-preview",
		releaseDate: "2026-03-01T00:00:00",
		defaultVoice: "Puck",
		voices: GOOGLE_LIVE_VOICES,
		transport: "WebSocket",
		billing: "Google usage metadata",
	},
];

export const GPT_LIVE_MODEL: RealtimeModel = {
	id: "openai:gpt-live-1", label: "OpenAI GPT Live 1", provider: "openai", providerLabel: "OpenAI",
	logoId: "openai", model: "openai/gpt-live-1", releaseDate: "2026-07-08T00:00:00", defaultVoice: "marin",
	voices: LIVE_VOICE_OPTIONS,
	transport: "WebSocket", billing: "Live duration + backend tokens",
};

// Offered once the gateway lists it, so the room never shows a Live model that can't start.
export const GPT_LIVE_1_1_MODEL: RealtimeModel = {
	...GPT_LIVE_MODEL, id: "openai:gpt-live-1.1", label: "OpenAI GPT Live 1.1",
	model: "openai/gpt-live-1.1", releaseDate: "2026-10-15T00:00:00",
};

export const GPT_LIVE_1_2_MODEL: RealtimeModel = {
	...GPT_LIVE_MODEL, id: "openai:gpt-live-1.2", label: "OpenAI GPT Live 1.2",
	model: "openai/gpt-live-1.2", releaseDate: "2026-12-18T00:00:00",
};

const liveUpdates = [GPT_LIVE_1_1_MODEL, GPT_LIVE_1_2_MODEL];
export const GPT_LIVE_MODEL_IDS = new Set([GPT_LIVE_MODEL, ...liveUpdates].map(({ id }) => id));

export const isGptLiveModel = (model: Pick<RealtimeModel, "id"> | null | undefined) => Boolean(model && GPT_LIVE_MODEL_IDS.has(model.id));

export const REALTIME_CAPABILITY_IDS = ["audio.realtime", "realtime"];

export const REALTIME_RELEASE_DATE_OVERRIDES: Record<string, string> = {
	"google:gemini-3.1-flash-live-preview": "2026-03-01T00:00:00",
	"google:google/gemini-3.1-flash-live-preview": "2026-03-01T00:00:00",
	"xai:grok-voice-latest": "2026-04-23T00:00:00",
	"xai:x-ai/grok-voice-latest": "2026-04-23T00:00:00",
};

export function getRealtimeModelDisplayName(model: RealtimeModel): string {
	const providerPrefix = `${model.providerLabel} `;
	return model.label.startsWith(providerPrefix)
		? model.label.slice(providerPrefix.length)
		: model.label;
}

export function getDefaultRealtimeSystemPrompt(model: RealtimeModel | null): string {
	return `You are ${model ? getRealtimeModelDisplayName(model) : "the selected realtime model"}.`;
}

export function providerFromGatewayModel(model: GatewaySupportedModel): RealtimeProvider | null {
	const providerId = model.providerId.trim().toLowerCase();
	if (!providerId) return null;
	if (providerId === "x-ai" || providerId === "xai" || providerId === "spacex-ai") {
		return "xai";
	}
	if (providerId === "google-ai-studio" || providerId === "google") {
		return "google";
	}
	return providerId;
}

export function providerLabel(provider: RealtimeProvider, providerName?: string | null): string {
	if (provider === "openai") return "OpenAI";
	if (provider === "xai") return "xAI";
	if (provider === "google") return "Google";
	return providerName?.trim() || titleCaseModelId(provider);
}

export function billingLabel(
	provider: RealtimeProvider,
	providerName: string,
	translate: RealtimeTranslate,
): RealtimeModel["billing"] {
	if (provider === "openai") return translate("realtimeBillingOpenAI");
	if (provider === "xai") return translate("realtimeBillingXai");
	if (provider === "google") return translate("realtimeBillingGoogle");
	return translate("realtimeBillingProvider", { provider: providerName });
}

export function fallbackVoiceOptions(provider: RealtimeProvider): RealtimeVoiceOption[] {
	const fallback = REALTIME_MODELS.find((model) => model.provider === provider);
	if (fallback) return fallback.voices;
	const defaultVoice = fallbackDefaultVoice(provider);
	return defaultVoice ? [{ id: defaultVoice }] : [];
}

// Other providers fall back to the gateway's default voice, so an empty id is valid.
export function fallbackDefaultVoice(provider: RealtimeProvider): string {
	if (provider === "openai") return "marin";
	if (provider === "xai") return "eve";
	if (provider === "google") return "Puck";
	return "";
}

export function titleCaseModelId(modelId: string): string {
	const [, ...parts] = modelId.split("/");
	const value = parts.join("/") || modelId;
	return value
		.split(/[-_\s]+/)
		.filter(Boolean)
		.map((part) => {
			const lower = part.toLowerCase();
			if (["ai", "gpt"].includes(lower)) return lower.toUpperCase();
			return `${lower.slice(0, 1).toUpperCase()}${lower.slice(1)}`;
		})
		.join(" ");
}

export function realtimeCapabilityParams(model: GatewaySupportedModel): unknown {
	const paramsById = model.capabilityParamsById;
	if (!paramsById) return null;
	for (const capabilityId of REALTIME_CAPABILITY_IDS) {
		const params = paramsById[capabilityId];
		if (params) return params;
	}
	return null;
}

/** The voice parameter from a route's stored params, in the shared standard shape. */
export function realtimeVoiceSpec(params: unknown): ParameterSpec | undefined {
	const specs = normalizeParameterSpecs(params);
	return specs.voice ?? specs.voices;
}

export function readRealtimeVoiceOptions(params: unknown, provider: RealtimeProvider): RealtimeVoiceOption[] {
	const spec = realtimeVoiceSpec(params);
	const voices = parameterOptions(spec)
		.map((option): RealtimeVoiceOption | null => {
			const id = String(option.value).trim();
			if (!id) return null;
			const label = typeof option.label === "string" && option.label.trim() ? option.label.trim() : id;
			const description = typeof option.description === "string" && option.description.trim() ? option.description.trim() : undefined;
			return { id, label, ...(description ? { description } : {}) };
		})
		.filter((voice): voice is RealtimeVoiceOption => Boolean(voice));
	if (voices.length > 0) return voices;
	// Only a default stored: offer that voice alone.
	const defaultVoice = typeof spec?.default === "string" ? spec.default.trim() : "";
	return defaultVoice ? [{ id: defaultVoice, label: defaultVoice }] : fallbackVoiceOptions(provider);
}

export function readRealtimeDefaultVoice(
	params: unknown,
	voices: RealtimeVoiceOption[],
	provider: RealtimeProvider,
): string {
	const defaultVoice = realtimeVoiceSpec(params)?.default;
	if (typeof defaultVoice === "string" && voices.some((option) => option.id === defaultVoice.trim())) {
		return defaultVoice.trim();
	}
	return voices[0]?.id ?? fallbackDefaultVoice(provider);
}

export function gatewayModelToRealtimeModel(
	model: GatewaySupportedModel,
	translate: RealtimeTranslate,
): RealtimeModel | null {
	const provider = providerFromGatewayModel(model);
	if (!provider) return null;
	const params = realtimeCapabilityParams(model);
	const muse = model.modelId === MUSE_MODEL && provider === "meta";
	const voices = muse
		? MUSE_VOICES.map(({ id, name }) => ({ id, label: name }))
		: readRealtimeVoiceOptions(params, provider);
	const labelBase = model.modelName?.trim() || titleCaseModelId(model.selectorModelId || model.modelId);
	const modelKey = model.selectorModelId || model.modelId;
	const label = providerLabel(provider, model.providerName);
	const releaseDateOverride =
		REALTIME_RELEASE_DATE_OVERRIDES[`${provider}:${modelKey}`] ??
		REALTIME_RELEASE_DATE_OVERRIDES[`${provider}:${model.modelId}`];
	return {
		id: `${provider}:${modelKey}`,
		label: labelBase.startsWith(label)
			? labelBase
			: `${label} ${labelBase}`,
		provider,
		providerLabel: label,
		logoId: provider === "google" || provider === "xai" || provider === "openai"
			? provider
			: model.organisationId || provider,
		model: modelKey,
		releaseDate: releaseDateOverride ?? model.releaseDate ?? model.announcementDate ?? null,
		defaultVoice: muse ? MUSE_DEFAULT_VOICE : readRealtimeDefaultVoice(params, voices, provider),
		voices,
		transport: "WebSocket",
		billing: billingLabel(provider, label, translate),
	};
}

export function parseReleaseTime(value: string | null): number {
	if (!value) return Number.NEGATIVE_INFINITY;
	const parsed = Date.parse(value);
	return Number.isFinite(parsed) ? parsed : Number.NEGATIVE_INFINITY;
}

export function compareRealtimeModelsByRelease(a: RealtimeModel, b: RealtimeModel): number {
	const releaseDiff = parseReleaseTime(b.releaseDate) - parseReleaseTime(a.releaseDate);
	if (releaseDiff !== 0) return releaseDiff;
	const providerDiff = a.providerLabel.localeCompare(b.providerLabel);
	if (providerDiff !== 0) return providerDiff;
	return a.label.localeCompare(b.label);
}

export function buildRealtimeModels(
	models: GatewaySupportedModel[],
	translate: RealtimeTranslate,
): RealtimeModel[] {
	const mapped = filterModelsForRoom(models, "realtime")
		.map((model) => gatewayModelToRealtimeModel(model, translate))
		.filter((model): model is RealtimeModel => Boolean(model));
	const seen = new Set<string>();
	const deduped = mapped.filter((model) => {
		if (seen.has(model.id)) return false;
		seen.add(model.id);
		return true;
	});
	const listed = new Set(deduped.map(({ model }) => model.replace(/^openai\//, "")));
	const isLiveListing = ({ model }: RealtimeModel) => GPT_LIVE_MODEL_IDS.has("openai:" + model.replace(/^openai\//, ""));
	const liveModels = [GPT_LIVE_MODEL, ...liveUpdates.filter(({ model }) => listed.has(model.replace(/^openai\//, "")))];
	return [...liveModels, ...deduped.filter((model) => !isLiveListing(model))].sort(compareRealtimeModelsByRelease);
}
