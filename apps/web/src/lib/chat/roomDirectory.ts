import { CHAT_ROOMS, type ChatRoomConfig, type ChatRoomGroup, type ChatRoomId } from "./rooms";

export const CHAT_ROOM_GROUP_ORDER: ChatRoomGroup[] = ["chat", "creation", "developerTools"];

export const CHAT_ROOM_GROUP_LABEL_KEYS: Record<ChatRoomGroup, string> = {
	chat: "chat",
	creation: "creation",
	developerTools: "developerTools",
};

export const CHAT_ROOM_LABEL_KEYS: Record<ChatRoomId, string> = {
	text: "text",
	fusion: "fusion",
	image: "image",
	video: "video",
	audio: "audio",
	speech: "speech",
	"speech-to-text": "speechToText",
	music: "music",
	realtime: "realtime",
	moderation: "moderation",
	embeddings: "embeddings",
	ocr: "ocr",
	rerank: "rerank",
	decisions: "decisions",
};

export const CHAT_ROOM_DESCRIPTION_KEYS: Record<ChatRoomId, string> = {
	text: "description",
	fusion: "fusionDescription",
	image: "imageStudioDescription",
	video: "videoDescription",
	audio: "audioDescription",
	speech: "speechDescription",
	"speech-to-text": "speechToTextDescription",
	music: "musicDescription",
	realtime: "realtimeDescription",
	moderation: "moderationDescription",
	embeddings: "embeddingsDescription",
	ocr: "newRooms.ocrDescription",
	rerank: "newRooms.rerankDescription",
	decisions: "newRooms.decisionsDescription",
};

export type ChatRoomTextSource = {
	namespace: "chat" | "chatRooms" | "experimentsCouncil" | "chatGaps";
	key: string;
};

export const CHAT_ROOM_EXAMPLE_SOURCES: Record<ChatRoomId, ChatRoomTextSource> = {
	text: { namespace: "chat", key: "promptStarters.learnATopic.prompt" },
	fusion: { namespace: "experimentsCouncil", key: "starterPrompts.compareApproachesPrompt" },
	image: { namespace: "chatRooms", key: "mediaStudio.imageProductShotPrompt" },
	video: { namespace: "chatRooms", key: "mediaStudio.videoProductRevealPrompt" },
	audio: { namespace: "chatRooms", key: "speechNarratePrompt" },
	speech: { namespace: "chatRooms", key: "speechNarratePrompt" },
	"speech-to-text": { namespace: "chatRooms", key: "roomDirectory.examples.speechToText" },
	music: { namespace: "chatRooms", key: "musicAmbientPrompt" },
	realtime: { namespace: "chatRooms", key: "roomDirectory.examples.realtime" },
	moderation: { namespace: "chatRooms", key: "moderationSupportPrompt" },
	embeddings: { namespace: "chatRooms", key: "embeddingComparePrompt" },
	ocr: { namespace: "chatRooms", key: "roomDirectory.examples.ocr" },
	rerank: { namespace: "chatRooms", key: "roomDirectory.examples.rerank" },
	decisions: { namespace: "chatRooms", key: "newMainCopy.outreachPrompt" },
};

export const CHAT_ROOM_PREVIEW_CONTROLS: Record<ChatRoomId, { placeholder: ChatRoomTextSource; action: ChatRoomTextSource }> = {
	text: {
		placeholder: { namespace: "chat", key: "messagePlaceholder" },
		action: { namespace: "chat", key: "send" },
	},
	fusion: {
		placeholder: { namespace: "chat", key: "messagePlaceholder" },
		action: { namespace: "chat", key: "send" },
	},
	image: {
		placeholder: { namespace: "chatRooms", key: "mediaStudio.imagePlaceholder" },
		action: { namespace: "chatRooms", key: "mediaStudio.create" },
	},
	video: {
		placeholder: { namespace: "chatRooms", key: "mediaStudio.videoPlaceholder" },
		action: { namespace: "chatRooms", key: "mediaStudio.create" },
	},
	audio: {
		placeholder: { namespace: "chatRooms", key: "generateSpeech" },
		action: { namespace: "chatRooms", key: "actionSpeech" },
	},
	speech: {
		placeholder: { namespace: "chatRooms", key: "generateSpeech" },
		action: { namespace: "chatRooms", key: "actionSpeech" },
	},
	"speech-to-text": {
		placeholder: { namespace: "chatRooms", key: "uploadAudio" },
		action: { namespace: "chatRooms", key: "actionTranscribe" },
	},
	music: {
		placeholder: { namespace: "chatRooms", key: "generateMusic" },
		action: { namespace: "chatRooms", key: "actionMusic" },
	},
	realtime: {
		placeholder: { namespace: "chatRooms", key: "chooseRealtimeModel" },
		action: { namespace: "chatGaps", key: "startSession" },
	},
	moderation: {
		placeholder: { namespace: "chatRooms", key: "moderateAnything" },
		action: { namespace: "chatRooms", key: "moderate" },
	},
	embeddings: {
		placeholder: { namespace: "chatRooms", key: "embedAnything" },
		action: { namespace: "chatRooms", key: "embed" },
	},
	ocr: {
		placeholder: { namespace: "chatRooms", key: "newMainCopy.imageURL" },
		action: { namespace: "chatRooms", key: "newMainCopy.extract" },
	},
	rerank: {
		placeholder: { namespace: "chatRooms", key: "newMainCopy.queryPlaceholder" },
		action: { namespace: "chatRooms", key: "newMainCopy.rank" },
	},
	decisions: {
		placeholder: { namespace: "chatRooms", key: "newMainCopy.outreachPrompt" },
		action: { namespace: "chatGaps", key: "sendDecision" },
	},
};

export function chatRoomsByGroup(rooms: ChatRoomConfig[] = CHAT_ROOMS): Array<{ group: ChatRoomGroup; rooms: ChatRoomConfig[] }> {
	return CHAT_ROOM_GROUP_ORDER
		.map((group) => ({ group, rooms: rooms.filter((room) => room.group === group) }))
		.filter((entry) => entry.rooms.length > 0);
}

export function isChatRoomActive(pathname: string, route: string): boolean {
	if (route === "/chat") {
		return pathname === "/chat";
	}
	return pathname === route || pathname.startsWith(`${route}/`);
}

export function findChatRoomForPath(pathname: string): ChatRoomConfig {
	return CHAT_ROOMS.find((room) => isChatRoomActive(pathname, room.route)) ?? CHAT_ROOMS[0];
}

export function getChatRoomAvailability(
	room: ChatRoomConfig,
	flags: { realtimeEnabled: boolean; videoEnabled: boolean },
): { disabled: boolean; comingSoon: boolean } {
	const comingSoon =
		(room.id === "video" && !flags.videoEnabled) ||
		(room.id === "realtime" && !flags.realtimeEnabled);
	return { disabled: comingSoon, comingSoon };
}
