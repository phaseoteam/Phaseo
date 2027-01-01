import type { Endpoint } from "./types";

// Private simulation capabilities only. Never use these to advertise or rank a provider.
export const fakeOperations = {
	"chat.completions": "chat",
	completions: "chat",
	"images.generations": "image",
	"images.edits": "image",
	"audio.speech": "audio",
	"audio.transcription": "json",
	"audio.translations": "json",
	"audio.realtime": "events",
	"video.generation": "job",
	"music.generate": "job",
	"3d.generate": "job",
	responses: "events",
	messages: "events",
	embeddings: "json",
	moderations: "json",
	rerank: "json",
	decisions: "json",
	extractions: "json",
	ocr: "json",
	parse: "json",
	batch: "job",
	"files.upload": "json",
	"files.list": "json",
	"files.retrieve": "json",
} as const satisfies Record<Endpoint, string>;

export const speechText = "Hello! This is a simulated audio response.";

export type FakeOperation = keyof typeof fakeOperations;

export function supportsFakeStream(op: FakeOperation) {
	return ["chat", "events", "audio"].includes(fakeOperations[op]);
}

export type ChatSample = {
	model: string;
	operation: string;
	stream: boolean;
	status: number;
	started: number;
	durationMs: number;
	firstMs: number | null;
	outputTokens: number;
	cancelled: boolean;
};
