import { extractGenerationUrls } from "@/lib/chat/roomRequestBuilders";

function extractInlineAudioDataUrl(payload: unknown): string | undefined {
	if (!payload || typeof payload !== "object") return undefined;
	const audio = (payload as Record<string, any>).audio;
	if (!audio || typeof audio !== "object") return undefined;
	const data = typeof audio.data === "string" ? audio.data.trim() : "";
	if (!data) return undefined;
	if (data.startsWith("data:")) return data;
	const mimeType =
		typeof (payload as Record<string, any>).mime_type === "string"
			? String((payload as Record<string, any>).mime_type).trim()
			: "audio/mpeg";
	return `data:${mimeType || "audio/mpeg"};base64,${data}`;
}

function normalizeAudioMimeType(mimeType: string | undefined): string {
	const value = (mimeType ?? "").trim().toLowerCase();
	if (!value) return "audio/mpeg";
	if (value.includes("/")) return value;
	if (value === "mp3") return "audio/mpeg";
	if (value === "wav") return "audio/wav";
	if (value === "pcm") return "audio/wav";
	if (value === "opus") return "audio/opus";
	return "audio/mpeg";
}

export function isLikelyBase64(value: string): boolean {
	if (!value || value.length < 32) return false;
	const compact = value.replace(/\s+/g, "");
	return compact.length % 4 === 0 && /^[A-Za-z0-9+/]+=*$/.test(compact);
}

export function isLikelyHexEncodedAudio(value: string): boolean {
	if (!value || value.length < 64) return false;
	const compact = value.replace(/\s+/g, "");
	return compact.length % 2 === 0 && /^[0-9a-fA-F]+$/.test(compact);
}

export function hexToBase64(value: string): string | null {
	const compact = value.replace(/\s+/g, "");
	if (!isLikelyHexEncodedAudio(compact)) return null;
	try {
		const bytes = new Uint8Array(compact.length / 2);
		for (let i = 0; i < compact.length; i += 2) {
			bytes[i / 2] = Number.parseInt(compact.slice(i, i + 2), 16);
		}
		let binary = "";
		for (const byte of bytes) {
			binary += String.fromCharCode(byte);
		}
		return btoa(binary);
	} catch {
		return null;
	}
}

function coerceAudioStringToSource(value: string, mimeType: string): string | undefined {
	const trimmed = value.trim();
	if (!trimmed) return undefined;
	if (trimmed.startsWith("data:audio/")) return trimmed;
	if (/^(https?:)?\/\//i.test(trimmed) || trimmed.startsWith("/") || trimmed.startsWith("blob:")) {
		return trimmed;
	}
	if (isLikelyHexEncodedAudio(trimmed)) {
		const base64 = hexToBase64(trimmed);
		if (base64) return `data:${mimeType};base64,${base64}`;
		return undefined;
	}
	if (isLikelyBase64(trimmed)) {
		return `data:${mimeType};base64,${trimmed.replace(/\s+/g, "")}`;
	}
	return undefined;
}

