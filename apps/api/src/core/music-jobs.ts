// Purpose: Track async music generation jobs for ownership + status polling.
// Why: /music/generate returns task IDs that must be retrieved by owning teams.
// How: Persist metadata in the async-operations DB table under kind=music.

import { getAsyncOperation, upsertAsyncOperation } from "@core/async-operations";

export type MusicJobMeta = {
	provider: string;
	model?: string | null;
	duration?: number | null;
	format?: string | null;
	status?: "queued" | "in_progress" | "completed" | "failed" | string | null;
	nativeResponseId?: string | null;
	audioBase64?: string | null;
	audioMimeType?: string | null;
	result?: unknown;
	rawResponse?: unknown;
	output?: Array<{
		index?: number;
		id?: string | null;
		audio_url?: string | null;
		audio_base64?: string | null;
		stream_audio_url?: string | null;
		image_url?: string | null;
		title?: string | null;
		tags?: string | null;
		duration?: number | null;
	}> | null;
	createdAt?: number;
};

function parseMusicJobMeta(value: unknown): MusicJobMeta | null {
	if (!value || typeof value !== "object" || Array.isArray(value)) return null;
	const source = value as Record<string, unknown>;
	const provider = typeof source.provider === "string" ? source.provider.trim() : "";
	if (!provider) return null;
	const out: MusicJobMeta = { provider };
	if (typeof source.model === "string") out.model = source.model;
	if (typeof source.duration === "number") out.duration = source.duration;
	if (typeof source.format === "string") out.format = source.format;
	if (typeof source.status === "string") out.status = source.status;
	if (typeof source.nativeResponseId === "string") out.nativeResponseId = source.nativeResponseId;
	if (typeof source.audioBase64 === "string") out.audioBase64 = source.audioBase64;
	if (typeof source.audioMimeType === "string") out.audioMimeType = source.audioMimeType;
	if ("result" in source) out.result = source.result;
	if ("rawResponse" in source) out.rawResponse = source.rawResponse;
	if (Array.isArray(source.output)) out.output = source.output as MusicJobMeta["output"];
	if (typeof source.createdAt === "number") out.createdAt = source.createdAt;
	return out;
}

function mergeDbMusicMeta(record: Awaited<ReturnType<typeof getAsyncOperation>>): MusicJobMeta | null {
	if (!record) return null;
	const meta = {
		...(record.meta ?? {}),
		...(record.provider ? { provider: record.provider } : {}),
		...(record.model ? { model: record.model } : {}),
		...(record.status ? { status: record.status } : {}),
		...(record.nativeId ? { nativeResponseId: record.nativeId } : {}),
	};
	return parseMusicJobMeta(meta);
}

export async function saveMusicJobMeta(
	workspaceId: string,
	musicId: string,
	meta: MusicJobMeta,
	_ttlSeconds?: number,
): Promise<void> {
	if (!workspaceId || !musicId) return;
	const payload = { ...meta, createdAt: meta.createdAt ?? Date.now() };
	await upsertAsyncOperation({
		workspaceId,
		kind: "music",
		internalId: musicId,
		nativeId: payload.nativeResponseId ?? musicId,
		provider: payload.provider,
		model: payload.model ?? null,
		status: payload.status ?? null,
		meta: payload as unknown as Record<string, unknown>,
	});
}

export async function getMusicJobMeta(workspaceId: string, musicId: string): Promise<MusicJobMeta | null> {
	if (!workspaceId || !musicId) return null;
	const dbRecord = await getAsyncOperation(workspaceId, "music", musicId);
	return mergeDbMusicMeta(dbRecord);
}
