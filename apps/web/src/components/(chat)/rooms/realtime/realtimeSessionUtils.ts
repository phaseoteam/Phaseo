// Realtime session helpers: timings, error messages, provider event parsing and transcript lines.
import type { TranscriptLine } from "./realtimeTypes";

// A WebRTC call that hasn't connected by then falls back to the WebSocket relay.
export const LIVE_WEBRTC_CONNECT_TIMEOUT_MS = 5_000;

// The offer is sent once ICE gathering finishes, or after this long with the candidates so far.
export const LIVE_WEBRTC_ICE_GATHER_MS = 2_000;

export async function waitForIceGathering(pc: RTCPeerConnection): Promise<void> {
	if (pc.iceGatheringState === "complete") return;
	await new Promise<void>((resolve) => {
		const done = () => { window.clearTimeout(timer); pc.removeEventListener("icegatheringstatechange", check); resolve(); };
		const check = () => { if (pc.iceGatheringState === "complete") done(); };
		const timer = window.setTimeout(done, LIVE_WEBRTC_ICE_GATHER_MS);
		pc.addEventListener("icegatheringstatechange", check);
	});
}

export const BUDGET_CLOSING_INSTRUCTIONS =
	"The realtime session budget is almost exhausted. Briefly tell the user that this voice session is ending, finish the current thought, and do not ask a follow-up question.";

export const GOOGLE_SPEECH_RMS_THRESHOLD = 0.012;

export const GOOGLE_ACTIVITY_END_SILENCE_MS = 1_100;

export const PROVIDER_DRAIN_TIMEOUT_MS = 20_000;

export const OUTPUT_DRAIN_PADDING_MS = 350;

export const SHOW_REALTIME_DIAGNOSTIC_DETAILS = process.env.NODE_ENV !== "production";

export function formatDuration(ms: number): string {
	const seconds = Math.floor(ms / 1000);
	const minutes = Math.floor(seconds / 60);
	const remainingSeconds = seconds % 60;
	return `${minutes}:${remainingSeconds.toString().padStart(2, "0")}`;
}

export function formatDiagnosticDetail(value: unknown): string | undefined {
	if (value == null) return undefined;
	if (typeof value === "string") return value;
	try {
		return JSON.stringify(value, null, 2).slice(0, 1200);
	} catch {
		return String(value).slice(0, 1200);
	}
}

export function getErrorMessage(value: unknown, translate: (key: string) => string): string {
	if (value instanceof Error && value.message.trim()) return value.message;
	if (typeof value === "string" && value.trim()) return value.trim();
	return translate("realtimeSessionFailed");
}

export function isMicrophonePermissionError(value: unknown): boolean {
	if (!value || typeof value !== "object") return false;
	const error = value as { name?: unknown; message?: unknown };
	const name = String(error.name ?? "").toLowerCase();
	const message = String(error.message ?? "").toLowerCase();
	return (
		name === "notallowederror" ||
		name === "securityerror" ||
		message.includes("permission denied") ||
		message.includes("permission dismissed") ||
		message.includes("permission has been denied")
	);
}

export function getRealtimeStartupErrorMessage(value: unknown, translate: (key: string) => string): string {
	if (isMicrophonePermissionError(value)) {
		return translate("realtimeMicrophonePermissionBlocked");
	}
	return getErrorMessage(value, translate);
}

export function getSessionErrorMessage(
	payload: unknown,
	status: number,
	translate: (key: string, values?: Record<string, string | number>) => string,
): string {
	if (!payload || typeof payload !== "object") {
		return translate("realtimeSessionRequestFailed", { status });
	}
	const record = payload as Record<string, unknown>;
	for (const field of ["message", "description", "reason", "error"] as const) {
		const value = record[field];
		if (typeof value === "string" && value.trim()) return value.trim();
	}
	const details = record.details;
	if (details && typeof details === "object") {
		try {
			return JSON.stringify(details);
		} catch {
			return translate("realtimeSessionRequestFailed", { status });
		}
	}
	return translate("realtimeSessionRequestFailed", { status });
}

export function describeRealtimeMessage(raw: MessageEvent | string) {
	const data = typeof raw === "string" ? raw : raw.data;
	if (typeof data === "string") {
		return { dataType: "string", preview: data.slice(0, 500) };
	}
	if (data instanceof Blob) {
		return { dataType: "Blob", size: data.size, type: data.type };
	}
	if (data instanceof ArrayBuffer) {
		return { dataType: "ArrayBuffer", byteLength: data.byteLength };
	}
	if (ArrayBuffer.isView(data)) {
		return {
			dataType: data.constructor.name,
			byteLength: data.byteLength,
		};
	}
	return { dataType: typeof data, preview: String(data).slice(0, 500) };
}

