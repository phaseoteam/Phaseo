import { describe, expect, it } from "vitest";
import { filterCandidatesByModalities, filterEmbeddingCandidatesByModalities } from "./modalities";
import type { IRChatRequest, IREmbeddingsRequest } from "@core/ir";
import type { ProviderCandidate } from "../before/types";
import { decodeOpenAIResponsesRequest } from "@protocols/openai-responses/decode";

function buildTextImageRequest(model: string): IRChatRequest {
	return {
		model,
		stream: false,
		messages: [
			{
				role: "user",
				content: [{ type: "text", text: "Generate a small blue square image." }],
			},
		],
		modalities: ["text", "image"],
	};
}

function candidate(partial: Partial<ProviderCandidate>): ProviderCandidate {
	return {
		providerId: partial.providerId ?? "openai",
		providerStatus: partial.providerStatus ?? "active",
		adapter: partial.adapter as any,
		baseWeight: partial.baseWeight ?? 1,
		byokMeta: partial.byokMeta ?? [],
		pricingCard: partial.pricingCard ?? null,
		providerModelSlug: partial.providerModelSlug ?? null,
		inputModalities: partial.inputModalities,
		outputModalities: partial.outputModalities,
		capabilityParams: partial.capabilityParams,
		maxInputTokens: partial.maxInputTokens ?? null,
		maxOutputTokens: partial.maxOutputTokens ?? null,
	};
}

function buildImageEmbeddingRequest(model: string): IREmbeddingsRequest {
	return {
		model,
		input: [
			{ type: "text", text: "classify this product image" },
			{
				type: "image",
				source: "url",
				data: "https://example.com/image.jpg",
			},
		],
	};
}

describe("filterCandidatesByModalities", () => {
	it("keeps portable Responses inline audio routable to Google", () => {
		const ir = decodeOpenAIResponsesRequest({ model: "google/gemini", input: [{ role: "user", content: [{ type: "input_audio", audio_url: "data:audio/wav;base64,AQ==" }] }] } as any);
		const providers = [candidate({ providerId: "google-ai-studio", inputModalities: ["text", "audio"] })];
		expect(filterCandidatesByModalities(providers, ir, { protocol: "openai.responses" })).toHaveLength(1);
	});
	it("does not route raw PCM with a sample rate to a provider that cannot preserve it", () => {
		const ir = decodeOpenAIResponsesRequest({ model: "google/gemini", input: [{ role: "user", content: [{ type: "input_audio", audio_url: "data:audio/pcm;base64,AQ==", format: { type: "audio/pcm", sample_rate: 16000 } }] }] } as any);
		const providers = [candidate({ providerId: "google-ai-studio", inputModalities: ["text", "audio"] })];
		expect(filterCandidatesByModalities(providers, ir, { protocol: "openai.responses" })).toHaveLength(0);
	});
	it("routes native Responses media only to an OpenAI Responses candidate with the modality", () => {
		const ir: IRChatRequest = { model: "openai/gpt-6.3-astra", stream: false, messages: [{ role: "user", content: [{ type: "responses_media", modality: "audio", block: { type: "input_audio", audio_url: "data:audio/wav;base64,AQ==" } }] }] };
		const providers = [candidate({ providerId: "openai", inputModalities: ["text", "audio"] }), candidate({ providerId: "google-ai-studio", inputModalities: ["text", "audio"] })];
		expect(filterCandidatesByModalities(providers, ir, { protocol: "openai.responses" }).map((p) => p.providerId)).toEqual(["openai"]);
		expect(filterCandidatesByModalities(providers, ir, { protocol: "openai.chat.completions" })).toEqual([]);
	});
	it("keeps google image-preview candidates when modality metadata is missing", () => {
		const ir = buildTextImageRequest("google/gemini-2-5-flash-image");
		const filtered = filterCandidatesByModalities(
			[
				candidate({
					providerId: "google-ai-studio",
					providerModelSlug: "gemini-2.5-flash-image",
					inputModalities: null,
					outputModalities: null,
				}),
			],
			ir,
		);

		expect(filtered).toHaveLength(1);
		expect(filtered[0].providerId).toBe("google-ai-studio");
	});

	it("keeps google image-preview candidates when stale metadata only advertises text output", () => {
		const ir = buildTextImageRequest("google/gemini-2.5-flash-image");
		const filtered = filterCandidatesByModalities(
			[
				candidate({
					providerId: "google-ai-studio",
					providerModelSlug: "gemini-2.5-flash-image",
					inputModalities: ["text"],
					outputModalities: ["text"],
				}),
			],
			ir,
		);

		expect(filtered).toHaveLength(1);
		expect(filtered[0].providerId).toBe("google-ai-studio");
	});

	it("still filters unknown-modality non-google providers for image output requests", () => {
		const ir = buildTextImageRequest("openai/gpt-4o-mini");
		const filtered = filterCandidatesByModalities(
			[
				candidate({
					providerId: "openai",
					inputModalities: null,
					outputModalities: null,
				}),
			],
			ir,
		);

		expect(filtered).toHaveLength(0);
	});

	it("keeps audio-output candidates that use audio subtype modalities", () => {
		const filtered = filterCandidatesByModalities(
			[
				candidate({
					providerId: "google-ai-studio",
					inputModalities: ["text"],
					outputModalities: ["audio_tts"],
				}),
			],
			{
				model: "google/gemini-3.1-flash-tts-preview",
				stream: false,
				messages: [{ role: "user", content: [{ type: "text", text: "Say hello" }] }],
				modalities: ["audio"],
			},
		);

		expect(filtered).toHaveLength(1);
	});

	it("does not treat transcription audio subtypes as generated audio output", () => {
		const filtered = filterCandidatesByModalities(
			[
				candidate({
					providerId: "google-ai-studio",
					inputModalities: ["text"],
					outputModalities: ["audio_stt"],
				}),
			],
			{
				model: "google/gemini-3.1-flash-tts-preview",
				stream: false,
				messages: [{ role: "user", content: [{ type: "text", text: "Say hello" }] }],
				modalities: ["audio"],
			},
		);

		expect(filtered).toHaveLength(0);
	});
});

describe("filterEmbeddingCandidatesByModalities", () => {
	it("keeps google gemini embeddings when modality metadata is missing", () => {
		const ir = buildImageEmbeddingRequest("google/gemini-embedding-001");
		const filtered = filterEmbeddingCandidatesByModalities(
			[
				candidate({
					providerId: "google-ai-studio",
					providerModelSlug: "gemini-embedding-001",
					inputModalities: null,
				}),
			],
			ir,
		);

		expect(filtered).toHaveLength(1);
		expect(filtered[0].providerId).toBe("google-ai-studio");
	});

	it("filters text-only providers for image embedding inputs", () => {
		const ir = buildImageEmbeddingRequest("openai/text-embedding-3-large");
		const filtered = filterEmbeddingCandidatesByModalities(
			[
				candidate({
					providerId: "openai",
					inputModalities: ["text"],
				}),
			],
			ir,
		);

		expect(filtered).toHaveLength(0);
	});
});
