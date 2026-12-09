import { useEffect } from "react";
import { AppWindow, PictureInPicture2 } from "lucide-react";
import { useWorkspace } from "../app/workspace";
import { useCommand, useKeybindingDispatcher, useKeybindings } from "../lib/keybindings";
import { threadWindows } from "../lib/threadWindows";
import { typeIntoComposer } from "../chat/composerFocusRedirect";
import { ChatView } from "../chat/ChatView";
import { Button } from "../components/ui/button";
import { Toaster } from "../components/ui/toast";
import { QuitHoldNotice } from "./QuitHoldNotice";
import { BrandMark } from "./BrandMark";
import { IconButton, WindowControls } from "./Titlebar";

/** A popped-out thread's window: a slim title bar and the chat, nothing else. */
export function ThreadWindowShell({ id, errorBanner }: { id: string; errorBanner: React.ReactNode }) {
	const { overview, ready, mode } = useWorkspace();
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
		<main className="relative min-h-0 min-w-0 flex-1 bg-background">{task && <ChatView id={id} />}{errorBanner}</main>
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