export function extractAudioFromPayload(payload: unknown): string | undefined {
	const asRecord =
		payload && typeof payload === "object"
			? (payload as Record<string, unknown>)
			: null;
	if (!asRecord) return undefined;

	const directInline = extractInlineAudioDataUrl(payload);
	if (directInline) return directInline;

	const mimeType = normalizeAudioMimeType(
		typeof asRecord.mime_type === "string"
			? asRecord.mime_type
			: typeof asRecord.format === "string"
				? asRecord.format
				: undefined,
	);
	const directAudioUrl =
		typeof asRecord.audio_url === "string"
			? asRecord.audio_url.trim()
			: typeof asRecord.url === "string"
				? asRecord.url.trim()
				: "";
	if (directAudioUrl) return directAudioUrl;
	const directData =
		typeof asRecord.data === "string" ? asRecord.data.trim() : "";
	if (directData) {
		const coerced = coerceAudioStringToSource(directData, mimeType);
		if (coerced) return coerced;
	}
	const directAudioBase64 =
		typeof asRecord.audio_base64 === "string"
			? asRecord.audio_base64.trim()
			: typeof asRecord.audio_b64 === "string"
				? asRecord.audio_b64.trim()
				: typeof asRecord.audio_data === "string"
					? asRecord.audio_data.trim()
					: typeof asRecord.b64_json === "string"
						? asRecord.b64_json.trim()
						: "";
	if (directAudioBase64) {
		const coerced = coerceAudioStringToSource(directAudioBase64, mimeType);
		if (coerced) return coerced;
	}
	const directAudio =
		typeof asRecord.audio === "string" ? asRecord.audio.trim() : "";
	if (directAudio) {
		const coerced = coerceAudioStringToSource(directAudio, mimeType);
		if (coerced) return coerced;
	}

	const chooseFromObject = (value: unknown): string | undefined => {
		if (!value || typeof value !== "object") return undefined;
		const record = value as Record<string, unknown>;
		const url =
			typeof record.url === "string"
				? record.url.trim()
				: typeof record.audio_url === "string"
					? record.audio_url.trim()
					: typeof record.content_url === "string"
						? record.content_url.trim()
						: typeof record.href === "string"
							? record.href.trim()
						: "";
		if (url) return url;
		const data =
			typeof record.data === "string"
				? record.data.trim()
				: typeof record.audio === "string"
					? record.audio.trim()
					: typeof record.audio_data === "string"
						? record.audio_data.trim()
						: typeof record.audio_b64 === "string"
							? record.audio_b64.trim()
							: typeof record.audio_base64 === "string"
								? record.audio_base64.trim()
				: typeof record.b64_json === "string"
					? record.b64_json.trim()
					: "";
		if (data) {
			const nodeMime = normalizeAudioMimeType(
				typeof record.mime_type === "string"
					? record.mime_type
					: typeof record.format === "string"
						? record.format
						: mimeType,
			);
			const coerced = coerceAudioStringToSource(data, nodeMime);
			if (coerced) return coerced;
		}
		const nestedFile = chooseFromObject(record.file);
		if (nestedFile) return nestedFile;
		const nestedAudio = chooseFromObject(record.audio);
		if (nestedAudio) return nestedAudio;
		return undefined;
	};

	const topLevelArrays = [asRecord.data, asRecord.output, asRecord.choices];
	for (const node of topLevelArrays) {
		if (!Array.isArray(node)) continue;
		for (const entry of node) {
			const direct = chooseFromObject(entry);
			if (direct) return direct;
			if (!entry || typeof entry !== "object") continue;
			const nested = entry as Record<string, unknown>;
			const nestedAudio = chooseFromObject(nested.audio ?? nested.message ?? nested.delta);
			if (nestedAudio) return nestedAudio;
			if (Array.isArray(nested.content)) {
				for (const contentNode of nested.content) {
					const fromContent = chooseFromObject(contentNode);
					if (fromContent) return fromContent;
				}
			}
		}
	}

	const resultRecord =
		asRecord.result && typeof asRecord.result === "object"
			? (asRecord.result as Record<string, unknown>)
			: null;
	const resultDirect = chooseFromObject(resultRecord);
	if (resultDirect) return resultDirect;
	const nestedArrays = [resultRecord?.output, resultRecord?.data];
	for (const node of nestedArrays) {
		if (node && typeof node === "object" && !Array.isArray(node)) {
			const direct = chooseFromObject(node);
			if (direct) return direct;
		}
		if (!Array.isArray(node)) continue;
		for (const entry of node) {
			const direct = chooseFromObject(entry);
			if (direct) return direct;
		}
	}

	const url = extractGenerationUrls(asRecord)[0];
	return typeof url === "string" && url.trim() ? url.trim() : undefined;
}

function normalizeMusicStatus(value: unknown): "queued" | "in_progress" | "completed" | "failed" | null {
	if (typeof value === "number" && Number.isFinite(value)) {
		if (value >= 2) return "completed";
		if (value === 1) return "in_progress";
		if (value <= -1) return "failed";
		return "queued";
	}
	const status = String(value ?? "").trim().toLowerCase();
	if (!status) return null;
	if (
		status === "completed" ||
		status === "success" ||
		status === "succeeded" ||
		status === "finished" ||
		status === "done"
	) {
		return "completed";
	}
	if (
		status === "failed" ||
		status === "error" ||
		status === "cancelled" ||
		status === "canceled"
	) {
		return "failed";
	}
	if (
		status === "in_progress" ||
		status === "running" ||
		status === "processing" ||
		status === "pending"
	) {
		return "in_progress";
	}
	if (status === "queued") return "queued";
	return null;
}

export function extractMusicStatus(payload: unknown): "queued" | "in_progress" | "completed" | "failed" | null {
	if (!payload || typeof payload !== "object") return null;
	const record = payload as Record<string, unknown>;
	const result =
		record.result && typeof record.result === "object"
			? (record.result as Record<string, unknown>)
			: null;
	return (
		normalizeMusicStatus(record.status) ??
		normalizeMusicStatus(record.task_status) ??
		normalizeMusicStatus(record.taskStatus) ??
		normalizeMusicStatus(result?.status) ??
		normalizeMusicStatus(result?.task_status) ??
		normalizeMusicStatus(
			result?.data && typeof result.data === "object"
				? (result.data as Record<string, unknown>).status
				: undefined,
		) ??
		null
	);
}

export function extractMusicResourceId(payload: unknown): string | null {
	if (!payload || typeof payload !== "object") return null;
	const record = payload as Record<string, unknown>;
	const candidates = [
		record.nativeId,
		record.native_id,
		record.nativeResponseId,
		record.native_response_id,
		record.musicId,
		record.music_id,
		record.id,
	];
	for (const value of candidates) {
		if (typeof value !== "string") continue;
		const trimmed = value.trim();
		if (trimmed) return trimmed;
	}
	return null;
}

export function extractMusicErrorMessage(payload: unknown): string | null {
	if (!payload || typeof payload !== "object") return null;
	const record = payload as Record<string, unknown>;
	if (typeof record.error === "string" && record.error.trim()) return record.error.trim();
	if (
		record.error &&
		typeof record.error === "object" &&
		typeof (record.error as Record<string, unknown>).message === "string"
	) {
		const message = String((record.error as Record<string, unknown>).message).trim();
		if (message) return message;
	}
	if (typeof record.message === "string" && record.message.trim()) return record.message.trim();
	if (typeof record.detail === "string" && record.detail.trim()) return record.detail.trim();
	return null;
}
