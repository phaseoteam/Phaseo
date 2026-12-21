import { fetchChatWebApi } from "@/lib/web-api/client";
import { extractGenerationUrls } from "@/lib/chat/roomRequestBuilders";
import { normalizeMediaGenerationStatus } from "@/lib/chat/mediaGenerationStatus";
import { extractAudioFromPayload, extractMusicErrorMessage, extractMusicResourceId, extractMusicStatus } from "@/lib/chat/audioResults";
import { modes } from "./modelTryModes";
import type { FormMode } from "./modelTryInputs";

export type TryResult = {
	raw: Record<string, unknown>;
	requestId: string | null;
	media: string[];
	blob?: Blob;
	job?: string;
};

export function record(value: unknown): Record<string, unknown> {
	return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

export class TryRequestError extends Error {
	constructor(message: string, readonly status: number) { super(message); }
}

async function read(response: Response): Promise<TryResult> {
	const requestId = response.headers.get("x-request-id") ?? response.headers.get("x-phaseo-request-id");
	const type = response.headers.get("content-type") ?? "";
	if (response.ok && /^(audio|video|image)\/|^application\/octet-stream/.test(type)) {
		const blob = await response.blob();
		if (!blob.size) throw new Error("The provider returned empty media.");
		return { requestId, raw: {}, media: [], blob };
	}
	const text = await response.text();
	let value: unknown;
	try { value = JSON.parse(text); } catch { value = { text }; }
	const raw = Array.isArray(value) ? { data: value } : record(value);
	if (!response.ok || raw.error) throw new TryRequestError(String(raw.message || extractMusicErrorMessage(raw) || raw.text || "Request failed (" + response.status + ")"), response.status);
	if (!Object.keys(raw).length || raw.text === "") throw new Error("The provider returned an empty response.");
	return { raw, requestId, media: [] };
}

export async function runTry(mode: FormMode, body: Record<string, unknown>, signal: AbortSignal,
	progress: (message: string, job: string) => void, resume?: string): Promise<TryResult> {
	const [, route] = modes[mode];
	const music = mode === "music.generate";
	const batch = mode === "batch";
	const video = mode === "video.generate";
	const action = music ? "music" : mode === "audio.translations" ? "translation" : mode.split(".")[1];
	const pollPath = (id: string): `/api/chat/${string}` => {
		const key = encodeURIComponent(id);
		if (batch) return `/api/chat/batches/${key}`;
		return music ? `/api/chat/audio?action=music&resourceId=${key}` : `/api/chat/video?resourceId=${key}`;
	};
	const get = async (path: `/api/chat/${string}`) => read(await fetchChatWebApi(path, { signal }));
	const upload = new FormData();
	if (body.file instanceof File) {
		upload.set("file", body.file);
		upload.set("model", String(body.model));
		upload.set("action", action);
	}
	let result = resume ? await get(pollPath(resume)) : await read(await fetchChatWebApi(`/api/chat/${route}`, {
		method: "POST", signal, ...(upload.has("file") ? { body: upload } : {
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({ requestBody: body, ...(route === "audio" ? { action } : {}) }),
		}),
	}));
	const requestId = result.requestId;
	let job = resume;
	for (let attempt = 0; ; attempt++) {
		signal.throwIfAborted();
		const { raw } = result;
		if (result.blob) return result;
		const nested = record(raw.video ?? raw.data);
		const status = music ? extractMusicStatus(raw) : raw.lifecycle_status ?? raw.status ?? raw.state ?? nested.status;
		const state = normalizeMediaGenerationStatus(status);
		if (state === "failed") throw new Error(extractMusicErrorMessage(raw) || "Job " + status);
		if (music || mode === "audio.speech") {
			const audio = extractAudioFromPayload(raw) ?? extractAudioFromPayload({ data: raw.text });
			if (audio && /^(https?:\/\/|data:audio\/|blob:)/i.test(audio)) result.media = [audio];
		} else if (video || route === "image" || route === "image-edit") {
			result.media = extractGenerationUrls(raw);
		}
		if (!video && !music && !batch) {
			if (["image", "image-edit"].includes(route) || mode === "audio.speech") {
				if (!result.media.length) throw new Error("No playable media was returned.");
			}
			return result;
		}
		const id = music ? extractMusicResourceId(raw) : raw.id ?? raw.resource_id ?? raw.video_id ?? nested.id;
		if (!job && typeof id === "string") job = id;
		result.requestId = requestId ?? result.requestId;
		result.job = job;
		// Gateway content URLs require the workspace key. The media element cannot
		// attach it, so retrieve the bytes through the authenticated Chat proxy.
		const protectedVideo = video && result.media.some(src => /^https?:\/\/[^/]+\/v1\/(?:videos|video\/generations)\/[^/]+\/content(?:[?#]|$)/i.test(src));
		if (result.media.length && state !== "pending" && !protectedVideo) return result;
		if (!job) throw new Error("The provider returned no job ID or media.");
		progress(String(status ?? "Processing") + (typeof raw.progress === "number" ? " · " + raw.progress + "%" : ""), job);
		if (state === "completed") {
			if (batch) {
				if (!raw.results_url) return result;
				const output = await get(`${pollPath(job)}?results=1`);
				return { ...result, raw: { ...raw, results: output.raw } };
			}
			if (video) {
				const content = await get(`${pollPath(job)}&content=1`);
				const media = extractGenerationUrls(content.raw);
				if (!content.blob && !media.length) throw new Error("No video content was returned.");
				return { ...result, blob: content.blob, media };
			}
			if (!result.media.length) throw new Error("No audio was returned.");
			return result;
		}
		if (attempt >= 90) throw new Error("Still processing. Check the job again later.");
		await new Promise<void>((resolve, reject) => {
			const abort = () => { clearTimeout(timer); reject(signal.reason); };
			const timer = setTimeout(() => { signal.removeEventListener("abort", abort); resolve(); }, Math.min(10000, 2000 + attempt * 500));
			signal.addEventListener("abort", abort, { once: true });
		});
		const next = await get(pollPath(job));
		next.raw = { ...next.raw, usage: next.raw.usage ?? raw.usage, meta: next.raw.meta ?? raw.meta, provider: next.raw.provider ?? raw.provider };
		result = next;
	}
}
