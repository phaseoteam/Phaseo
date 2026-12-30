type EstimatedSpeechToTextUsage = {
    inputTokens: number;
    outputTokens: number;
    totalTokens: number;
    input_audio_tokens: number;
    output_text_tokens: number;
    input_text_tokens?: number;
    input_audio_seconds?: number;
    input_characters?: number;
    requests: 1;
};

function estimateTextTokensFromChars(chars: number): number {
    if (!Number.isFinite(chars) || chars <= 0) return 0;
    return Math.max(1, Math.ceil(chars / 4));
}

/** True when RIFF chunks starting at `offset` run to the end of the file. */
function chunksReachEnd(view: DataView, offset: number): boolean {
    while (offset + 8 <= view.byteLength) {
        for (let i = 0; i < 4; i++) {
            const code = view.getUint8(offset + i);
            if (code < 0x20 || code > 0x7e) return false;
        }
        const size = view.getUint32(offset + 4, true);
        offset += 8 + size + (size % 2);
    }
    // At most a pad byte may follow the last chunk.
    return offset >= view.byteLength && offset - view.byteLength <= 1;
}

function parseWavDurationSeconds(bytes: Uint8Array): number | undefined {
    if (bytes.length < 44) return undefined;
    const isRiff =
        bytes[0] === 0x52 &&
        bytes[1] === 0x49 &&
        bytes[2] === 0x46 &&
        bytes[3] === 0x46;
    const isWave =
        bytes[8] === 0x57 &&
        bytes[9] === 0x41 &&
        bytes[10] === 0x56 &&
        bytes[11] === 0x45;
    if (!isRiff || !isWave) return undefined;

    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    let channels: number | undefined;
    let sampleRate: number | undefined;
    let bitsPerSample: number | undefined;
    let dataSize: number | undefined;
    let offset = 12;

    while (offset + 8 <= bytes.length) {
        const chunkId =
            String.fromCharCode(bytes[offset]) +
            String.fromCharCode(bytes[offset + 1]) +
            String.fromCharCode(bytes[offset + 2]) +
            String.fromCharCode(bytes[offset + 3]);
        const chunkSize = view.getUint32(offset + 4, true);
        const chunkDataOffset = offset + 8;
        if (chunkId === "fmt " && chunkDataOffset + 16 <= bytes.length) {
            channels = view.getUint16(chunkDataOffset + 2, true);
            sampleRate = view.getUint32(chunkDataOffset + 4, true);
            bitsPerSample = view.getUint16(chunkDataOffset + 14, true);
        } else if (chunkId === "data") {
            const available = Math.max(0, bytes.length - chunkDataOffset);
            // The declared size is used when the data chunk ends the file or is followed by
            // well-formed chunks; otherwise the bytes present are counted.
            dataSize = chunksReachEnd(view, chunkDataOffset + chunkSize + (chunkSize % 2)) ? Math.min(chunkSize, available) : available;
            break;
        }

        const next = offset + 8 + chunkSize + (chunkSize % 2);
        if (next <= offset || next > bytes.length) break;
        offset = next;
    }

    if (!channels || !sampleRate || !bitsPerSample || dataSize == null) return undefined;
    const bytesPerSecond = sampleRate * channels * (bitsPerSample / 8);
    if (!Number.isFinite(bytesPerSecond) || bytesPerSecond <= 0) return undefined;
    return dataSize / bytesPerSecond;
}

function roundDurationSeconds(value: number | undefined): number | undefined {
    if (!Number.isFinite(value as number) || (value as number) <= 0) return undefined;
    // A non-empty file is never rounded down to no audio.
    return Math.max(0.001, Math.round((value as number) * 1000) / 1000);
}

// Used when neither the MIME type nor the filename names a known format: the highest rate in
// the table below, so an unknown file is never counted as longer than a known one of its size.
const DEFAULT_AUDIO_BYTES_PER_SECOND = 24_000;

function estimateCompressedAudioDurationSeconds(file: File | Blob, mimeType: string): number | undefined {
    const size = Number((file as any)?.size);
    if (!Number.isFinite(size) || size <= 0) return undefined;

	const filename = typeof (file as File).name === "string" ? (file as File).name.toLowerCase() : "";
	const normalized = `${String(mimeType ?? "").toLowerCase()} ${filename}`;
    const bytesPerSecond = (() => {
        if (normalized.includes("mpeg") || normalized.includes("mp3")) return 16_000;
        if (normalized.includes("mp4") || normalized.includes("m4a") || normalized.includes("aac")) return 20_000;
        if (normalized.includes("ogg") || normalized.includes("opus") || normalized.includes("webm")) return 12_000;
        if (normalized.includes("flac")) return 24_000;
        return DEFAULT_AUDIO_BYTES_PER_SECOND;
    })();

    if (!bytesPerSecond || !Number.isFinite(bytesPerSecond) || bytesPerSecond <= 0) {
        return undefined;
    }

    return size / bytesPerSecond;
}

