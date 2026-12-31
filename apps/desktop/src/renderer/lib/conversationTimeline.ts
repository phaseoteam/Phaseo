import type { AgentActivity, Message } from "../../shared/workspace";

export function conversationTimeline(messages: Message[], activities: AgentActivity[]) {
	const entries: ({ kind: "message"; value: Message } | { kind: "activity"; value: AgentActivity })[] = [];
	const byUser = new Map<string, AgentActivity[]>();
	for (const message of messages) if (message.role === "user") byUser.set(message.id, []);
	const remaining = new Set<AgentActivity>();
	for (const activity of activities) {
		if (activity.type === "usage" || activity.nativeAgent) continue;
		// IDs can contain colons. Preserve every matching message prefix.
		const { id } = activity;
		let matched = false;
		for (let end = id.indexOf(":"); end !== -1; end = id.indexOf(":", end + 1)) {
			const group = byUser.get(id.slice(0, end));
			if (group) {
				group.push(activity);
				matched = true;
			}
		}
		if (!matched) remaining.add(activity);
	}
	for (const message of messages) {
		if (message.role === "user") {
			entries.push({ kind: "message", value: message });
			for (const activity of byUser.get(message.id) ?? []) entries.push({ kind: "activity", value: activity });
		} else if (message.text.trim() || message.attachments?.length) entries.push({ kind: "message", value: message });
	}
	// Older activity pages may belong to a user message outside the loaded window.
	const legacy = [...Array.from(remaining, value => ({ kind: "activity" as const, value })), ...entries];
	return legacy.map((entry, index) => ({ entry, index })).sort((a, b) => (a.entry.value.timelineOrder ?? a.index) - (b.entry.value.timelineOrder ?? b.index) || a.index - b.index).map(({ entry }) => entry);
}
