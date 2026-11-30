// Realtime price tables and the cost and usage arithmetic for OpenAI, xAI and Google sessions.
import type {
	RealtimeUsage,
	GoogleModalityTokenCount,
	GoogleUsageMetadata,
	OpenAIRealtimePriceTable,
	RealtimeUsageAggregate,
} from "./realtimeTypes";

export const OPENAI_REALTIME_PRICES: Record<string, OpenAIRealtimePriceTable> = {
	"gpt-realtime-1.5": {
		inputTextPerMillion: 4,
		cachedTextPerMillion: 0.4,
		outputTextPerMillion: 16,
		inputAudioPerMillion: 32,
		cachedAudioPerMillion: 0.4,
		outputAudioPerMillion: 64,
	},
	"gpt-realtime-2.1": {
		inputTextPerMillion: 4,
		cachedTextPerMillion: 0.4,
		outputTextPerMillion: 24,
		inputAudioPerMillion: 32,
		cachedAudioPerMillion: 0.4,
		outputAudioPerMillion: 64,
	},
	"gpt-realtime-2.1-mini": {
		inputTextPerMillion: 0.6,
		cachedTextPerMillion: 0.06,
		outputTextPerMillion: 2.4,
		inputAudioPerMillion: 10,
		cachedAudioPerMillion: 0.3,
		outputAudioPerMillion: 20,
	},
};

export const DEFAULT_OPENAI_REALTIME_PRICES: OpenAIRealtimePriceTable = {
	inputTextPerMillion: 4,
	cachedTextPerMillion: 0.4,
	outputTextPerMillion: 24,
	inputAudioPerMillion: 32,
	cachedAudioPerMillion: 0.4,
	outputAudioPerMillion: 64,
};

export const XAI_AUDIO_PRICE_PER_MINUTE = 0.08;

export const XAI_TEXT_MESSAGE_PRICE = 0.004;

export const GOOGLE_PRICES = {
	inputTextPerMillion: 0.75,
	inputAudioPerMillion: 3,
	outputTextPerMillion: 4.5,
	outputAudioPerMillion: 12,
};

export function toNumber(value: unknown): number {
	return typeof value === "number" && Number.isFinite(value) ? value : 0;
}