export async function estimateAudioDurationSeconds(file: File | Blob): Promise<number | undefined> {
    const bytes = new Uint8Array(await file.arrayBuffer());
    const mimeType = String((file as any)?.type ?? "").toLowerCase();
    // The WAV header is read from the bytes, whatever the declared type. Anything it cannot
    // measure falls back to the size estimate.
    const measured = roundDurationSeconds(parseWavDurationSeconds(bytes));
    if (measured != null) {
        return measured;
    }
    const estimated = roundDurationSeconds(estimateCompressedAudioDurationSeconds(file, mimeType));
    if (estimated != null) {
        return estimated;
    }
    console.warn("[openai-audio] could not infer audio duration for speech-to-text usage fallback", {
        mimeType: mimeType || null,
        size: Number((file as any)?.size ?? 0) || 0,
    });
    return undefined;
}

function finiteNumber(value: unknown): number | undefined {
    return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : undefined;
}

/** Audio tokens per second of input, the conversion the catalogue's input_audio_tokens rows use. */
const AUDIO_TOKENS_PER_SECOND = 40;

type ReportedSpeechToTextUsage = {
    inputAudioTokens?: number;
    inputTextTokens?: number;
    outputTextTokens?: number;
    inputAudioSeconds?: number;
    inputTokens?: number;
    outputTokens?: number;
    totalTokens?: number;
};

/**
 * Read the usage the provider reported. OpenAI documents two shapes
 * (https://platform.openai.com/docs/api-reference/audio/json-object):
 * - tokens (gpt-4o-transcribe family): input_tokens with input_token_details.audio_tokens and
 *   text_tokens (the prompt), and output_tokens for the transcript;
 * - duration (whisper-1): seconds of input audio.
 * Gateway meters already on the object (input_audio_tokens, input_audio_seconds) win.
 */
function readReportedSpeechToTextUsage(base: Record<string, any> | undefined): ReportedSpeechToTextUsage {
    if (!base || typeof base !== "object") return {};
    const details = base.input_token_details ?? base.input_tokens_details;
    const detailAudio = finiteNumber(details?.audio_tokens);
    const detailText = finiteNumber(details?.text_tokens);
    const isDurationUsage = base.type === "duration";
    const reportedInput = isDurationUsage ? undefined : finiteNumber(base.input_tokens);
    const reportedOutput = isDurationUsage ? undefined : finiteNumber(base.output_tokens);
    const inputAudioSeconds =
        finiteNumber(base.input_audio_seconds) ??
        finiteNumber(base.seconds) ??
        finiteNumber(base.duration);
    const inputAudioTokens =
        finiteNumber(base.input_audio_tokens) ??
        detailAudio ??
        (reportedInput !== undefined ? Math.max(0, reportedInput - (detailText ?? 0)) : undefined) ??
        (inputAudioSeconds !== undefined && inputAudioSeconds > 0
            ? Math.max(1, Math.round(inputAudioSeconds * AUDIO_TOKENS_PER_SECOND))
            : undefined);
    // A reported text_tokens of 0 is still reported: it stops the prompt estimate.
    const inputTextTokens = finiteNumber(base.input_text_tokens) ?? detailText;
    const outputTextTokens = finiteNumber(base.output_text_tokens) ?? reportedOutput;
    return {
        inputAudioTokens,
        inputTextTokens,
        outputTextTokens,
        inputAudioSeconds,
        inputTokens: reportedInput,
        outputTokens: reportedOutput,
        totalTokens: isDurationUsage ? undefined : finiteNumber(base.total_tokens),
    };
}

/**
 * Combine the provider's reported usage with the local estimate. Reported values always win;
 * the file-size and character estimates only fill meters the provider did not report.
 */
