/** Fired with `{ text, issue }` to put a task in the new-chat composer; NewChat listens, and the stored draft covers a composer not yet open. */
export const newChatDraftEvent = "phaseo:new-chat-draft";
export const newChatDraftKey = "phaseo.desktop.newChatDraft";
/** An issue the new chat links once it is created: a GitHub `owner/repo#12` reference, or a Linear or Jira URL. */
export type NewChatIssueLink = { label: string; reference?: string; url?: string };
export const newChatIssueKey = "phaseo.desktop.newChatIssue";
export function handNewChatDraft(text: string, issue?: NewChatIssueLink) {
	try {
		window.localStorage.setItem(newChatDraftKey, JSON.stringify(text));
		if (issue) window.localStorage.setItem(newChatIssueKey, JSON.stringify(issue)); else window.localStorage.removeItem(newChatIssueKey);
	} catch { /* The event still reaches an open composer. */ }
	window.dispatchEvent(new CustomEvent(newChatDraftEvent, { detail: { text, issue } }));
}
