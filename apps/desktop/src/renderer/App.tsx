import { lazy, Suspense, useEffect } from "react";
import { projectScopeKey } from "./shell/codeThreads";
import { projectScopes } from "../shared/projectShelf";
import { setDynamicCommands, useCommand, useKeybindingDispatcher, useKeybindings } from "./lib/keybindings";
import { projectActionCommands } from "../shared/projectSettings";
import { sidebarOrder } from "./lib/sidebarOrder";
import { X } from "lucide-react";
import { useThreadActions } from "./shell/threadActions";
import { runUndo } from "./shell/threadUndo";
import { isSettled } from "../shared/threadLifecycle";
import { useAppTheme } from "./lib/appTheme";
import { useWorkspace, WorkspaceProvider } from "./app/workspace";
import { Titlebar } from "./shell/Titlebar";
import { typeIntoComposer } from "./chat/composerFocusRedirect";
import { HistoryNavigation } from "./shell/HistoryNavigation";
import { moveRegionFocus } from "./shell/focusRegions";
import { showToast } from "./components/ui/toast";
import { Sidebar } from "./shell/Sidebar";
import { RightPanel } from "./shell/RightPanel";
import { BrowserMiniPlayerHost } from "./components/browser/BrowserMiniPlayer";
import { CommandPalette } from "./shell/CommandPalette";
import { Toaster } from "./components/ui/toast";
import { QuitHoldNotice } from "./shell/QuitHoldNotice";
import { QuitRecoveryOffer } from "./chat/UsageLimitNotice";
import { Inbox } from "./views/Inbox";
import { ChatNotifications } from "./app/ChatNotifications";
import { NewChat } from "./chat/NewChat";
import { ChatView } from "./chat/ChatView";
import { CompareView } from "./chat/CompareView";
import { GuideRunNotices } from "./views/pullRequests/GuideRunNotices";
import { useDiffColours } from "./lib/workspacePreferences";
import { AppAnalytics } from "./lib/AppAnalytics";
import { popoutThreadId, usePoppedOutThreads } from "./lib/threadWindows";
import { PoppedOutThread, ThreadWindowShell } from "./shell/ThreadWindow";

