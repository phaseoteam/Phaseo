// Purpose: Fish Audio endpoints, model names and key.
// Why: Fish Audio picks the model from a `model` HTTP header, and a missing or unknown header
// silently falls back to an older model (s2.1-pro for speech, transcribe-1 for transcription)
// that is billed as that model. Only exact, known names may be sent.
// How: Hosts are public constants; the key comes from GATEWAY_PROVIDER_KEYS (or a binding of the same name).

import { getBindings } from "@/runtime/env";
import { readProviderSecret } from "@/runtime/provider-key-bundle";
import type { ExecutorExecuteArgs } from "@executors/types";
import { resolveProviderKey, type ResolvedKey } from "../keys";

export const FISH_AUDIO_API_KEY_ENV = "FISH_AUDIO_API_KEY";

// https://docs.fish.audio/api-reference/endpoint/openapi-v1/text-to-speech: JSON in, chunked audio out.
export const FISH_AUDIO_TTS_URL = "https://api.fish.audio/v1/tts";
// https://docs.fish.audio/api-reference/endpoint/openapi-v1/speech-to-text: multipart in, JSON out.
export const FISH_AUDIO_ASR_URL = "https://api.fish.audio/v1/asr";

/** Speech models the `model` header accepts (docs enum, 2026-12-02). */
export const FISH_AUDIO_SPEECH_MODELS = new Set(["s3-pro", "s2.1-pro", "s2.1-pro-free", "s2-pro", "s1", "drama-3"]);
/** File transcription models the `model` header accepts (docs, 2026-12-02). */
export const FISH_AUDIO_TRANSCRIPTION_MODELS = new Set(["transcribe-2-pro", "transcribe-1-pro", "transcribe-1"]);
/** Only transcribe-2-pro reads text_format, verbatim and keyterms; older models ignore them. */
export const FISH_AUDIO_KEYTERM_MODELS = new Set(["transcribe-2-pro"]);

export function resolveFishAudioKey(args: Pick<ExecutorExecuteArgs, "providerId" | "byokMeta" | "meta">): ResolvedKey {
	return resolveProviderKey(
		{ providerId: args.providerId, byokMeta: args.byokMeta, forceGatewayKey: args.meta?.forceGatewayKey },
		() => readProviderSecret(FISH_AUDIO_API_KEY_ENV, getBindings() as unknown as Record<string, unknown>),
	);
}
