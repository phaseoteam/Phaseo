// Hook with the state and handlers for the rename, delete, pin and tag actions on saved chats.
import { useState } from "react";
import {
	deleteChat,
	upsertChatTags,
	type ChatTag,
	type ChatThread,
} from "@/lib/indexeddb/chats";
import { compareChatTags } from "./chatPlaygroundHelpers";
import type { SetState } from "./chatPlaygroundTypes";

export function useChatThreadDialogs({
	threads,
	setThreads,
	activeId,
	setActiveId,
	setChatTags,
	updateStoredThread,
}: {
	threads: ChatThread[];
	setThreads: SetState<ChatThread[]>;
	activeId: string | null;
	setActiveId: SetState<string | null>;
	setChatTags: SetState<ChatTag[]>;
	updateStoredThread: (nextThread: ChatThread, persist?: boolean) => Promise<void>;
}) {
	const [renameOpen, setRenameOpen] = useState(false);
	const [renameValue, setRenameValue] = useState("");
	const [renameTargetId, setRenameTargetId] = useState<string | null>(null);
	const [deleteOpen, setDeleteOpen] = useState(false);
	const [deleteTargets, setDeleteTargets] = useState<ChatThread[]>([]);
	const [tagsOpen, setTagsOpen] = useState(false);
	const [tagsTargets, setTagsTargets] = useState<ChatThread[]>([]);

	const handleDeleteThread = async () => {
		if (deleteTargets.length === 0) return;
		const targetIds = new Set(deleteTargets.map((thread) => thread.id));
		await Promise.all(
			deleteTargets.map((thread) => deleteChat(thread.id, "text")),
		);
		setThreads((prev) => prev.filter((thread) => !targetIds.has(thread.id)));
		if (activeId && targetIds.has(activeId)) {
			const remaining = threads.filter(
				(thread) => !targetIds.has(thread.id),
			);
			setActiveId(remaining[0]?.id ?? null);
		}
		setDeleteOpen(false);
		setDeleteTargets([]);
	};

	const requestDeleteThread = (thread: ChatThread) => {
		setDeleteTargets([thread]);
		setDeleteOpen(true);
	};

	const requestDeleteThreads = (targets: ChatThread[]) => {
		if (targets.length === 0) return;
		setDeleteTargets(targets);
		setDeleteOpen(true);
	};

	const handleDeleteOpenChange = (open: boolean) => {
		setDeleteOpen(open);
		if (!open) {
			setDeleteTargets([]);
		}
	};

	const handleRename = (thread: ChatThread) => {
		setRenameTargetId(thread.id);
		setRenameValue(thread.title);
		setRenameOpen(true);
	};

	const handleRenameSave = async () => {
		if (!renameTargetId) return;
		const trimmed = renameValue.trim();
		if (!trimmed) return;
		const thread = threads.find((t) => t.id === renameTargetId);
		if (!thread) return;
		await updateStoredThread({
			...thread,
			title: trimmed,
			titleLocked: true,
		});
		setRenameOpen(false);
	};

	const handlePinToggle = async (thread: ChatThread) => {
		await updateStoredThread({
			...thread,
			pinned: !thread.pinned,
		});
	};

	const handleEditTags = (thread: ChatThread) => {
		setTagsTargets([thread]);
		setTagsOpen(true);
	};

	const handleEditSelectedTags = (targets: ChatThread[]) => {
		if (targets.length === 0) return;
		setTagsTargets(targets);
		setTagsOpen(true);
	};

	const handleTagsOpenChange = (open: boolean) => {
		setTagsOpen(open);
		if (!open) {
			setTagsTargets([]);
		}
	};

	const handleTagsSave = async (tags: ChatTag[]) => {
		if (tagsTargets.length === 0) return;
		const targetIds = new Set(tagsTargets.map((target) => target.id));
		const sortedTags = [...tags].sort(compareChatTags);
		if (sortedTags.length > 0) {
			await upsertChatTags(sortedTags);
			setChatTags((prev) => {
				const byId = new Map(prev.map((tag) => [tag.id, tag]));
				for (const tag of sortedTags) {
					byId.set(tag.id, tag);
				}
				return Array.from(byId.values()).sort(compareChatTags);
			});
		}
		const updatedThreads = threads
			.filter((thread) => targetIds.has(thread.id))
			.map((thread) => ({
				...thread,
				tags: sortedTags,
			}));
		await Promise.all(
			updatedThreads.map((thread) => updateStoredThread(thread)),
		);
		handleTagsOpenChange(false);
	};

	return {
		renameOpen,
		setRenameOpen,
		renameValue,
		setRenameValue,
		deleteOpen,
		deleteTargets,
		tagsOpen,
		tagsTargets,
		handleDeleteThread,
		requestDeleteThread,
		requestDeleteThreads,
		handleDeleteOpenChange,
		handleRename,
		handleRenameSave,
		handlePinToggle,
		handleEditTags,
		handleEditSelectedTags,
		handleTagsOpenChange,
		handleTagsSave,
	};
}

export type ChatThreadDialogsState = ReturnType<typeof useChatThreadDialogs>;
