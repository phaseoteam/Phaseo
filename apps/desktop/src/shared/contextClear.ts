import type { Message } from "./workspace";

/**
 * `/clear`: a fresh agent session in the same chat. The chat keeps its messages, with a "Context cleared" marker (a
 * notice message the app writes, never sent to the agent) where the new session starts. Everything that builds the
 * agent's context or the context meter reads only what came after the latest marker.
 */
export const contextClearedSummary = "Context cleared";
export const contextClearedText = "The agent started a fresh session here. It doesn't see the messages above.";

export const isContextCleared = (message: Pick<Message, "notice">) => message.notice?.kind === "context-cleared";

/** The messages after the latest /clear marker: all of them when the chat was never cleared. */
export function messagesSinceClear<T extends Pick<Message, "notice">>(messages: readonly T[]): T[] {
	for (let index = messages.length - 1; index >= 0; index--) if (isContextCleared(messages[index])) return messages.slice(index + 1);
	return [...messages];
}

/** True for `/clear` typed on its own, which the message box runs instead of sending. */
export const isClearCommand = (text: string) => text.trim() === "/clear";
