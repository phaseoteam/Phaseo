import { quoteLines } from "./quote";

/** Every chat's unsent message, by chat id, kept on this device (see useTaskDraft). */
export const messageDraftsKey = "phaseo.desktop.messageDrafts";

/** `drafts` with one chat's draft set, or removed when empty; the same object when nothing changes. */
export function withDraft(drafts: Record<string, string>, id: string, text: string): Record<string, string> {
	if ((drafts[id] ?? "") === text) return drafts;
	const next = { ...drafts };
	if (text) next[id] = text; else delete next[id];
	return next;
}

/** The saved drafts, or undefined when storage can't be read. */
export function readDrafts(): Record<string, string> | undefined {
	try { const value = JSON.parse(window.localStorage.getItem(messageDraftsKey) ?? "{}") as unknown; return value && typeof value === "object" ? value as Record<string, string> : {}; } catch { return undefined; }
}

/** Writes the draft a chat's composer reads when it opens. */
export function writeTaskDraft(id: string, text: string) {
	const drafts = readDrafts();
	if (!drafts) return;
	try { window.localStorage.setItem(messageDraftsKey, JSON.stringify(withDraft(drafts, id, text))); } catch { /* The draft is lost only when storage is unavailable. */ }
}

/** A side chat started from selected text: the passage as a quote, then an empty line to ask the question on. */
export const sideChatDraft = (passage: string) => [...quoteLines(passage), "", ""].join("\n");

/** Side chats whose message box takes focus when their tab first opens (Ask in side chat). */
const focusOnOpen = new Set<string>();
export const focusSideChatWhenOpened = (id: string) => { focusOnOpen.add(id); };
export const takeSideChatFocus = (id: string) => focusOnOpen.delete(id);
