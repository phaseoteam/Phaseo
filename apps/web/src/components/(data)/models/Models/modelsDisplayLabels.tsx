// Labels, icons and sort order for the /models filters (modalities, endpoints, regions).

import {
	ArrowUpDown,
	BadgeAlert,
	Binary,
	Captions,
	CircleDot,
	Database,
	FileText,
	Headphones,
	Languages,
	Music4,
	Radio,
	Route,
	ScanText,
	TextSelect,
	Speech,
	Type as TypeIcon,
	ImageIcon,
	Video,
	Scale,
} from "lucide-react";
import type { LucideIcon } from "lucide-react";

const ENDPOINT_DISPLAY_ORDER = [
	"responses",
	"chat/completions",
	"messages",
	"completions",
	"embeddings",
	"text/rerank",
	"rerank",
	"moderations",
	"image/generate",
	"image/edit",
	"images/generations",
	"images/edits",
	"audio/speech",
	"audio/transcription",
	"audio/transcriptions",
	"audio/translations",
	"audio/realtime",
	"video/generations",
	"decisions",
	"decisions/make",
] as const;

const ENDPOINT_LABELS: Record<string, string> = {
	responses: "Responses",
	"chat/completions": "Chat Completions",
	messages: "Messages",
	completions: "Completions",
	embeddings: "Embeddings",
	"text/rerank": "Rerank",
	rerank: "Rerank",
	moderations: "Moderations",
	"image/generate": "Image Generation",
	"image/edit": "Image Editing",
	"images/generations": "Image Generation",
	"images/edits": "Image Editing",
	"audio/speech": "Text to Speech",
	"audio/transcription": "Transcription",
	"audio/transcriptions": "Transcription",
	"audio/translations": "Translation",
	"audio/realtime": "Realtime",
	"video/generations": "Video Generation",
	decisions: "Decisions",
	"decision/make": "Decisions",
	"decisions/make": "Decisions",
	systemone: "Decisions",
	"system.one": "Decisions",
	"typed.decisions": "Decisions",
};

const endpointOrder = new Map(
	ENDPOINT_DISPLAY_ORDER.map((value, index) => [value, index] as const),
);

export function toTitleCase(value: string): string {
	const normalized = String(value ?? "")
		.trim()
		.toLowerCase();
	if (
		normalized === "decisions.make" ||
		normalized === "decision.make" ||
		normalized === "systemone" ||
		normalized === "system.one" ||
		normalized === "typed.decisions" ||
		normalized === "decisions"
	) {
		return "Decisions";
	}
	if (normalized === "realtime") return "Realtime";
	if (normalized === "decision") return "Classification";
	if (normalized === "extraction" || normalized === "extraction.extract") return "Extraction";
	if (normalized === "audio_stt") return "Transcription";
	if (normalized === "audio_tts") return "Speech";
	if (normalized === "audio_music") return "Music";
	if (normalized === "documents") return "Documents";
	if (normalized === "translation") return "Translation";
	return value
		.replace(/([a-z0-9])([A-Z])/g, "$1 $2")
		.replace(/[._/-]+/g, " ")
		.trim()
		.split(/\s+/)
		.map((word) =>
			word.length > 0
				? `${word[0].toUpperCase()}${word.slice(1).toLowerCase()}`
				: word,
		)
		.join(" ");
}

export function formatRegionLabel(value: string): string {
	const normalized = String(value ?? "")
		.trim()
		.toLowerCase();
	if (normalized === "us") return "US";
	if (normalized === "eu") return "EU";
	if (normalized === "apac") return "APAC";
	if (normalized === "jp") return "Japan";
	if (normalized === "au") return "Australia";
	return normalized ? normalized.toUpperCase() : value;
}

function normalizeEndpointValue(value: string): string {
	return String(value ?? "")
		.trim()
		.toLowerCase()
		.replace(/[._-]+/g, "/")
		.replace(/\/+/g, "/");
}

