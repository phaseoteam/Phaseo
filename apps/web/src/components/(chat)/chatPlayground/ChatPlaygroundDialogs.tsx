// The Chat playground's thread dialogs: search, rename, delete, tags, shortcuts, log import and new chat.
import { ChatDeleteDialog } from "@/components/(chat)/ChatDeleteDialog";
import { ChatLogImportDialog } from "@/components/(chat)/ChatLogImportDialog";
import { ChatNewChatDialog } from "@/components/(chat)/ChatNewChatDialog";
import { ChatRenameDialog } from "@/components/(chat)/ChatRenameDialog";
import { ChatSearchDialog } from "@/components/(chat)/ChatSearchDialog";
import { ChatShortcutHelpDialog } from "@/components/(chat)/ChatShortcutReference";
import { ChatTagsDialog } from "@/components/(chat)/ChatTagsDialog";
import type { SettingChange } from "@/components/(chat)/playground/chat-playground-core";
import type { GatewaySupportedModel } from "@/lib/fetchers/gateway/getGatewaySupportedModelIds";
import type { ChatTag, ChatThread } from "@/lib/indexeddb/chats";
import type { SetState } from "./chatPlaygroundTypes";
import type { ChatThreadDialogsState } from "./useChatThreadDialogs";

type ChatPlaygroundDialogsProps = {
	threadDialogs: ChatThreadDialogsState;
	searchOpen: boolean;
	setSearchOpen: SetState<boolean>;
	sortedThreads: ChatThread[];
	setActiveThread: (thread: ChatThread | null) => void;
	allTags: ChatTag[];
	shortcutHelpOpen: boolean;
	setShortcutHelpOpen: SetState<boolean>;
	logImport: {
		models: GatewaySupportedModel[];
		fallbackModelId: string;
		activeWorkspaceId: string | null;
		onImport: (thread: ChatThread) => Promise<void>;
	};
	newChat: {
		newChatDialogOpen: boolean;
		setNewChatDialogOpen: SetState<boolean>;
		pendingNewChat: { changes: SettingChange[] } | null;
		setPendingNewChat: (value: null) => void;
		handleNewChatDecision: (useCurrent: boolean) => void;
	};
};

export function ChatPlaygroundDialogs({
	threadDialogs,
	searchOpen,
	setSearchOpen,
	sortedThreads,
	setActiveThread,
	allTags,
	shortcutHelpOpen,
	setShortcutHelpOpen,
	logImport,
	newChat,
}: ChatPlaygroundDialogsProps) {
	const {
		renameOpen,
		setRenameOpen,
		renameValue,
		setRenameValue,
		handleRenameSave,
		deleteOpen,
		handleDeleteOpenChange,
		handleDeleteThread,
		deleteTargets,
		tagsOpen,
		tagsTargets,
		handleTagsOpenChange,
		handleTagsSave,
	} = threadDialogs;
	const {
		newChatDialogOpen,
		setNewChatDialogOpen,
		pendingNewChat,
		setPendingNewChat,
		handleNewChatDecision,
	} = newChat;
	return (
		<>
			<ChatSearchDialog
				open={searchOpen}
				onOpenChange={setSearchOpen}
				threads={sortedThreads}
				onSelectThread={(thread) => {
					setActiveThread(thread);
					setSearchOpen(false);
				}}
			/>
			<ChatRenameDialog
				open={renameOpen}
				onOpenChange={setRenameOpen}
				value={renameValue}
				onChange={setRenameValue}
				onSave={handleRenameSave}
			/>
			<ChatDeleteDialog
				open={deleteOpen}
				onOpenChange={handleDeleteOpenChange}
				onConfirm={handleDeleteThread}
				count={deleteTargets.length}
			/>
			<ChatTagsDialog
				key={
					tagsOpen && tagsTargets.length > 0
						? tagsTargets.map((thread) => thread.id).join(":")
						: "chat-tags"
				}
				open={tagsOpen}
				thread={tagsTargets[0] ?? null}
				threads={tagsTargets}
				availableTags={allTags}
				onOpenChange={handleTagsOpenChange}
				onSave={handleTagsSave}
			/>
			<ChatShortcutHelpDialog
				open={shortcutHelpOpen}
				onOpenChange={setShortcutHelpOpen}
			/>
			<ChatLogImportDialog
				models={logImport.models}
				fallbackModelId={logImport.fallbackModelId}
				activeWorkspaceId={logImport.activeWorkspaceId}
				onImport={logImport.onImport}
			/>
			<ChatNewChatDialog
				open={newChatDialogOpen}
				changes={pendingNewChat?.changes ?? []}
				onOpenChange={(open) => {
					setNewChatDialogOpen(open);
					if (!open) {
						setPendingNewChat(null);
					}
				}}
				onUseCurrent={() => handleNewChatDecision(true)}
				onUseDefaults={() => handleNewChatDecision(false)}
			/>
		</>
	);
}
