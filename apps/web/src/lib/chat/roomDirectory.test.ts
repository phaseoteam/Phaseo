import { describe, expect, it } from "vitest";
import { CHAT_ROOMS } from "@/lib/chat/rooms";
import {
	CHAT_ROOM_DESCRIPTION_KEYS,
	CHAT_ROOM_EXAMPLE_SOURCES,
	CHAT_ROOM_GROUP_LABEL_KEYS,
	CHAT_ROOM_LABEL_KEYS,
	CHAT_ROOM_PREVIEW_CONTROLS,
	chatRoomsByGroup,
	findChatRoomForPath,
	getChatRoomAvailability,
	isChatRoomActive,
} from "@/lib/chat/roomDirectory";

describe("chat room directory", () => {
	it("groups every room once in Chat, Creation and Developer tools", () => {
		const groups = chatRoomsByGroup();
		expect(groups.map((entry) => entry.group)).toEqual(["chat", "creation", "developerTools"]);
		expect(groups.map((entry) => entry.rooms.map((room) => room.id))).toEqual([
			["text", "fusion"],
			["image", "video", "speech", "speech-to-text", "music", "realtime"],
			["moderation", "embeddings", "ocr", "rerank", "decisions"],
		]);
		expect(groups.flatMap((entry) => entry.rooms)).toHaveLength(CHAT_ROOMS.length);
		expect(new Set(groups.flatMap((entry) => entry.rooms).map((room) => room.id)).size).toBe(CHAT_ROOMS.length);
	});

	it("has presentation copy and preview controls for every room", () => {
		for (const room of CHAT_ROOMS) {
			expect(CHAT_ROOM_LABEL_KEYS[room.id]).toBeTruthy();
			expect(CHAT_ROOM_DESCRIPTION_KEYS[room.id]).toBeTruthy();
			expect(CHAT_ROOM_EXAMPLE_SOURCES[room.id].key).toBeTruthy();
			expect(CHAT_ROOM_PREVIEW_CONTROLS[room.id].placeholder.key).toBeTruthy();
			expect(CHAT_ROOM_PREVIEW_CONTROLS[room.id].action.key).toBeTruthy();
			expect(Object.keys(CHAT_ROOM_GROUP_LABEL_KEYS)).toContain(room.group);
		}
	});

	it("matches routes and resolves the active room", () => {
		expect(isChatRoomActive("/chat", "/chat")).toBe(true);
		expect(isChatRoomActive("/chat/image", "/chat")).toBe(false);
		expect(isChatRoomActive("/chat/fusion/123", "/chat/fusion")).toBe(true);
		expect(findChatRoomForPath("/chat/ocr").id).toBe("ocr");
		expect(findChatRoomForPath("/chat/unknown").id).toBe("text");
	});

	it("honours video and realtime feature flags", () => {
		const video = CHAT_ROOMS.find((room) => room.id === "video")!;
		const realtime = CHAT_ROOMS.find((room) => room.id === "realtime")!;
		const image = CHAT_ROOMS.find((room) => room.id === "image")!;
		expect(getChatRoomAvailability(video, { videoEnabled: false, realtimeEnabled: true })).toEqual({ disabled: true, comingSoon: true });
		expect(getChatRoomAvailability(realtime, { videoEnabled: true, realtimeEnabled: false })).toEqual({ disabled: true, comingSoon: true });
		expect(getChatRoomAvailability(image, { videoEnabled: false, realtimeEnabled: false })).toEqual({ disabled: false, comingSoon: false });
	});
});
