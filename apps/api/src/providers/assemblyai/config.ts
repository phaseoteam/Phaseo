// Purpose: AssemblyAI endpoints and key.
// Why: AssemblyAI has no chat API; speech and transcription use their own hosts.
// How: Hosts are public constants; the key comes from GATEWAY_PROVIDER_KEYS (or a binding of the same name).

import { getBindings } from "@/runtime/env";
import { readProviderSecret } from "@/runtime/provider-key-bundle";
import type { ExecutorExecuteArgs } from "@executors/types";
import { resolveProviderKey, type ResolvedKey } from "../keys";

export const ASSEMBLYAI_API_KEY_ENV = "ASSEMBLYAI_API_KEY";

// https://www.assemblyai.com/docs/tts/openai-compatibility (US data zone). Accepts the raw key or Bearer.
export const ASSEMBLYAI_TTS_SPEECH_URL = "https://tts.us.assemblyai.com/v1/openai/audio/speech";
export const ASSEMBLYAI_TTS_MODELS_URL = "https://tts.us.assemblyai.com/v1/openai/models";
// https://www.assemblyai.com/docs/api-reference/sync-api/transcribe: multipart audio, 80 ms to 20 minutes,
// 30 s server deadline. The model goes in the X-AAI-Model header; the key is sent raw, without Bearer.
export const ASSEMBLYAI_SYNC_TRANSCRIBE_URL = "https://sync.assemblyai.com/v1/transcribe";
export const ASSEMBLYAI_DEFAULT_SYNC_MODEL = "universal-3-6-pro";

export function resolveAssemblyAIKey(args: Pick<ExecutorExecuteArgs, "providerId" | "byokMeta" | "meta">): ResolvedKey {
	return resolveProviderKey(
		{ providerId: args.providerId, byokMeta: args.byokMeta, forceGatewayKey: args.meta?.forceGatewayKey },
		() => readProviderSecret(ASSEMBLYAI_API_KEY_ENV, getBindings() as unknown as Record<string, unknown>),
	);
}