export function openAIPricesForModel(model: string | null | undefined) {
	if (!model) return DEFAULT_OPENAI_REALTIME_PRICES;
	return OPENAI_REALTIME_PRICES[model.replace(/^openai\//, "")] ?? DEFAULT_OPENAI_REALTIME_PRICES;
}

export function calculateOpenAICost(
	usage: RealtimeUsage,
	model: string | null | undefined,
): number {
	const prices = openAIPricesForModel(model);
	const input = usage.input_token_details ?? {};
	const output = usage.output_token_details ?? {};
	const cached = input.cached_tokens_details ?? {};
	const cachedText = toNumber(cached.text_tokens);
	const cachedAudio = toNumber(cached.audio_tokens);
	const billableTextInput = Math.max(0, toNumber(input.text_tokens) - cachedText);
	const billableAudioInput = Math.max(
		0,
		toNumber(input.audio_tokens) - cachedAudio,
	);

	return (
		(billableTextInput / 1_000_000) * prices.inputTextPerMillion +
		(cachedText / 1_000_000) * prices.cachedTextPerMillion +
		(toNumber(output.text_tokens) / 1_000_000) * prices.outputTextPerMillion +
		(billableAudioInput / 1_000_000) * prices.inputAudioPerMillion +
		(cachedAudio / 1_000_000) * prices.cachedAudioPerMillion +
		(toNumber(output.audio_tokens) / 1_000_000) * prices.outputAudioPerMillion
	);
}

export function addOpenAIUsageToAggregate(
	current: RealtimeUsageAggregate,
	usage: RealtimeUsage,
): RealtimeUsageAggregate {
	const input = usage.input_token_details ?? {};
	const output = usage.output_token_details ?? {};
	const cached = input.cached_tokens_details ?? {};
	const cachedText = toNumber(cached.text_tokens);
	const cachedAudio = toNumber(cached.audio_tokens);
	return {
		input_text_tokens:
			toNumber(current.input_text_tokens) +
			Math.max(0, toNumber(input.text_tokens) - cachedText),
		input_audio_tokens:
			toNumber(current.input_audio_tokens) +
			Math.max(0, toNumber(input.audio_tokens) - cachedAudio),
		output_text_tokens:
			toNumber(current.output_text_tokens) + toNumber(output.text_tokens),
		output_audio_tokens:
			toNumber(current.output_audio_tokens) + toNumber(output.audio_tokens),
		cached_read_text_tokens:
			toNumber(current.cached_read_text_tokens) + cachedText,
		cached_read_audio_tokens:
			toNumber(current.cached_read_audio_tokens) + cachedAudio,
	};
}

export function addDurationToAggregate(
	current: RealtimeUsageAggregate,
	field: "input_audio_ms" | "output_audio_ms" | "audio_ms",
	durationMs: number,
): RealtimeUsageAggregate {
	const nextMs = Math.max(0, toNumber(current[field]) + Math.max(0, durationMs));
	const next: RealtimeUsageAggregate = {
		...current,
		[field]: nextMs,
	};
	const inputMs = field === "input_audio_ms" ? nextMs : toNumber(next.input_audio_ms);
	const outputMs = field === "output_audio_ms" ? nextMs : toNumber(next.output_audio_ms);
	if (field !== "audio_ms" && inputMs + outputMs > 0) {
		next.audio_ms = inputMs + outputMs;
	}
	return next;
}

export function getGoogleModalityTokens(
	details: GoogleModalityTokenCount[] | undefined,
	modality: string,
): number {
	return (details ?? []).reduce((total, item) => {
		if (String(item.modality ?? "").toLowerCase() !== modality) return total;
		return total + toNumber(item.tokenCount);
	}, 0);
}

export function calculateGoogleCost(usage: GoogleUsageMetadata): number {
	const inputTextTokens = getGoogleModalityTokens(
		usage.promptTokensDetails,
		"text",
	);
	const inputAudioTokens = getGoogleModalityTokens(
		usage.promptTokensDetails,
		"audio",
	);
	const outputTextTokens = getGoogleModalityTokens(
		usage.responseTokensDetails,
		"text",
	);
	const outputAudioTokens = getGoogleModalityTokens(
		usage.responseTokensDetails,
		"audio",
	);

	return (
		(inputTextTokens / 1_000_000) * GOOGLE_PRICES.inputTextPerMillion +
		(inputAudioTokens / 1_000_000) * GOOGLE_PRICES.inputAudioPerMillion +
		(outputTextTokens / 1_000_000) * GOOGLE_PRICES.outputTextPerMillion +
		(outputAudioTokens / 1_000_000) * GOOGLE_PRICES.outputAudioPerMillion
	);
}

export function googleUsageMetadataToAggregate(
	usage: GoogleUsageMetadata,
): RealtimeUsageAggregate {
	const inputTextTokens = getGoogleModalityTokens(
		usage.promptTokensDetails,
		"text",
	);
	const inputAudioTokens = getGoogleModalityTokens(
		usage.promptTokensDetails,
		"audio",
	);
	const outputTextTokens = getGoogleModalityTokens(
		usage.responseTokensDetails,
		"text",
	);
	const outputAudioTokens = getGoogleModalityTokens(
		usage.responseTokensDetails,
		"audio",
	);

	return {
		...(inputTextTokens > 0 ? { input_text_tokens: inputTextTokens } : {}),
		...(inputAudioTokens > 0 ? { input_audio_tokens: inputAudioTokens } : {}),
		...(outputTextTokens > 0 ? { output_text_tokens: outputTextTokens } : {}),
		...(outputAudioTokens > 0 ? { output_audio_tokens: outputAudioTokens } : {}),
	};
}
