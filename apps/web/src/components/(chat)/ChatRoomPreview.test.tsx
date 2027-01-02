import { describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import common from "../../../messages/en-GB/common.json";
import product from "../../../messages/en-GB/product.json";
import settingsUi from "../../../messages/en-GB/settings-ui.json";
import { CHAT_ROOMS } from "@/lib/chat/rooms";
import { CHAT_ROOM_LABEL_KEYS } from "@/lib/chat/roomDirectory";
import { ChatRoomPreview } from "./ChatRoomPreview";

const catalogs: Record<string, Record<string, unknown>> = {
	"Common.ui": common.ui as Record<string, unknown>,
	"Product.chat": product.chat as Record<string, unknown>,
	"Product.chatRooms": product.chatRooms as Record<string, unknown>,
	"Product.chatRooms.aiElements": product.chatRooms.aiElements as Record<string, unknown>,
	"Product.experimentsCouncil": product.experimentsCouncil as Record<string, unknown>,
	"SettingsUI.chatGaps": settingsUi.chatGaps as Record<string, unknown>,
};

vi.mock("@/i18n/react", () => ({
	useTranslations: (namespace: string) => (key: string, values?: Record<string, string>) => {
		const message = key.split(".").reduce<unknown>((value, part) => (value as Record<string, unknown> | undefined)?.[part], catalogs[namespace]);
		if (typeof message !== "string") throw new Error(`Missing test message ${namespace}.${key}`);
		return message.replace(/\{(\w+)\}/g, (_match, name: string) => values?.[name] ?? name);
	},
}));
vi.mock("@/i18n/navigation", () => ({
	Link: ({ href, children, ...rest }: { href: string; children: React.ReactNode } & React.AnchorHTMLAttributes<HTMLAnchorElement>) => (
		<a href={href} {...rest}>{children}</a>
	),
}));

function render(pathname: string, options: { realtimeEnabled?: boolean; videoEnabled?: boolean; failed?: boolean } = {}) {
	return renderToStaticMarkup(
		<ChatRoomPreview
			pathname={pathname}
			realtimeEnabled={options.realtimeEnabled ?? true}
			videoEnabled={options.videoEnabled ?? true}
			failed={options.failed ?? false}
			retry={() => {}}
		/>,
	);
}

describe("ChatRoomPreview", () => {
	it.each(CHAT_ROOMS.map((room) => [room.route, room] as const))("renders useful public content for %s", (route, room) => {
		const markup = render(route);
		const label = (common.ui.chatRooms as Record<string, string>)[CHAT_ROOM_LABEL_KEYS[room.id]];
		const expectedHeading = room.id === "text"
			? product.chatRooms.roomDirectory.rooms.text.heading
			: room.id === "realtime"
				? product.chatRooms.chooseRealtimeModel
				: label;
		expect(markup).toContain(label);
		expect(/<h1[^>]*>(.*?)<\/h1>/.exec(markup)?.[1]).toBe(expectedHeading);
		expect(markup).not.toContain("private history");
		for (const target of CHAT_ROOMS) {
			expect(markup).toContain(`href="${target.route}"`);
		}
		expect(render(route)).toBe(markup);
	});

	it("matches the real room empty-state content to reduce hydration flicker", () => {
		const chat = render("/chat");
		expect(chat).toContain("Chat with any model");
		expect(chat).toContain("Plan my day");
		expect(chat).toContain("Ask anything");

		const image = render("/chat/image");
		expect(image).toContain("What would you like to bring to life?");
		expect(image).toContain("Design a product shot");
		expect(image).toContain("Generate an image of anything");

		const ocr = render("/chat/ocr");
		expect(ocr).toContain("Extract text from an image.");
		expect(ocr).toContain("Paste an image URL or upload a screenshot to extract its text.");
		expect(ocr).toContain("Extract text");

		const rerank = render("/chat/rerank");
		expect(rerank).toContain("Rank documents by relevance to your query.");
		expect(rerank).toContain("Query: best noise-cancelling headphones under $200.");
		expect(rerank).toContain("Rank documents");
	});

	it("shows grouped room navigation with descriptions", () => {
		const markup = render("/chat/ocr");
		expect(markup).toContain("Chat");
		expect(markup).toContain("Creation");
		expect(markup).toContain("Developer tools");
		expect(markup).toContain("Extract text from images.");
		expect(markup).toContain("Prompt-first image generation workspace with gallery history.");
	});

	it("marks flagged rooms as coming soon instead of linking them", () => {
		const markup = render("/chat", { realtimeEnabled: false, videoEnabled: false });
		expect(markup).toContain("Coming soon");
		expect(markup).not.toContain('href="/chat/video"');
		expect(markup).not.toContain('href="/chat/realtime"');
	});

	it("shows a retry action when local history fails to load", () => {
		const markup = render("/chat", { failed: true });
		expect(markup).toContain("Local chat history could not be loaded.");
		expect(markup).toContain("Retry");
		expect(markup).toContain("Chat with any model");
	});
});
