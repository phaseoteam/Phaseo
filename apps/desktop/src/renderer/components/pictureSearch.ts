/** Search and grouping for the icon and emoji picker (IconEmojiPicker.tsx), kept apart from React so it is easy to test. */

export type EmojiEntry = { emoji: string; label: string; tags: string; group: number; order: number; skins?: { emoji: string; tone: number }[] };

/** "shopping-cart" → "Shopping cart". */
export const iconLabel = (name: string) => { const words = name.split("-").join(" "); return words.charAt(0).toUpperCase() + words.slice(1); };

const words = (query: string) => query.trim().toLowerCase().split(/[\s-]+/).filter(Boolean);

/**
 * Lucide icons matching every word of the query, by name first (exact, then starting with a word, then containing it) and
 * then by tag ("money" finds coins and wallet). Ties keep alphabetical order.
 */
export function searchIcons(query: string, names: readonly string[], tags: Record<string, string>, limit = 400): string[] {
	const needles = words(query);
	if (!needles.length) return [];
	const scored: { name: string; score: number }[] = [];
	for (const name of names) {
		const parts = name.split("-"), tagWords = (tags[name] ?? "").split(" ");
		let score = 0;
		for (const needle of needles) {
			const best = name === needle ? 100 : parts.some(part => part === needle) ? 70 : parts.some(part => part.startsWith(needle)) ? 50 : name.includes(needle) ? 35
				: tagWords.some(word => word === needle) ? 25 : tagWords.some(word => word.startsWith(needle)) ? 15 : (tags[name] ?? "").includes(needle) ? 8 : 0;
			if (!best) { score = 0; break; }
			score += best;
		}
		if (score) scored.push({ name, score: score - name.length / 100 });
	}
	return scored.sort((a, b) => b.score - a.score || a.name.localeCompare(b.name)).slice(0, limit).map(entry => entry.name);
}

/** Emoji matching every word of the query by name, then by keyword. */
export function searchEmoji(query: string, entries: readonly EmojiEntry[], limit = 400): EmojiEntry[] {
	const needles = words(query);
	if (!needles.length) return [];
	const scored: { entry: EmojiEntry; score: number }[] = [];
	for (const entry of entries) {
		const label = entry.label.toLowerCase(), labelWords = label.split(/[\s:,-]+/), tagWords = entry.tags.split(" ");
		let score = 0;
		for (const needle of needles) {
			const best = label === needle ? 100 : labelWords.some(word => word === needle) ? 70 : labelWords.some(word => word.startsWith(needle)) ? 50 : label.includes(needle) ? 35
				: tagWords.some(word => word === needle) ? 25 : tagWords.some(word => word.startsWith(needle)) ? 15 : 0;
			if (!best) { score = 0; break; }
			score += best;
		}
		if (score) scored.push({ entry, score });
	}
	return scored.sort((a, b) => b.score - a.score || a.entry.order - b.entry.order).slice(0, limit).map(value => value.entry);
}

/** The emoji in a skin tone (1 light to 5 dark), when it has one; 0 is the default yellow. */
export function withTone(entry: EmojiEntry, tone: number) {
	return (tone && entry.skins?.find(skin => skin.tone === tone)?.emoji) || entry.emoji;
}

/**
 * Emojibase's data, trimmed to what the picker needs: no components (skin tones on their own), nothing newer than
 * `maximumVersion` (an emoji the system font can't draw shows as a box), and no flags where the font has none (Windows).
 */
export function emojiEntries(data: readonly { emoji: string; label: string; tags?: string[]; group?: number; order?: number; version: number; skins?: { emoji: string; tone?: number | number[]; version: number }[] }[], options: { maximumVersion: number; flags: boolean }): EmojiEntry[] {
	return data.filter(item => item.group !== undefined && item.group !== 2 && item.version <= options.maximumVersion && (options.flags || item.group !== 9)).map(item => ({
		emoji: item.emoji, label: item.label, tags: (item.tags ?? []).join(" ").toLowerCase(), group: item.group!, order: item.order ?? 0,
		...item.skins?.length ? { skins: item.skins.filter(skin => typeof skin.tone === "number" && skin.version <= options.maximumVersion).map(skin => ({ emoji: skin.emoji, tone: skin.tone as number })) } : {},
	})).sort((a, b) => a.order - b.order);
}

/** Emojibase's groups, by number, as the picker heads them. */
export const emojiGroups: Record<number, string> = { 0: "Smileys and emotion", 1: "People and body", 3: "Animals and nature", 4: "Food and drink", 5: "Travel and places", 6: "Activities", 7: "Objects", 8: "Symbols", 9: "Flags" };

/** Icons to browse before searching, by what an Orbit or a project might be about. Names Lucide lacks are dropped. */
export const iconCategories: { title: string; icons: string[] }[] = [
	{ title: "Work", icons: ["briefcase", "inbox", "mail", "calendar", "calendar-check", "clipboard-list", "list-checks", "file-text", "folder", "notebook-pen", "pen-line", "presentation", "kanban", "target", "flag", "trophy", "lightbulb", "brain"] },
	{ title: "Communication", icons: ["message-circle", "messages-square", "megaphone", "phone", "video", "at-sign", "send", "bell", "rss", "newspaper", "radio", "users", "user-round", "contact", "handshake", "heart-handshake", "smile", "party-popper"] },
	{ title: "Money and data", icons: ["chart-line", "chart-column", "chart-pie", "trending-up", "wallet", "coins", "credit-card", "banknote", "piggy-bank", "receipt", "shopping-cart", "shopping-bag", "store", "tag", "calculator", "database", "table", "scale"] },
	{ title: "Travel and places", icons: ["plane", "car", "train-front", "ship", "bike", "map", "map-pin", "compass", "globe", "earth", "house", "building-2", "hotel", "tent", "mountain", "palmtree", "luggage", "ticket"] },
	{ title: "Health and life", icons: ["heart-pulse", "stethoscope", "pill", "activity", "dumbbell", "apple", "salad", "coffee", "utensils", "baby", "dog", "cat", "paw-print", "leaf", "sprout", "flower-2", "sun", "moon"] },
	{ title: "Tech", icons: ["code-xml", "terminal", "bug", "git-branch", "git-pull-request", "server", "cloud", "cpu", "bot", "shield-check", "lock", "key-round", "wrench", "settings", "rocket", "zap", "smartphone", "monitor"] },
	{ title: "Creative", icons: ["palette", "brush", "pen-tool", "camera", "image", "film", "clapperboard", "music", "headphones", "mic", "book-open", "library", "graduation-cap", "puzzle", "gamepad-2", "dice-5", "gem", "star"] },
	{ title: "Watching and research", icons: ["search", "telescope", "microscope", "flask-conical", "eye", "scan-eye", "radar", "satellite", "binoculars", "glasses", "orbit", "atom", "cloud-sun", "thermometer", "wind", "waves", "hourglass", "alarm-clock"] },
];