export async function parseRealtimeEvent(
	raw: MessageEvent | string,
): Promise<Record<string, unknown> | null> {
	try {
		const rawData = typeof raw === "string" ? raw : raw.data;
		const data =
			typeof rawData === "string"
				? rawData
				: rawData instanceof Blob
					? await rawData.text()
					: rawData instanceof ArrayBuffer
						? new TextDecoder().decode(rawData)
						: ArrayBuffer.isView(rawData)
							? new TextDecoder().decode(rawData)
							: String(rawData);
		const parsed = JSON.parse(data) as unknown;
		return parsed && typeof parsed === "object"
			? (parsed as Record<string, unknown>)
			: null;
	} catch {
		return null;
	}
}

export function summarizeGoogleLiveEvent(event: Record<string, unknown>) {
	const serverContent = getRecordField(event, "serverContent");
	const modelTurn = serverContent ? getRecordField(serverContent, "modelTurn") : null;
	const parts = modelTurn
		? getArrayField<Record<string, unknown>>(modelTurn, "parts")
		: [];
	return {
		keys: Object.keys(event),
		setupComplete: Boolean(event.setupComplete),
		hasServerContent: Boolean(serverContent),
		hasGoAway: Boolean(getRecordField(event, "goAway")),
		hasToolCall: Boolean(getRecordField(event, "toolCall")),
		hasSessionResumptionUpdate: Boolean(
			getRecordField(event, "sessionResumptionUpdate"),
		),
		generationComplete: Boolean(serverContent?.generationComplete),
		turnComplete: Boolean(serverContent?.turnComplete),
		interactionStatus:
			(serverContent && getStringField(serverContent, "interactionStatus")) ||
			getStringField(event, "interactionStatus") ||
			null,
		waitingForInput: Boolean(serverContent?.waitingForInput),
		turnCompleteReason: serverContent?.turnCompleteReason,
		interrupted: Boolean(serverContent?.interrupted),
		hasInputTranscription: Boolean(
			serverContent && getRecordField(serverContent, "inputTranscription"),
		),
		hasOutputTranscription: Boolean(
			serverContent && getRecordField(serverContent, "outputTranscription"),
		),
		partCount: parts.length,
		audioParts: parts.filter((part) => getRecordField(part, "inlineData")).length,
		textParts: parts.filter((part) => getStringField(part, "text")).length,
		hasUsageMetadata: Boolean(getRecordField(event, "usageMetadata")),
		hasServerError: Boolean(getRecordField(event, "error")),
	};
}

export function appendTextLine(
	lines: TranscriptLine[],
	next: Omit<TranscriptLine, "id" | "createdAt"> & { id?: string },
): TranscriptLine[] {
	const id = next.id ?? `${next.role}-${crypto.randomUUID()}`;
	const existingIndex = lines.findIndex((line) => line.id === id);
	if (existingIndex >= 0) {
		return lines.map((line, index) =>
			index === existingIndex
				? {
						...line,
						text: `${line.text}${next.text}`,
						final: next.final ?? line.final,
					}
				: line,
		);
	}
	const { id: _ignoredId, ...line } = next;
	return [...lines, { id, createdAt: new Date().toISOString(), ...line }];
}

export function replaceTextLine(
	lines: TranscriptLine[],
	next: Omit<TranscriptLine, "id" | "createdAt"> & { id: string },
): TranscriptLine[] {
	const existingIndex = lines.findIndex((line) => line.id === next.id);
	if (existingIndex >= 0) {
		return lines.map((line, index) =>
			index === existingIndex ? { ...line, ...next } : line,
		);
	}
	return [...lines, { ...next, createdAt: new Date().toISOString() }];
}

export function getStringField(record: Record<string, unknown>, key: string): string {
	const value = record[key];
	return typeof value === "string" ? value : "";
}

export function getRecordField(
	record: Record<string, unknown>,
	key: string,
): Record<string, unknown> | null {
	const value = record[key];
	return value && typeof value === "object"
		? (value as Record<string, unknown>)
		: null;
}

export function getArrayField<T = unknown>(
	record: Record<string, unknown>,
	key: string,
): T[] {
	const value = record[key];
	return Array.isArray(value) ? (value as T[]) : [];
}
