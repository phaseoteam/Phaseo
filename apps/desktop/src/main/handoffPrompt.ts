import type { Task } from "../shared/workspace";
import { messagesSinceClear } from "../shared/contextClear";

const historyLimit = 100000;

/** `fit` keeps the most recent messages that fit the limit instead of failing, for a session that must start fresh. */
export function handoffPrompt(task: Task, text: string, options: { fit?: boolean } = {}) {
	if (!task.handoffFrom || task.nativeSessionId || task.nativeForkFrom || task.harness === "phaseo") return text;
	// Only what came after the latest /clear: the agent never saw what came before it.
	const messages = messagesSinceClear(task.messages.slice(0, -1)).filter(message => message.role === "user" || message.role === "assistant");
	const entries = messages.map(message => `${message.role}: ${message.text}`);
	let length = entries.reduce((total, entry) => total + entry.length + 2, -2), omitted = 0;
	if (length > historyLimit && !options.fit) throw new Error("This conversation is too large for a text handoff. Create a summary before handing it off.");
	while (entries.length && length > historyLimit) { length -= entries.shift()!.length + 2; omitted++; }
	if (!entries.length && !omitted) return text;
	if (!entries.length) return `This conversation was handed off from ${task.handoffFrom}. Its ${omitted} earlier message${omitted === 1 ? " was" : "s were"} left out: too long to include. Tool permissions and native settings come from this new session.\n\nCurrent request:\n${text}`;
	const history = entries.join("\n\n");
	return `This conversation was handed off from ${task.handoffFrom}. The prior messages below provide context${omitted ? `; the ${omitted} earliest were left out to fit` : ""}. Tool permissions and native settings come from this new session.\n\n<prior-conversation>\n${history}\n</prior-conversation>\n\nCurrent request:\n${text}`;
}
