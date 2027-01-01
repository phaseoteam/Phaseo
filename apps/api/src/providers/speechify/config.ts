// Purpose: Speechify endpoints and key.
// Why: Speechify's TTS API has its own request shape (input, voice_id, model, audio_format).
// How: The host is a public constant; the key comes from GATEWAY_PROVIDER_KEYS (or a binding of the same name).

import { getBindings } from "@/runtime/env";
import { readProviderSecret } from "@/runtime/provider-key-bundle";
import type { ExecutorExecuteArgs } from "@executors/types";
import { resolveProviderKey, type ResolvedKey } from "../keys";

export const SPEECHIFY_API_KEY_ENV = "SPEECHIFY_API_KEY";
// https://docs.speechify.ai/build/api-reference/v1/audio/speech: JSON in, JSON out with base64 audio_data.
export const SPEECHIFY_SPEECH_URL = "https://api.speechify.ai/v1/audio/speech";
export const SPEECHIFY_MODELS_URL = "https://api.speechify.ai/v1/audio/models";

export function resolveSpeechifyKey(args: Pick<ExecutorExecuteArgs, "providerId" | "byokMeta" | "meta">): ResolvedKey {
	return resolveProviderKey(
		{ providerId: args.providerId, byokMeta: args.byokMeta, forceGatewayKey: args.meta?.forceGatewayKey },
		() => readProviderSecret(SPEECHIFY_API_KEY_ENV, getBindings() as unknown as Record<string, unknown>),
	);
}
