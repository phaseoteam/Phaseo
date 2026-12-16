import type { GatewayBindings } from "@/runtime/env.types";

export function usesRealtimeTokenEvents(provider: string | null) {
	return provider === "openai" || provider === "azure" || provider === "alibaba-cloud";
}

export function voiceConnection(provider: "azure" | "alibaba-cloud", model: string, key: string, env: GatewayBindings) {
	if (!key) throw new Error("realtime_provider_key_missing");
	if (provider === "azure") {
		const resource = env.AZURE_VOICE_RESOURCE?.trim();
		if (!resource || !/^[a-z0-9-]{2,64}$/i.test(resource)) throw new Error("azure_voice_resource_missing");
		const url = new URL("wss://" + resource + ".services.ai.azure.com/voice-live/realtime");
		url.searchParams.set("api-version", "2026-04-10");
		url.searchParams.set("model", model);
		return { url: url.href, headers: new Headers({ "api-key": key }) };
	}
	const workspace = env.ALIBABA_REALTIME_WORKSPACE?.trim();
	if (workspace && !/^[a-z0-9-]{2,80}$/i.test(workspace)) throw new Error("alibaba_realtime_workspace_missing");
	const host = workspace ? `${workspace}.ap-southeast-1.maas.aliyuncs.com` : "dashscope-intl.aliyuncs.com";
	const url = new URL(`wss://${host}/api-ws/v1/realtime`);
	url.searchParams.set("model", model);
	return { url: url.href, headers: new Headers({ Authorization: "Bearer " + key }) };
}

export function azureVoice(voice?: string, model?: string) {
	if (voice && model?.split("/").pop() === "azure-realtime") return { type: "azure-realtime-native", name: voice };
	return voice && /^[a-z]{2,3}-[A-Z]{2}-[\w:-]+Neural$/.test(voice)
		? { type: "azure-standard", name: voice } : voice;
}

export function voiceSession(provider: "azure" | "alibaba-cloud", voice?: string, instructions?: string, model?: string) {
	const common = { instructions, modalities: ["text", "audio"], turn_detection: { type: "server_vad" } };
	return { type: "session.update", session: provider === "azure"
		? { ...common, voice: azureVoice(voice, model), input_audio_format: "pcm16", input_audio_sampling_rate: 24000, output_audio_format: "pcm16" }
		: { ...common, voice, input_audio_format: "pcm", output_audio_format: "pcm" } };
}

const outputTypes = new Map([
	["response.audio.delta", "response.output_audio.delta"],
	["response.audio.done", "response.output_audio.done"],
	["response.audio_transcript.delta", "response.output_audio_transcript.delta"],
	["response.audio_transcript.done", "response.output_audio_transcript.done"],
	["response.text.delta", "response.output_text.delta"],
	["response.text.done", "response.output_text.done"],
]);

export function canonicalVoiceEvent(event: Record<string, unknown>) {
	const type = typeof event.type === "string" && outputTypes.get(event.type);
	return type ? { ...event, type } : event;
}
