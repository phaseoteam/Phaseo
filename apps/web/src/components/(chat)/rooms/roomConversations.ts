/**
 * Conversation-history helpers shared by the single-purpose chat rooms
 * (audio, embeddings, moderation). Each room stores flat history entries
 * tagged with a conversation id and title; these helpers fold them into
 * sidebar conversations and bucket those by date.
 */

export type RoomConversationEntry = {
	conversationId: string;
	conversationTitle: string;
	createdAt: string;
};

export type RoomConversation = {
	id: string;
	title: string;
	updatedAt: string;
	messageCount: number;
	pinned: boolean;
};

export type GroupedRoomConversations<TConversation> = {
	pinned: TConversation[];
	today: TConversation[];
	yesterday: TConversation[];
	week: TConversation[];
	month: TConversation[];
	older: TConversation[];
};

export type BuildRoomConversationsOptions<
	TEntry extends RoomConversationEntry,
	TExtra extends object,
> = {
	/** Placeholder title a later entry's real title may replace, e.g. "Past embeddings". */
	defaultTitle: string;
	/** Extra fields a room keeps on each conversation, read from its first entry. */
	initExtra?: (entry: TEntry) => TExtra;
	/** Updates the extra fields for each further entry in the same conversation. */
	mergeExtra?: (conversation: RoomConversation & TExtra, entry: TEntry) => void;
};

export function nowIso() {
	return new Date().toISOString();
}

export function createRoomConversationId(prefix: string): string {
	return `${prefix}-${crypto.randomUUID()}`;
}

export function truncateTitle(value: string, max = 72): string {
	const trimmed = value.trim();
	if (trimmed.length <= max) return trimmed;
	return `${trimmed.slice(0, max - 3).trimEnd()}...`;
}

export function buildRoomConversations<
	TEntry extends RoomConversationEntry,
	TExtra extends object = Record<never, never>,
>(
	entries: TEntry[],
	pinnedById: Record<string, boolean>,
	options: BuildRoomConversationsOptions<TEntry, TExtra>,
): Array<RoomConversation & TExtra> {
	const byId = new Map<string, RoomConversation & TExtra>();
	for (const entry of entries) {
		const existing = byId.get(entry.conversationId);
		if (!existing) {
			byId.set(entry.conversationId, {
				id: entry.conversationId,
				title: entry.conversationTitle,
				...(options.initExtra?.(entry) as TExtra),
				updatedAt: entry.createdAt,
				messageCount: 1,
				pinned: Boolean(pinnedById[entry.conversationId]),
			});
			continue;
		}
		existing.messageCount += 1;
		existing.pinned = Boolean(pinnedById[existing.id]);
		options.mergeExtra?.(existing, entry);
		if (entry.createdAt > existing.updatedAt) existing.updatedAt = entry.createdAt;
		if (
			(existing.title === options.defaultTitle || !existing.title.trim()) &&
			entry.conversationTitle.trim()
		) {
			existing.title = entry.conversationTitle.trim();
		}
	}
	return Array.from(byId.values()).sort((a, b) =>
		b.updatedAt.localeCompare(a.updatedAt),
	);
}

/**
 * Buckets conversations for the sidebar. Pinned ones go first whatever their
 * date; the rest are split by local-time day, ISO week (Monday start) and
 * calendar month relative to `nowMs`. Unparseable dates count as older.
 */
export function groupConversations<
	TConversation extends Pick<RoomConversation, "pinned" | "updatedAt">,
>(
	conversations: TConversation[],
	nowMs: number,
): GroupedRoomConversations<TConversation> {
	const groups: GroupedRoomConversations<TConversation> = {
		pinned: [],
		today: [],
		yesterday: [],
		week: [],
		month: [],
		older: [],
	};
	const now = new Date(nowMs);
	const startOfToday = new Date(now);
	startOfToday.setHours(0, 0, 0, 0);
	const startOfYesterday = new Date(startOfToday);
	startOfYesterday.setDate(startOfToday.getDate() - 1);
	const startOfWeek = new Date(startOfToday);
	const weekday = (startOfToday.getDay() + 6) % 7;
	startOfWeek.setDate(startOfToday.getDate() - weekday);
	const startOfMonth = new Date(now.getFullYear(), now.getMonth(), 1);
	const startOfTodayMs = startOfToday.getTime();
	const startOfYesterdayMs = startOfYesterday.getTime();
	const startOfWeekMs = startOfWeek.getTime();
	const startOfMonthMs = startOfMonth.getTime();

	for (const conversation of conversations) {
		if (conversation.pinned) {
			groups.pinned.push(conversation);
			continue;
		}
		const updatedMs = Date.parse(conversation.updatedAt);
		if (!Number.isFinite(updatedMs)) {
			groups.older.push(conversation);
			continue;
		}
		if (updatedMs >= startOfTodayMs) {
			groups.today.push(conversation);
		} else if (updatedMs >= startOfYesterdayMs) {
			groups.yesterday.push(conversation);
		} else if (updatedMs >= startOfWeekMs) {
			groups.week.push(conversation);
		} else if (updatedMs >= startOfMonthMs) {
			groups.month.push(conversation);
		} else {
			groups.older.push(conversation);
		}
	}
	return groups;
}

/** Reads the stored pinned map, keeping only ids set to exactly `true`. */
export function safeParsePinned(value: string | null): Record<string, boolean> {
	if (!value) return {};
	try {
		const parsed = JSON.parse(value) as Record<string, unknown>;
		const normalized: Record<string, boolean> = {};
		for (const [key, entry] of Object.entries(parsed)) {
			if (entry === true) normalized[key] = true;
		}
		return normalized;
	} catch {
		return {};
	}
}
