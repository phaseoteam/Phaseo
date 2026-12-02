import { describe, expect, it } from "vitest";
import { emojiEntries, iconEntries, iconLabel, searchEmoji, searchIcons, withTone } from "./pictureSearch";

const names = ["wallet", "coins", "mail", "mail-open", "mailbox", "shopping-cart", "cart", "rocket"];
const tagsByName: Record<string, string> = { wallet: "money finance pocket", coins: "money cash finance", mail: "email message letter", "mail-open": "email message read", mailbox: "post letter", "shopping-cart": "trolley buy", rocket: "launch space" };
const index = iconEntries(names, tagsByName);

describe("picture search", () => {
	it("finds icons by name first, then by tag, and needs every word", () => {
		expect(searchIcons("mail", index)).toEqual(["mail", "mail-open", "mailbox"]);
		expect(searchIcons("money", index)).toEqual(["coins", "wallet"]);
		expect(searchIcons("cart", index).slice(0, 2)).toEqual(["cart", "shopping-cart"]);
		expect(searchIcons("mail read", index)).toEqual(["mail-open"]);
		expect(searchIcons("  ", index)).toEqual([]);
		expect(iconLabel("shopping-cart")).toBe("Shopping cart");
	});

	it("finds emoji by name and keyword, in skin tones, leaving out what the font can't draw", () => {
		const data = [
			{ emoji: "👋", label: "waving hand", tags: ["hello", "bye"], group: 1, order: 2, version: 0.6, skins: [{ emoji: "👋🏻", tone: 1, version: 1 }, { emoji: "👋🏿", tone: 5, version: 1 }] },
			{ emoji: "📬", label: "open mailbox with raised flag", tags: ["mail", "post"], group: 7, order: 3, version: 0.7 },
			{ emoji: "🏻", label: "light skin tone", group: 2, order: 1, version: 1 },
			{ emoji: "🇬🇧", label: "flag: United Kingdom", group: 9, order: 4, version: 2 },
			{ emoji: "🫩", label: "face with bags under eyes", group: 0, order: 0, version: 16 },
		];
		const windows = emojiEntries(data, { maximumVersion: 15, flags: false });
		expect(windows.map(entry => entry.emoji)).toEqual(["👋", "📬"]);
		expect(emojiEntries(data, { maximumVersion: 16, flags: true }).map(entry => entry.emoji)).toEqual(["🫩", "👋", "📬", "🇬🇧"]);
		expect(searchEmoji("mail", windows).map(entry => entry.emoji)).toEqual(["📬"]);
		expect(searchEmoji("hello", windows).map(entry => entry.emoji)).toEqual(["👋"]);
		expect(withTone(windows[0], 5)).toBe("👋🏿");
		expect(withTone(windows[1], 5)).toBe("📬");
	});
});
