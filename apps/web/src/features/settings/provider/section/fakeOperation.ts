import { fetchInternalWebApiResponse } from "@/lib/web-api/client";
import { fakeOperations, type FakeOperation } from "../../../../../../api/src/core/fake-provider-operations";
import { readFakeEvents } from "./fakeCompletion";

export { fakeOperations, supportsFakeStream, type FakeOperation } from "../../../../../../api/src/core/fake-provider-operations";

export type Sample = { media?: Blob; text?: string; fileId?: string; chunks?: number };
export class SimulationError extends Error {
	constructor(readonly status: number, code: string) { super(code); }
}

function decode(value: string) {
	return Uint8Array.from(atob(value), ch => ch.charCodeAt(0));
}

async function readAudio(response: Response, first: () => void): Promise<Sample> {
	const reader = response.body!.getReader();
	const parts: ArrayBuffer[] = [];
	while (true) {
		const { value, done } = await reader.read();
		if (done) break;
		if (!parts.length) first();
		parts.push(value.slice().buffer);
	}
	const media = new Blob(parts, { type: "audio/mpeg" });
	if (!media.size || media.size !== Number(response.headers.get("x-sample-bytes"))) throw Error("incomplete");
	return { media, chunks: parts.length };
}

async function readEvents(response: Response, operation: FakeOperation, progress: (s: string) => void): Promise<Sample> {
	const audio: Uint8Array<ArrayBuffer>[] = [];
	let text = "";
	let chunks = 0;
	const terminal = operation === "messages" ? "message_stop" : operation === "responses" ? "response.completed" : "response.done";
	await readFakeEvents(response, data => {
		const event = JSON.parse(data);
		if (event.type === "response.output_audio.delta") audio.push(decode(event.delta));
		else if (event.type === "response.output_audio_transcript.done") text = event.transcript;
		else if (event.type === "response.output_text.delta") text += event.delta;
		else if (event.type === "content_block_delta") text += event.delta.text;
		else return event.type === terminal;
		chunks++;
		progress(text);
		return false;
	});
	if (!chunks || (operation === "audio.realtime" && !audio.length)) throw Error("missing_result");
	return { text, chunks, media: audio.length ? new Blob(audio, { type: "audio/mpeg" }) : undefined };
}

export async function runOperation(
	token: string | null,
	input: { operation: FakeOperation; deployment: string; model: string; stream: boolean; scenario: string; prompt: string },
	signal: AbortSignal,
	progress: (s: string) => void,
	onJob: (percent: number) => void,
): Promise<Sample> {
	const { operation, stream } = input;
	const kind = fakeOperations[operation];
	async function send(body: object, abort?: AbortSignal) {
		const response = await fetchInternalWebApiResponse("/api/internal/fake-provider/simulate", token, {
			method: "POST", signal: abort, body: JSON.stringify(body),
		});
		if (!response.ok) {
			const payload = await response.json().catch(() => null);
			throw new SimulationError(response.status, payload?.error?.message ?? payload?.error ?? "failed");
		}
		return response;
	}
	// Await a job ID even if Cancel was pressed during creation, so the
	// cancellation reaches the worker rather than abandoning a queued job.
	const response = await send(input, kind === "job" ? undefined : signal);
	if (kind === "audio") return readAudio(response, () => progress(""));
	if (kind === "events" && stream) return readEvents(response, operation, progress);
	const data = await response.json();
	if (kind === "image") {
		const bytes = decode(data.data[0].b64_json);
		return { media: new Blob([bytes], { type: "image/webp" }) };
	}
	if (kind === "job") {
		const { id } = data;
		try {
			onJob(0);
			for (let n = 0; n < 40; n++) {
				signal.throwIfAborted();
				await new Promise(resolve => setTimeout(resolve, 450));
				signal.throwIfAborted();
				const poll = await (await send({ id, action: "poll" }, signal)).json();
				onJob(poll.progress);
				if (poll.status === "failed" || poll.status === "cancelled") throw new SimulationError(200, poll.status);
				if (poll.status !== "completed") continue;
				const content = await send({ id, action: "content" }, signal);
				if (operation === "batch") return { text: await content.text() };
				return { media: await content.blob() };
			}
			throw Error("timeout");
		} finally {
			if (signal.aborted) await send({ id, action: "cancel" }).catch(() => {});
		}
	}
	return { text: JSON.stringify(data, null, 2), fileId: operation === "files.upload" ? data.id : undefined };
}