export function formatEndpointLabel(value: string): string {
	const normalized = normalizeEndpointValue(value);
	if (ENDPOINT_LABELS[normalized]) return ENDPOINT_LABELS[normalized];
	return normalized
		.split(/[._/-]+/g)
		.filter(Boolean)
		.map((word) => {
			if (word === "api") return "API";
			if (word === "tts") return "TTS";
			if (word === "stt") return "STT";
			return word.charAt(0).toUpperCase() + word.slice(1);
		})
		.join(" ");
}

export function getEndpointSortRank(value: string): number {
	const normalized = normalizeEndpointValue(value);
	const directRank = endpointOrder.get(
		normalized as (typeof ENDPOINT_DISPLAY_ORDER)[number],
	);
	if (directRank !== undefined) return directRank;
	if (normalized.includes("response")) return 0;
	if (normalized.includes("chat")) return 1;
	if (normalized.includes("message")) return 2;
	if (normalized.includes("completion")) return 3;
	if (normalized.includes("embedding")) return 4;
	if (normalized.includes("rerank")) return 5;
	if (normalized.includes("moderation")) return 6;
	if (normalized.includes("image")) return 7;
	if (normalized.includes("speech")) return 8;
	if (normalized.includes("transcription")) return 9;
	if (normalized.includes("translation")) return 10;
	if (normalized.includes("video")) return 11;
	return 99;
}

export function getModalityIcon(modality: string): LucideIcon {
	const normalized = modality.toLowerCase().replace(/[._/-]+/g, " ");

	if (normalized.includes("extract")) return TextSelect;
	if (normalized.includes("decision")) return Scale;
	if (normalized.includes("realtime") || normalized.includes("real time")) {
		return Radio;
	}
	if (
		/\bocr\b/.test(normalized) ||
		/\bpars(e|ing)\b/.test(normalized) ||
		normalized === "documents"
	) {
		return ScanText;
	}
	if (normalized.includes("translat")) return Languages;
	if (normalized.includes("embed")) return Binary;
	if (normalized.includes("rerank") || normalized.includes("re rank")) {
		return ArrowUpDown;
	}
	if (normalized.includes("moderat")) return BadgeAlert;
	if (normalized.includes("image")) return ImageIcon;
	if (normalized.includes("video")) return Video;
	if (normalized.includes("music")) return Music4;
	if (
		normalized.includes("transcri") ||
		normalized.includes("speech to text") ||
		normalized.includes("stt")
	) {
		return Captions;
	}
	if (
		normalized.includes("text to speech") ||
		normalized.includes("audio speech") ||
		normalized.includes("speech synth") ||
		normalized.includes("tts")
	) {
		return Speech;
	}
	if (normalized.includes("audio")) return Headphones;
	if (normalized.includes("file")) return FileText;
	if (normalized.includes("text")) return TypeIcon;
	return CircleDot;
}

export function getEndpointIcon(endpoint: string): LucideIcon {
	const normalized = normalizeEndpointValue(endpoint);
	if (normalized.includes("extract")) return TextSelect;
	if (
		normalized === "decisions" ||
		normalized === "/decisions" ||
		normalized === "decision/make" ||
		normalized === "decisions/make" ||
		normalized === "systemone" ||
		normalized === "system/one" ||
		normalized === "typed/decisions"
	) {
		return Scale;
	}
	if (normalized.includes("embedding")) return Database;
	if (normalized.includes("rerank")) return ArrowUpDown;
	if (normalized.includes("moderation")) return BadgeAlert;
	if (normalized.includes("image")) return ImageIcon;
	if (normalized.includes("video")) return Video;
	if (normalized.includes("speech")) return Speech;
	if (
		normalized.includes("audio") ||
		normalized.includes("transcription") ||
		normalized.includes("translation")
	) {
		return Headphones;
	}
	if (
		normalized.includes("chat") ||
		normalized.includes("message") ||
		normalized.includes("response") ||
		normalized.includes("completion")
	) {
		return TypeIcon;
	}
	return Route;
}