/** The app-wide commands behind the keyboard shortcuts (Settings → Keyboard shortcuts). */
function useShortcuts() {
	const { setCommandsOpen, select, openSettings, openUsage, setMode, setSidebarOpen, setRightPanel, rightPanel, overview, selectedId, mode, settings } = useWorkspace();
	const threadActions = useThreadActions();
	useKeybindings();
	// Project actions with shortcuts become commands of their own (Settings → Keyboard shortcuts → Project actions).
	useEffect(() => setDynamicCommands(projectActionCommands(overview.projects)), [overview.projects]);
	useKeybindingDispatcher(() => ({ chatMode: mode === "chat", codeMode: mode === "code", orbitsMode: mode === "orbits", chatOpen: Boolean(selectedId) && !settings, paneOpen: Boolean(rightPanel) && !settings, settingsOpen: Boolean(settings) }), typeIntoComposer);
	useCommand("commandPalette.toggle", () => setCommandsOpen(open => !open));
	useCommand("chat.new", () => select(undefined));
	useCommand("settings.open", () => openSettings());
	useCommand("mode.chat", () => setMode("chat"));
	useCommand("mode.code", () => setMode("code"));
	useCommand("mode.orbits", () => setMode("orbits"));
	useCommand("sidebar.toggle", () => setSidebarOpen(open => !open));
	// Code chats always work in a project, so a chat without one is a Chat-mode chat.
	useCommand("chat.newWithoutProject", () => { setMode("chat"); select(undefined); });
	useCommand("usage.open", () => openUsage());
	useCommand("theme.select", () => openSettings("appearance"));
	useCommand("workspace.focusNext", () => moveRegionFocus(1));
	useCommand("workspace.focusPrevious", () => moveRegionFocus(-1));
	const openChat = () => overview.tasks.find(value => value.id === selectedId);
	useCommand("thread.pin", () => { const task = openChat(); if (!task) return false; void threadActions.pin(task); });
	useCommand("thread.copyReference", () => {
		const task = openChat(); if (!task) return false;
		void navigator.clipboard.writeText(task.id).then(() => showToast("success", "Chat ID copied"), () => showToast("error", "Could not copy the chat ID"));
	});
	useCommand("terminal.toggle", () => setRightPanel(rightPanel === "terminal" ? undefined : "terminal"));
	useCommand("rightPanel.toggle", () => setRightPanel(rightPanel ? undefined : "restore"));
	// Undo the last settle, snooze, unpin or archive; settle the open Code chat and move to the next, or un-settle it.
	useCommand("thread.undo", () => runUndo());
	useCommand("thread.settle", () => {
		const task = overview.tasks.find(value => value.id === selectedId);
		if (!task?.projectId) return false;
		let scope: string[] = []; try { scope = projectScopes(JSON.parse(localStorage.getItem(projectScopeKey) ?? "[]")); } catch { /* All projects. */ }
		void (isSettled(task) ? threadActions.unsettle(task) : threadActions.settle(task, scope));
	});
	// Ctrl+1–9 open the chats shown in the sidebar; Ctrl+Shift+[ and ] step through them.
	const jump = (index: number) => { const id = sidebarOrder()[index]; if (!id) return false; select(id); };
	const step = (direction: number) => { const order = sidebarOrder(); if (!order.length) return false; const index = selectedId ? order.indexOf(selectedId) : -1; select(order[index < 0 ? (direction > 0 ? 0 : order.length - 1) : (index + direction + order.length) % order.length]); };
	useCommand("thread.jump.1", () => jump(0)); useCommand("thread.jump.2", () => jump(1)); useCommand("thread.jump.3", () => jump(2));
	useCommand("thread.jump.4", () => jump(3)); useCommand("thread.jump.5", () => jump(4)); useCommand("thread.jump.6", () => jump(5));
	useCommand("thread.jump.7", () => jump(6)); useCommand("thread.jump.8", () => jump(7)); useCommand("thread.jump.9", () => jump(8));
	useCommand("thread.previous", () => step(-1));
	useCommand("thread.next", () => step(1));
	useCommand("view.zoomIn", () => void window.phaseoDesktop?.performAppAction("zoom-in"));
	useCommand("view.zoomOut", () => void window.phaseoDesktop?.performAppAction("zoom-out"));
	useCommand("view.zoomReset", () => void window.phaseoDesktop?.performAppAction("zoom-reset"));
}

// Pages other than the chat load when first opened, so the window parses about a megabyte less before it can paint.
// Once the window is idle they load in the background, so opening one later doesn't wait.
const pages = {
	settings: () => import("./settings/SettingsPage").then(module => ({ default: module.SettingsPage })),
	usage: () => import("./views/Usage").then(module => ({ default: module.Usage })),
	scheduled: () => import("./views/ScheduledTasks").then(module => ({ default: module.ScheduledTasks })),
	orbits: () => import("./orbits/OrbitsHome").then(module => ({ default: module.OrbitsHome })),
	pullRequests: () => import("./views/pullRequests/PullRequestsPage").then(module => ({ default: module.PullRequestsPage })),
	issues: () => import("./views/issues/IssuesPage").then(module => ({ default: module.IssuesPage })),
	factory: () => import("./factory/FactoryPage").then(module => ({ default: module.FactoryPage })),
};
const SettingsPage = lazy(pages.settings), Usage = lazy(pages.usage), ScheduledTasks = lazy(pages.scheduled), OrbitsHome = lazy(pages.orbits), PullRequestsPage = lazy(pages.pullRequests), IssuesPage = lazy(pages.issues), FactoryPage = lazy(pages.factory);
// Orbits overlays load after the shell paints, so their picker and profile code stay out of the window's first load.
const NewOrbitDialog = lazy(() => import("./orbits/NewOrbitDialog").then(module => ({ default: module.NewOrbitDialog })));
const OrbitCompanion = lazy(() => import("./orbits/OrbitCompanion").then(module => ({ default: module.OrbitCompanion })));
const OrbitAlerts = lazy(() => import("./orbits/OrbitCompanion").then(module => ({ default: module.OrbitAlerts })));
function usePreloadedPages() {
	useEffect(() => {
		const load = () => { for (const page of Object.values(pages)) void page().catch(() => undefined); };
		const idle = window.requestIdleCallback?.(load, { timeout: 4000 }), timer = idle === undefined ? setTimeout(load, 2000) : undefined;
		return () => { if (idle !== undefined) window.cancelIdleCallback(idle); clearTimeout(timer); };
	}, []);
}