export function mergeSpeechToTextUsage(
    base: Record<string, any> | undefined,
    estimated: EstimatedSpeechToTextUsage,
): Record<string, any> {
    const reported = readReportedSpeechToTextUsage(base);
    const inputAudioTokens = reported.inputAudioTokens ?? estimated.input_audio_tokens;
    const inputTextTokens = reported.inputTextTokens ?? estimated.input_text_tokens;
    const outputTextTokens = reported.outputTextTokens ?? estimated.output_text_tokens;
    const inputAudioSeconds = reported.inputAudioSeconds ?? estimated.input_audio_seconds;
    const inputTokens =
        finiteNumber(base?.inputTokens) ??
        reported.inputTokens ??
        inputAudioTokens + (inputTextTokens ?? 0);
    const outputTokens = finiteNumber(base?.outputTokens) ?? reported.outputTokens ?? outputTextTokens;
    return {
        ...estimated,
        ...(base ?? {}),
        input_audio_tokens: inputAudioTokens,
        output_text_tokens: outputTextTokens,
        ...(typeof inputTextTokens === "number" ? { input_text_tokens: inputTextTokens } : {}),
        ...(typeof inputAudioSeconds === "number" ? { input_audio_seconds: inputAudioSeconds } : {}),
        ...(typeof estimated.input_characters === "number" && typeof base?.input_characters !== "number"
            ? { input_characters: estimated.input_characters }
            : {}),
        requests: typeof base?.requests === "number" ? base.requests : 1,
        inputTokens,
        outputTokens,
        totalTokens: finiteNumber(base?.totalTokens) ?? reported.totalTokens ?? inputTokens + outputTokens,
    };
}

/** Groq bills every transcription or translation as at least 10 seconds of audio. */
const GROQ_MINIMUM_BILLED_SECONDS = 10;

/**
 * Apply a provider's documented speech-to-text billing basis to the merged usage:
 * - Groq: "Minimum Billed Length: 10 seconds. If you submit a request less than this, you will
 *   still be billed for 10 seconds." (https://console.groq.com/docs/speech-to-text)
 * - Together: Whisper is priced per audio minute (https://www.together.ai/pricing); the audio
 *   length is the `duration` (seconds) of a verbose_json response, else the measured file.
 */
export function applyProviderSpeechToTextBilling(providerId: string, usage: Record<string, any>): Record<string, any> {
    if (providerId === "tinfoil") {
        // Voxtral bills all input tokens together plus a per-request fee. Prefer reported
        // OpenAI counters over the duration estimate when the server supplies them.
        const input = finiteNumber(usage.input_tokens) ?? finiteNumber(usage.prompt_tokens) ?? usage.inputTokens;
        const output = finiteNumber(usage.output_tokens) ?? finiteNumber(usage.completion_tokens) ?? usage.outputTokens;
        return {
            ...usage, inputTokens: input, outputTokens: output, totalTokens: input + output,
            input_text_tokens: input, output_text_tokens: output,
        };
    }
    if (providerId === "groq") {
        const seconds = finiteNumber(usage.input_audio_seconds) ?? 0;
        if (seconds < GROQ_MINIMUM_BILLED_SECONDS) {
            return { ...usage, input_audio_seconds: GROQ_MINIMUM_BILLED_SECONDS };
        }
        return usage;
    }
    if (providerId === "together") {
        const seconds = finiteNumber(usage.input_audio_seconds);
        if (seconds !== undefined && finiteNumber(usage.input_audio_minutes) === undefined) {
            return { ...usage, input_audio_minutes: seconds / 60 };
        }
    }
    return usage;
}

export async function estimateOpenAiSpeechToTextUsage(args: {
    file: File | Blob;
    prompt?: string;
    text?: string;
}): Promise<EstimatedSpeechToTextUsage> {
    const promptText = typeof args.prompt === "string" ? args.prompt : "";
    const transcriptText = typeof args.text === "string" ? args.text : "";
    const inputTextTokens = promptText ? estimateTextTokensFromChars(promptText.length) : 0;
    const outputTextTokens = transcriptText ? estimateTextTokensFromChars(transcriptText.length) : 0;
	const inputAudioSeconds = await estimateAudioDurationSeconds(args.file);
    const inputAudioTokens = inputAudioSeconds != null
        ? Math.max(1, Math.round(inputAudioSeconds * 40))
        : 0;
    const inputTokens = inputAudioTokens + inputTextTokens;
    const outputTokens = outputTextTokens;

    return {
        inputTokens,
        outputTokens,
        totalTokens: inputTokens + outputTokens,
        input_audio_tokens: inputAudioTokens,
        output_text_tokens: outputTextTokens,
        ...(inputTextTokens > 0 ? { input_text_tokens: inputTextTokens } : {}),
        ...(inputAudioSeconds != null ? { input_audio_seconds: inputAudioSeconds } : {}),
        ...(promptText.length > 0 ? { input_characters: promptText.length } : {}),
        requests: 1,
    };
}
