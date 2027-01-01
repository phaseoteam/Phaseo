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
		expect(markup).toContain(label);
		expect(markup).toContain("Example");
		expect(markup).not.toContain("private history");
		for (const target of CHAT_ROOMS) {
			expect(markup).toContain(`href="${target.route}"`);
		}
		expect(render(route)).toBe(markup);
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
