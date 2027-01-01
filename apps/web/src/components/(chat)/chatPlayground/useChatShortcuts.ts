// Hook for the Chat keyboard shortcuts: help, search, model picker, new chat and temporary chat.
import { useEffect } from "react";
import {
	focusChatModelPickerSearch,
	isChatShortcutOverlayOpen,
} from "./chatPlaygroundHelpers";
import type { SetState } from "./chatPlaygroundTypes";

export function useChatShortcuts({
	createThread,
	toggleTemporaryMode,
	shortcutHelpOpen,
	setShortcutHelpOpen,
	setSearchOpen,
	setModelPickerOpen,
}: {
	createThread: () => Promise<void>;
	toggleTemporaryMode: () => void;
	shortcutHelpOpen: boolean;
	setShortcutHelpOpen: SetState<boolean>;
	setSearchOpen: SetState<boolean>;
	setModelPickerOpen: SetState<boolean>;
}) {
	useEffect(() => {
		const handleShortcut = (event: KeyboardEvent) => {
			const key = event.key.toLowerCase();
			const isShortcutHelpKey =
				(event.ctrlKey || event.metaKey) &&
				!event.altKey &&
				!event.shiftKey &&
				(key === "/" || event.code === "Slash");
			if (isShortcutHelpKey) {
				if (!shortcutHelpOpen && isChatShortcutOverlayOpen()) return;
				event.preventDefault();
				setShortcutHelpOpen((open) => !open);
				return;
			}
			const isSearchKey =
				(event.ctrlKey || event.metaKey) &&
				!event.altKey &&
				!event.shiftKey &&
				key === "k";
			if (isSearchKey) {
				if (isChatShortcutOverlayOpen()) return;
				event.preventDefault();
				setSearchOpen(true);
				return;
			}
			if (
				event.repeat ||
				!(event.ctrlKey || event.metaKey) ||
				event.altKey ||
				!event.shiftKey ||
				isChatShortcutOverlayOpen()
			) {
				return;
			}
			if (key === "m") {
				event.preventDefault();
				if (document.activeElement instanceof HTMLElement) {
					document.activeElement.blur();
				}
				setModelPickerOpen(true);
				focusChatModelPickerSearch();
				return;
			}
			if (key === "c") {
				event.preventDefault();
				void createThread();
				return;
			}
			if (key === "u") {
				event.preventDefault();
				toggleTemporaryMode();
			}
		};
		window.addEventListener("keydown", handleShortcut);
		return () => window.removeEventListener("keydown", handleShortcut);
	}, [createThread, shortcutHelpOpen, toggleTemporaryMode, setSearchOpen, setShortcutHelpOpen, setModelPickerOpen]);
}