function Main() {
	usePreloadedPages();
	return <Suspense fallback={null}><Page /></Suspense>;
}

function Page() {
	const { selectedId, compareId, compareGroups, settings, scheduled, pullRequestsPage, issuesPage, inboxPage, usagePage, mode, codeView } = useWorkspace();
	const poppedOut = usePoppedOutThreads();
	if (settings) return <SettingsPage />;
	if (inboxPage) return <Inbox />;
	if (usagePage) return <Usage />;
	if (scheduled) return <ScheduledTasks />;
	if (pullRequestsPage) return <PullRequestsPage />;
	if (issuesPage) return <IssuesPage />;
	if (mode === "code" && codeView === "factory") return <FactoryPage />;
	const group = compareGroups.find(value => value.id === compareId);
	if (group) return <CompareView key={group.id} group={group} />;
	// One ChatView across chats: its task cache and composer editor survive switching, so nothing flickers.
	if (selectedId && poppedOut.has(selectedId)) return <PoppedOutThread id={selectedId} />;
	if (selectedId) return <ChatView id={selectedId} />;
	// Orbits has no blank chat: with no Orbit open it shows the primary Orbit, or how to make one.
	if (mode === "orbits") return <OrbitsHome />;
	return <NewChat />;
}

function ErrorBanner() {
	const { error, setError } = useWorkspace();
	if (!error) return null;
	return <div role="alert" className="absolute bottom-24 left-1/2 z-40 flex max-w-xl -translate-x-1/2 items-start gap-3 rounded-xl border border-destructive/30 bg-popover px-4 py-3 text-[13px] shadow-lg">
		<span className="min-w-0 flex-1 whitespace-pre-wrap text-destructive">{error}</span>
		<button type="button" aria-label="Dismiss" onClick={() => setError("")} className="grid size-5 place-items-center rounded text-muted-foreground hover:bg-muted hover:text-foreground"><X className="size-3.5" /></button>
	</div>;
}

function Shell() {
	const { sidebarOpen, settings } = useWorkspace();
	useShortcuts();
	return <div className="flex h-full flex-col">
		<Titlebar />
		<AppAnalytics />
		<div className="relative flex min-h-0 flex-1">
			{(sidebarOpen || settings) && <Sidebar />}
			{/* A maximised pane takes the chat column's place. */}
			<main className="relative min-w-0 flex-1 bg-background [&:has(~aside[data-maximized])]:hidden"><Main /><BrowserMiniPlayerHost /></main>
			<RightPanel />
			<ErrorBanner />
		</div>
		<CommandPalette />
		<HistoryNavigation />
		<Toaster />
		<QuitHoldNotice />
		<ChatNotifications />
		<GuideRunNotices />
		<Suspense fallback={null}>
			<NewOrbitDialog />
			<OrbitCompanion />
			<OrbitAlerts />
		</Suspense>
		<QuitRecoveryOffer />
	</div>;
}

export function App() {
	useAppTheme();
	useDiffColours();
	return <WorkspaceProvider>{popoutThreadId ? <ThreadWindowShell id={popoutThreadId} errorBanner={<ErrorBanner />} /> : <Shell />}</WorkspaceProvider>;
}
