/** Read aloud: a reply's Markdown as the plain prose a voice reads, and that prose in sentence-sized pieces. */

const alertNames: Record<string, string> = { NOTE: "Note", TIP: "Tip", IMPORTANT: "Important", WARNING: "Warning", CAUTION: "Caution" };
const ends = /[.!?…:;]$/;
const sentence = (line: string) => line && !ends.test(line) ? `${line}.` : line;

/** A reply's text as a voice should read it: no Markdown marks, a short mention for each code block, links as their words. */
export function readAloudText(markdown: string): string {
	const lines: string[] = [];
	let fenced = false;
	for (const raw of markdown.replace(/\r\n?/g, "\n").split("\n")) {
		const fence = /^\s*(```|~~~)/.test(raw);
		if (fenced) { if (fence) fenced = false; continue; }
		if (fence) { fenced = true; lines.push("", "Code block.", ""); continue; }
		let line = raw.trim();
		// Quotes and alerts.
		while (line.startsWith(">")) line = line.slice(1).trim();
		const alert = /^\[!(NOTE|TIP|IMPORTANT|WARNING|CAUTION)\]$/i.exec(line);
		if (alert) { lines.push(`${alertNames[alert[1].toUpperCase()]}.`); continue; }
		// Rules and a table's separator row.
		if (/^\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?$/.test(line) && line.includes("|")) continue;
		if (/^([-*_]\s*){3,}$/.test(line)) { lines.push(""); continue; }
		let marked = false;
		const heading = /^#{1,6}\s+(.*)$/.exec(line);
		if (heading) { line = heading[1].replace(/\s#+$/, ""); marked = true; }
		const item = /^(?:[-*+]|\d+[.)])\s+(?:\[[ xX]\]\s+)?(.*)$/.exec(line);
		if (item) { line = item[1]; marked = true; }
		if (/^\|.*\|$/.test(line)) { line = line.slice(1, -1).split("|").map(cell => cell.trim()).filter(Boolean).join(", "); marked = true; }
		line = inline(line);
		lines.push(marked ? sentence(line) : line);
	}
	return lines.join("\n").replace(/\n{3,}/g, "\n\n").trim();
}

function inline(text: string) {
	return text
		.replace(/!\[([^\]]*)\]\([^)]*\)/g, (_match, alt: string) => alt.trim() ? `Image: ${sentence(alt.trim())}` : "Image.")
		.replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
		.replace(/<https?:\/\/[^>\s]+>/g, "a link")
		.replace(/https?:\/\/[^\s)>\]]+/g, "a link")
		.replace(/<\/?[a-z][^>]*>/gi, " ")
		.replace(/`([^`]+)`/g, "$1")
		.replace(/(\*\*|__)(.+?)\1/g, "$2")
		.replace(/(^|[^\w*])[*_]([^*_\s][^*_]*?)[*_](?=[^\w*]|$)/g, "$1$2")
		.replace(/~~(.+?)~~/g, "$1")
		.replace(/\$\$?([^$]+)\$\$?/g, "$1")
		.replace(/\\([\\`*_{}[\]()#+\-.!|])/g, "$1")
		.replace(/[ \t]{2,}/g, " ")
		.trim();
}

export type SpeechChunk = { text: string; start: number };
/** Words that end in a full stop without ending the sentence. */
const abbreviations = new Set(["e.g.", "i.e.", "vs.", "mr.", "mrs.", "ms.", "dr.", "st.", "approx.", "no.", "fig."]);
/** Voices stall or cut off on very long utterances, so a long sentence is read in parts. */
const longest = 240;

/** The text in sentences, each with where it starts in the text, so the one being read can be found again. */
export function speechChunks(text: string): SpeechChunk[] {
	const chunks: SpeechChunk[] = [];
	const push = (from: number, to: number) => {
		const piece = text.slice(from, to), lead = piece.length - piece.trimStart().length, body = piece.trim();
		if (body) for (const part of splitLong(body)) chunks.push({ text: part.text, start: from + lead + part.start });
	};
	let start = 0;
	for (let index = 0; index < text.length; index++) {
		const char = text[index];
		if (char === "\n") { push(start, index); start = index + 1; continue; }
		// Full-width marks (Chinese, Japanese) end a sentence without a space after them.
		const fullWidth = "。！？．".includes(char);
		if (!fullWidth && !".!?…".includes(char)) continue;
		let end = index + 1;
		while (end < text.length && "\"')”’]」』）】".includes(text[end])) end++;
		if (!fullWidth && end < text.length && !/\s/.test(text[end])) continue;
		const word = /(\S+)$/.exec(text.slice(start, index + 1))?.[1].toLowerCase() ?? "";
		if (abbreviations.has(word)) continue;
		push(start, end);
		start = end; index = end - 1;
	}
	push(start, text.length);
	return chunks;
}

function splitLong(text: string): SpeechChunk[] {
	const parts: SpeechChunk[] = [];
	let offset = 0;
	while (text.length - offset > longest) {
		const window = text.slice(offset, offset + longest);
		const comma = window.lastIndexOf(", "), space = window.lastIndexOf(" ");
		const cut = comma > longest / 2 ? comma + 1 : space > longest / 2 ? space : longest;
		parts.push({ text: window.slice(0, cut).trim(), start: offset });
		offset += cut;
		while (offset < text.length && text[offset] === " ") offset++;
	}
	if (offset < text.length) parts.push({ text: text.slice(offset), start: offset });
	return parts;
}

/**
 * Where `phrase` is in a page's text, from `from` on and ending by `limit`. Only letters and digits are compared, so the
 * prose's own punctuation (a full stop after a heading, commas between table cells) and the page's spacing don't matter.
 */
export function findSpoken(text: string, phrase: string, from = 0, limit = text.length, closing = true): { start: number; end: number } | undefined {
	const wordChar = /[\p{L}\p{N}]/u;
	let normal = "";
	const at: number[] = [];
	for (let index = 0; index < text.length; index++) if (wordChar.test(text[index])) { normal += text[index].toLowerCase(); at.push(index); }
	const needle = [...phrase].filter(char => wordChar.test(char)).join("").toLowerCase();
	const begin = at.findIndex(index => index >= from);
	if (!needle || begin < 0) return undefined;
	const found = normal.indexOf(needle, begin);
	if (found < 0) return undefined;
	let end = at[found + needle.length - 1] + 1;
	// A sentence's closing punctuation belongs to it; a word's does not.
	while (closing && end < text.length && !/\s/.test(text[end]) && !wordChar.test(text[end])) end++;
	return end <= limit ? { start: at[found], end } : undefined;
}
