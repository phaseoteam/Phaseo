import { useEffect, useState } from "react";
import { AppWindow, PictureInPicture2 } from "lucide-react";
import { useWorkspace } from "../app/workspace";
import { useCommand, useKeybindingDispatcher, useKeybindings } from "../lib/keybindings";
import { threadWindows } from "../lib/threadWindows";
import { typeIntoComposer } from "../chat/composerFocusRedirect";
import { ChatView } from "../chat/ChatView";
import { SideChatPane } from "../chat/SideChatPane";
import { OPEN_PROJECT_FILE_EVENT, OPEN_SIDE_CHAT_EVENT, OPEN_TURN_DIFF_EVENT, type OpenProjectFileDetail, type OpenSideChatDetail, type OpenTurnDiffDetail } from "../panels/events";
import { OPEN_PULL_REQUEST_EVENT, type OpenPullRequestDetail } from "../views/pullRequests/events";
import type { ThreadWindowPane } from "../../shared/desktop";
import { Button } from "../components/ui/button";
import { showToast, Toaster } from "../components/ui/toast";
import { QuitHoldNotice } from "./QuitHoldNotice";
import { BrandMark } from "./BrandMark";
import { IconButton, WindowControls } from "./Titlebar";

/**
 * A popped-out chat's right-pane requests. Its side chats open beside it in this window; the rest of the pane (a turn's
 * diff, project files, pull requests) opens in the app window, beside that chat's place there.
 */
function usePopoutPane(id: string) {
	const { command } = useWorkspace();
	const [side, setSide] = useState<string>();
	useEffect(() => {
		const toMain = (pane: ThreadWindowPane) => {
			const api = window.phaseoDesktop?.threadWindows;
			if (!api) return;
			api.openPage(pane).then(() => showToast("info", "Opened in the main window"), () => showToast("error", "Could not open it in the main window"));
		};
		const openSide = (event: Event) => { const detail = (event as CustomEvent<OpenSideChatDetail>).detail; if (detail?.parentId === id) setSide(detail.id); };
		const openDiff = (event: Event) => { const detail = (event as CustomEvent<OpenTurnDiffDetail>).detail; if (detail?.taskId === id) toMain({ pane: "diff", taskId: id, messageId: detail.messageId, ...detail.path ? { path: detail.path } : {} }); };
		const openFile = (event: Event) => { const detail = (event as CustomEvent<OpenProjectFileDetail>).detail; if (detail?.path) toMain({ pane: "file", taskId: id, projectId: detail.projectId, path: detail.path, ...detail.line ? { line: detail.line } : {} }); };
		const openPull = (event: Event) => { const detail = (event as CustomEvent<OpenPullRequestDetail>).detail; if (detail) toMain({ pane: "pull", taskId: id, ..."number" in detail ? { number: detail.number } : {} }); };
		window.addEventListener(OPEN_SIDE_CHAT_EVENT, openSide);
		window.addEventListener(OPEN_TURN_DIFF_EVENT, openDiff);
		window.addEventListener(OPEN_PROJECT_FILE_EVENT, openFile);
		window.addEventListener(OPEN_PULL_REQUEST_EVENT, openPull);
		return () => { window.removeEventListener(OPEN_SIDE_CHAT_EVENT, openSide); window.removeEventListener(OPEN_TURN_DIFF_EVENT, openDiff); window.removeEventListener(OPEN_PROJECT_FILE_EVENT, openFile); window.removeEventListener(OPEN_PULL_REQUEST_EVENT, openPull); };
	}, [id]);
	// As in the app window's pane, a side chat nothing was sent in goes when it closes.
	const closeSide = () => { if (side) void command({ type: "delete-task", id: side, onlyIfUnused: true }); setSide(undefined); };
	return { side, closeSide };
}

/** A popped-out thread's window: a slim title bar and the chat, with its side chat beside it when one is open. */
export function ThreadWindowShell({ id, errorBanner }: { id: string; errorBanner: React.ReactNode }) {
	const { overview, ready, mode } = useWorkspace();
	const { side, closeSide } = usePopoutPane(id);
	const task = overview.tasks.find(value => value.id === id);
	const mac = window.phaseoDesktop?.platform === "darwin";
	useKeybindings();
	useKeybindingDispatcher(() => ({ chatMode: mode === "chat", codeMode: mode === "code", chatOpen: true, paneOpen: false, settingsOpen: false }), typeIntoComposer);
	useCommand("view.zoomIn", () => void window.phaseoDesktop?.performAppAction("zoom-in"));
	useCommand("view.zoomOut", () => void window.phaseoDesktop?.performAppAction("zoom-out"));
	useCommand("view.zoomReset", () => void window.phaseoDesktop?.performAppAction("zoom-reset"));
	// The window's name in the taskbar and window switcher.
	useEffect(() => { document.title = task ? `${task.title} - Phaseo` : "Phaseo"; }, [task?.title]);
	// An archived or deleted thread has nothing to show here; the window goes and the app window carries on.
	const gone = ready && (!task || task.archived);
	useEffect(() => { if (gone) threadWindows.close(id); }, [gone, id]);
	return <div className="flex h-full flex-col">
		<header className="drag-region flex h-10 shrink-0 items-center gap-2 border-b border-sidebar-border bg-sidebar px-2"
			onDoubleClick={event => { if (!mac && event.target === event.currentTarget) void window.phaseoDesktop?.performWindowAction("toggle-maximize"); }}>
			<div className={mac ? "pl-[72px]" : "pl-1"}>{!mac && <BrandMark />}</div>
			<span className="min-w-0 flex-1 truncate text-xs font-medium text-muted-foreground">{task?.title ?? "Chat"}</span>
			<IconButton label="Bring back to the main window" onClick={() => threadWindows.bringBack(id)}><AppWindow /></IconButton>
			{!mac && <WindowControls />}
		</header>
		<div className="relative flex min-h-0 flex-1">
			<main className="relative min-h-0 min-w-0 flex-1 bg-background">{task && <ChatView id={id} />}{errorBanner}</main>
			{/* Beside the chat when there is room; over it in a narrow window. */}
			{task && side && <aside aria-label="Side chat" className="flex w-[45%] max-w-[520px] min-w-[320px] flex-col border-l border-border bg-background max-[760px]:absolute max-[760px]:inset-0 max-[760px]:z-20 max-[760px]:w-full max-[760px]:max-w-none max-[760px]:min-w-0 max-[760px]:border-l-0">
				<SideChatPane key={side} id={side} onClose={closeSide} />
			</aside>}
		</div>
		<Toaster />
		<QuitHoldNotice />
	</div>;
}

/** The app window's place for a thread that is open in its own window. */
export function PoppedOutThread({ id }: { id: string }) {
	const { taskById } = useWorkspace();
	const title = taskById(id)?.title;
	return <div className="flex h-full flex-col items-center justify-center gap-4 px-6 text-center">
		<PictureInPicture2 aria-hidden className="size-8 text-muted-foreground" />
		<div className="space-y-1">
			<h2 className="text-base font-semibold">Open in its own window</h2>
			<p className="max-w-sm text-sm text-muted-foreground">{title ? `“${title}” is in a separate window.` : "This chat is in a separate window."} Close that window, or bring it back here.</p>
		</div>
		<div className="flex gap-2">
			<Button size="sm" onClick={() => threadWindows.close(id)}>Bring back here</Button>
			<Button size="sm" variant="outline" onClick={() => threadWindows.popOut(id)}>Show window</Button>
		</div>
	</div>;
}
