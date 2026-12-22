import { chatStorageKey } from "./userStorage";

const key = "phaseo:model-try:v2";

export function clearModelTryDraft() {
	try { window.sessionStorage.removeItem(key); } catch { /* Storage is optional. */ }
}

// A billing draft belongs to Chat's locked account namespace. Only an explicit
// guest sign-in may transfer a draft, using a one-time token in the return URL.
export function saveModelTryDraft(model: string, content: string, guestToken?: string) {
	clearModelTryDraft();
	if (!content.trim() || content.length > 100_000) return;
	try {
		const owner = guestToken ? "signin:" + guestToken : chatStorageKey("try");
		window.sessionStorage.setItem(key, JSON.stringify({ owner, model, content, created: Date.now() }));
	} catch { /* Never fall back to unscoped storage. */ }
}

export function takeModelTryDraft(model: string, token: string | null) {
	try {
		const draft = JSON.parse(window.sessionStorage.getItem(key) ?? "null");
		if (!draft || draft.model !== model) return null;
		clearModelTryDraft();
		const age = Date.now() - draft.created;
		if (!(age >= 0 && age < 30 * 60_000) || typeof draft.content !== "string") return null;
		const owner = token ? "signin:" + token : chatStorageKey("try");
		return draft.owner === owner ? draft.content as string : null;
	} catch { return null; }
}
