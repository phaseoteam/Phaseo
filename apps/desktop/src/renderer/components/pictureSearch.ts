/**
 * Search and grouping for the icon and emoji picker (IconEmojiPicker.tsx), kept apart from React so it is easy to test.
 * Each icon and emoji carries its search words, split once when the picker loads, so a keystroke only compares strings.
 */

export type IconEntry = { name: string; parts: string[]; tagWords: string[]; tags: string };
export type EmojiEntry = { emoji: string; label: string; group: number; order: number; skins?: { emoji: string; tone: number }[]; search: { label: string; words: string[]; tags: string[] } };

/** "shopping-cart" → "Shopping cart". */
export const iconLabel = (name: string) => { const words = name.split("-").join(" "); return words.charAt(0).toUpperCase() + words.slice(1); };

const words = (query: string) => query.trim().toLowerCase().split(/[\s-]+/).filter(Boolean);

/** The search entries for Lucide icons, from their names and the tags in lucideIcons.json. */
export function iconEntries(names: readonly string[], tags: Record<string, string>): IconEntry[] {
	return names.map(name => ({ name, parts: name.split("-"), tags: tags[name] ?? "", tagWords: (tags[name] ?? "").split(" ").filter(Boolean) }));
}

/** How well one query word matches a name (in parts) and keywords: 0 when it doesn't. */
function score(needle: string, whole: string, parts: string[], tagWords: string[], tags: string) {
	if (whole === needle) return 100;
	if (parts.includes(needle)) return 70;
	if (parts.some(part => part.startsWith(needle))) return 50;
	if (whole.includes(needle)) return 35;
	if (tagWords.includes(needle)) return 25;
	if (tagWords.some(word => word.startsWith(needle))) return 15;
	return tags.includes(needle) ? 8 : 0;
}

/**
 * Lucide icons matching every word of the query, by name first (exact, then a whole word, then starting with one, then
 * containing it) and then by tag ("money" finds coins and wallet). Ties keep alphabetical order.
 */
export function searchIcons(query: string, entries: readonly IconEntry[], limit = 400): string[] {
	const needles = words(query);
	if (!needles.length) return [];
	const scored: { name: string; score: number }[] = [];
	for (const entry of entries) {
		let total = 0;
		for (const needle of needles) { const value = score(needle, entry.name, entry.parts, entry.tagWords, entry.tags); if (!value) { total = 0; break; } total += value; }
		if (total) scored.push({ name: entry.name, score: total - entry.name.length / 100 });
	}
	return scored.sort((a, b) => b.score - a.score || a.name.localeCompare(b.name)).slice(0, limit).map(entry => entry.name);
}

/** Emoji matching every word of the query by name, then by keyword. */
export function searchEmoji(query: string, entries: readonly EmojiEntry[], limit = 400): EmojiEntry[] {
	const needles = words(query);
	if (!needles.length) return [];
	const scored: { entry: EmojiEntry; score: number }[] = [];
	for (const entry of entries) {
		const { label, words: labelWords, tags } = entry.search;
		let total = 0;
		for (const needle of needles) { const value = score(needle, label, labelWords, tags, ""); if (!value) { total = 0; break; } total += value; }
		if (total) scored.push({ entry, score: total });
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
	return data.filter(item => item.group !== undefined && item.group !== 2 && item.version <= options.maximumVersion && (options.flags || item.group !== 9)).map(item => {
		const label = item.label.toLowerCase();
		return {
			emoji: item.emoji, label: item.label, group: item.group!, order: item.order ?? 0,
			search: { label, words: label.split(/[\s:,-]+/).filter(Boolean), tags: (item.tags ?? []).map(tag => tag.toLowerCase()) },
			...item.skins?.length ? { skins: item.skins.filter(skin => typeof skin.tone === "number" && skin.version <= options.maximumVersion).map(skin => ({ emoji: skin.emoji, tone: skin.tone as number })) } : {},
		};
	}).sort((a, b) => a.order - b.order);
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
