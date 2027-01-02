import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import type { WorkspaceApi, WorkspaceCommand } from "../../shared/workspace";
import { emptyOverview, type TaskOverview, type WorkspaceOverview } from "../../shared/workspaceOverview";
import { usePersistedState, useWindowState } from "../lib/persistedState";
import { cleanGroupName, compareMigration, groupsIn, legacyCompareGroupsKey, type TaskGroup } from "../../shared/threadGroups";
import { popoutThreadId, threadWindows } from "../lib/threadWindows";

/** The Usage page's views. */
export type UsageView = "cost" | "tokens" | "limits";
import type { ThemePreference } from "../types";

export type WorkspaceMode = "chat" | "code" | "orbits";
/** The mode a chat belongs to: an Orbit's home chat to Orbits, a chat in a project to Code, any other to Chat. */
export const taskMode = (task: Pick<TaskOverview, "projectId" | "orbitId">): WorkspaceMode => task.orbitId ? "orbits" : task.projectId ? "code" : "chat";
/** Code's two views: its threads, or Factory's issues and pull requests. */
export type CodeView = "threads" | "factory";
/** Where Code ▸ Factory is: the open item (`owner/name#number`) and its tab, or the new issue form. */
export type FactoryRoute = { item?: string; tab?: string; page?: "new" };
export type RightPanelSurface = "changes" | "files" | "diff" | "terminal" | "browser" | "agents" | "pulls" | "side";
/** A surface to show in the right pane, "files" for Files, or "restore" to reopen the chat's own tabs. */
export type RightPanelTab = RightPanelSurface | "files" | "restore";
export type SettingsPage = "general" | "appearance" | "chat" | "diffs" | "threads" | "browser" | "source-control" | "worktrees" | "maintenance" | "notifications" | "accounts" | "usage" | "agents" | "mcp" | "code-hosts" | "issue-trackers" | "outside-agents" | "phone" | "keyboard" | "diagnostics" | "experimental" | "project" | FactorySettingsPage;
/** Factory's pages in Settings. */
export type FactorySettingsPage = "factory-repositories" | "factory-issues" | "factory-pulls" | "factory-notes" | "factory-checking";
/** A comparison: the chats one prompt was sent to side by side. Its chats share a group of kind "compare" (shared/threadGroups.ts). */
export type CompareGroup = { id: string; title: string; taskIds: string[]; createdAt: string; updatedAt: string };
/** "New chat in group": the group a new chat joins when it is sent. It is kept while the person switches project. */
export type NewChatGroup = Pick<TaskGroup, "id" | "name">;

type WorkspaceState = {
	api?: WorkspaceApi;
	overview: WorkspaceOverview;
	/** False until main has sent the real overview. Before then `overview` is an empty placeholder, so "no accounts" means nothing yet. */
	ready: boolean;
	setOverview: (overview: WorkspaceOverview) => void;
	command: (command: WorkspaceCommand) => Promise<WorkspaceOverview | undefined>;
	error: string;
	setError: (error: string) => void;
	mode: WorkspaceMode;
	setMode: (mode: WorkspaceMode) => void;
	/** Code's view, kept while in Chat. */
	codeView: CodeView;
	/** Opens Code on this view. */
	setCodeView: (view: CodeView) => void;
	factoryRoute: FactoryRoute;
	/** Opens Code ▸ Factory, on an item, its tab or the new issue form when given. */
	openFactory: (route?: FactoryRoute) => void;
	/** Opens a Code thread, even one the overview hasn't listed yet (Factory has just made it). */
	openThread: (id: string) => void;
	selectedId?: string;
	select: (id?: string) => void;
	compareId?: string;
	/** Opens a comparison; a Code fan-out stays in Code. */
	openCompare: (id?: string, mode?: WorkspaceMode) => void;
	compareGroups: CompareGroup[];
	saveCompareGroup: (group: Omit<CompareGroup, "updatedAt">) => Promise<unknown>;
	removeCompareGroup: (id: string) => void;
	newChatGroup?: NewChatGroup;
	setNewChatGroup: (group?: NewChatGroup) => void;
	newChatProjectId: string;
	setNewChatProjectId: (id: string) => void;
	theme: ThemePreference;
	setTheme: (theme: ThemePreference) => void;
	resolvedTheme: "light" | "dark";
	sidebarOpen: boolean;
	setSidebarOpen: (open: boolean | ((open: boolean) => boolean)) => void;
	rightPanel?: RightPanelTab;
	setRightPanel: (tab?: RightPanelTab) => void;
	settings?: SettingsPage;
	/** The scheduled tasks page, opened from the top of the sidebar. */
	scheduled: boolean;
	openScheduled: () => void;
	/** The Pull requests page: every project's pull requests, opened from the Code sidebar under Scheduled tasks. Pull requests belong to projects, so it opens in Code mode. */
	pullRequestsPage: boolean;
	openPullRequests: () => void;
	/** The Issues page: issues from every project's GitHub repository and the connected Linear workspaces and Jira sites. It opens in Code mode, like Pull requests. */
	issuesPage: boolean;
	openIssues: () => void;
	/** The Inbox: what needs the person across every chat and agent, and Autopilot's decisions. It keeps the current mode. */
	inboxPage: boolean;
	/** Usage: cost and tokens across every harness, today's pace, what got done, and the subscription limits. It keeps the current mode. */
	usagePage: boolean;
	/** Opens Usage, on a given view when asked (the rings open Limits). */
	openUsage: (view?: UsageView) => void;
	usageView: UsageView;
	setUsageView: (view: UsageView) => void;
	openInbox: () => void;
	openSettings: (page?: SettingsPage) => void;
	/** The project the Project settings page shows. */
	settingsProjectId?: string;
	openProjectSettings: (projectId: string) => void;
	closeSettings: () => void;
	commandsOpen: boolean;
	setCommandsOpen: (open: boolean | ((open: boolean) => boolean)) => void;
	history: { back: () => void; forward: () => void; canBack: boolean; canForward: boolean };
	taskById: (id: string) => TaskOverview | undefined;
	/** The Welcome page (views/Welcome.tsx) was asked for, from the app menu or Accounts; it shows in place of a new chat. */
	welcome: boolean;
	/** Skipped this session: a new chat with no agent signed in shows the short sign-in card instead, until Phaseo restarts. */
	welcomeSkipped: boolean;
	openWelcome: () => void;
	/** Closes the Welcome page, and keeps it from coming back by itself until Phaseo restarts. */
	closeWelcome: () => void;
};

/** Fades out and removes index.html's loading screen. */
function hideSplash() {
	const splash = document.getElementById("phaseo-splash");
	if (!splash || splash.dataset.leaving) return;
	splash.dataset.leaving = "true";
	splash.addEventListener("transitionend", () => splash.remove(), { once: true });
	// transitionend doesn't fire when motion is reduced (no transition) or the window is hidden.
	window.setTimeout(() => splash.remove(), 400);
}

const WorkspaceContext = createContext<WorkspaceState | undefined>(undefined);

/** Where the window is (mode, open chat, panes) is its own in a popped-out thread's window, so it never moves the app window's. */
const useNavigationState: typeof usePersistedState = popoutThreadId ? useWindowState : usePersistedState;
const usageViews: readonly UsageView[] = ["cost", "tokens", "limits"];

export function errorText(reason: unknown) {
	return (reason instanceof Error ? reason.message : String(reason)).replace(/^Error invoking remote method '[^']+': (?:Error: )?/, "");
}

type Location = { mode: WorkspaceMode; codeView?: CodeView; factoryRoute?: FactoryRoute; selectedId?: string; compareId?: string; settings?: SettingsPage; settingsProjectId?: string; scheduled?: boolean; pullRequests?: boolean; issues?: boolean; inbox?: boolean; usage?: boolean };

export function WorkspaceProvider({ children }: { children: ReactNode }) {
	const api = window.phaseoDesktop?.workspace;
	const [placeholder] = useState(emptyOverview);
	const [overview, setOverview] = useState<WorkspaceOverview>(placeholder);
	const [ready, setReady] = useState(!api);
	const [error, setError] = useState("");
	const [mode, setModeState] = useNavigationState<WorkspaceMode>("phaseo.desktop.workspaceMode", "chat");
	const [codeView, setCodeViewState] = useNavigationState<CodeView>("phaseo.desktop.codeView", "threads");
	const [factoryRoute, setFactoryRoute] = useNavigationState<FactoryRoute>("phaseo.desktop.factoryRoute", {});
	const [selectedId, setSelectedId] = useNavigationState<string | undefined>("phaseo.desktop.selectedTask", undefined);
	const [compareId, setCompareId] = useNavigationState<string | undefined>("phaseo.desktop.selectedCompare", undefined);
	// Per window, so a pop-out's own new chat never changes the main window's chosen group.
	const [newChatGroup, setNewChatGroup] = useNavigationState<NewChatGroup | undefined>("phaseo.desktop.newChatGroup", undefined);
	const [newChatProjectId, setNewChatProjectId] = useNavigationState("phaseo.desktop.newChatProject", "");
	const [theme, setTheme] = usePersistedState<ThemePreference>("phaseo.desktop.theme", "system");
	const [resolvedTheme, setResolvedTheme] = useState<"light" | "dark">("dark");
	const [sidebarOpen, setSidebarOpen] = useNavigationState("phaseo.desktop.sidebarOpen", true);
	const [rightPanel, setRightPanel] = useNavigationState<RightPanelTab | undefined>("phaseo.desktop.rightPanel", undefined);
	const [settings, setSettingsState] = useState<SettingsPage>();
	const [scheduled, setScheduled] = useState(false);
	const [pullRequestsPage, setPullRequestsPage] = useState(false);
	const [issuesPage, setIssuesPage] = useState(false);
	const [inboxPage, setInboxPage] = useState(false);
	const [usagePage, setUsagePage] = useState(false);
	const [usageView, setUsageView] = useNavigationState<UsageView>("phaseo.desktop.usageView", "cost");
	const [settingsProjectId, setSettingsProjectId] = useState<string>();
	const [welcome, setWelcome] = useState(false);
	const [welcomeSkipped, setWelcomeSkipped] = useState(false);
	// Every navigation passes through here, so it also ends a request to see the Welcome page (openWelcome sets it after).
	const setSettings = useCallback((page?: SettingsPage) => { setSettingsState(page); setWelcome(false); if (page) { setScheduled(false); setPullRequestsPage(false); setIssuesPage(false); setInboxPage(false); setUsagePage(false); } }, []);
	const [commandsOpen, setCommandsOpen] = useState(false);
	const [navigation, setNavigation] = useState<{ entries: Location[]; index: number }>({ entries: [], index: -1 });

	useEffect(() => {
		if (!api) return;
		let initialPending = true;
		// The performance suite times startup to this mark (scripts/perf).
		void api.overview().then(value => { if (performance.getEntriesByName("phaseo:workspace-ready").length === 0) performance.mark("phaseo:workspace-ready"); if (initialPending) { setOverview(value); setReady(true); } }, reason => { if (initialPending) { setError(errorText(reason)); setReady(true); } });
		// A change can arrive before the initial read resolves. Keep the newer snapshot.
		const unsubscribe = api.onOverviewChange(value => { initialPending = false; setOverview(value); setReady(true); });
		return () => { initialPending = false; unsubscribe(); };
	}, [api]);

	// A failed startup read leaves the placeholder in place. Retry on settings
	// navigation without replacing a newer broadcast or command result.
	useEffect(() => {
		if (!api || !ready || overview !== placeholder || !settings) return;
		let active = true;
		void api.overview().then(value => {
			if (active) setOverview(current => current === placeholder ? value : current);
		}, reason => { if (active) setError(errorText(reason)); });
		return () => { active = false; };
	}, [api, ready, overview, placeholder, settings]);

	// index.html shows the logo until the workspace has loaded, so nothing (such as the sign-in card) is drawn from the placeholder.
	useEffect(() => { if (ready) hideSplash(); }, [ready]);
	useEffect(() => { const fallback = window.setTimeout(hideSplash, 10_000); return () => window.clearTimeout(fallback); }, []);

	useEffect(() => {
		const media = window.matchMedia("(prefers-color-scheme: dark)");
		const apply = () => {
			const resolved = theme === "system" ? (media.matches ? "dark" : "light") : theme;
			document.documentElement.classList.toggle("dark", resolved === "dark");
			document.documentElement.dataset.theme = resolved;
			setResolvedTheme(resolved);
		};
		apply();
		media.addEventListener("change", apply);
		return () => media.removeEventListener("change", apply);
	}, [theme]);

	const location = useMemo(() => ({ mode, ...(mode === "code" ? { codeView } : {}), ...(mode === "code" && codeView === "factory" ? { factoryRoute } : {}), selectedId, compareId, settings, ...(settings === "project" && settingsProjectId ? { settingsProjectId } : {}), ...(scheduled ? { scheduled } : {}), ...(pullRequestsPage ? { pullRequests: true } : {}), ...(issuesPage ? { issues: true } : {}), ...(inboxPage ? { inbox: true } : {}), ...(usagePage ? { usage: true } : {}) }), [mode, codeView, factoryRoute, selectedId, compareId, settings, settingsProjectId, scheduled, pullRequestsPage, issuesPage, inboxPage, usagePage]);
	useEffect(() => {
		setNavigation(previous => {
			if (JSON.stringify(previous.entries[previous.index]) === JSON.stringify(location)) return previous;
			const entries = [...previous.entries.slice(0, previous.index + 1), location].slice(-100);
			return { entries, index: entries.length - 1 };
		});
	}, [location]);
	const move = (direction: number) => {
		const target = navigation.entries[navigation.index + direction];
		if (!target) return;
		setNavigation(previous => ({ ...previous, index: previous.index + direction }));
		setModeState(target.mode); if (target.codeView) setCodeViewState(target.codeView); if (target.factoryRoute) setFactoryRoute(target.factoryRoute); setSelectedId(target.selectedId); setCompareId(target.compareId); setSettings(target.settings); setSettingsProjectId(target.settingsProjectId); setScheduled(Boolean(target.scheduled)); setPullRequestsPage(Boolean(target.pullRequests)); setIssuesPage(Boolean(target.issues)); setInboxPage(Boolean(target.inbox)); setUsagePage(Boolean(target.usage));
	};

	const command = useCallback(async (value: WorkspaceCommand) => {
		if (!api) { setError("Open the desktop application to use your local workspace."); return; }
		setError("");
		try { const state = await api.command(value); setOverview(state); return state; }
		catch (reason) {
			if (["approval", "answer", "form-answer"].includes(value.type)) throw new Error(errorText(reason), { cause: reason });
			setError(errorText(reason));
		}
	}, [api]);

	// Notifications and scheduled tasks open a chat from anywhere, including the settings page.
	useEffect(() => api?.onOpenTask(id => { if (id) { setCodeViewState("threads"); setSelectedId(id); setCompareId(undefined); setSettings(undefined); setScheduled(false); setPullRequestsPage(false); setIssuesPage(false); setInboxPage(false); setUsagePage(false); } }), [api, setSelectedId, setCompareId, setSettings, setCodeViewState]);

	// Comparisons are the chats that share a compare group, newest first.
	const compareGroups = useMemo<CompareGroup[]>(() => groupsIn(overview.tasks, task => task.group?.kind === "compare")
		.map(({ group, members }) => {
			const createdAt = group.since ?? members[0].createdAt;
			const updatedAt = members.map(task => task.updatedAt ?? createdAt).sort().at(-1)!;
			return { id: group.id, title: group.name, taskIds: members.map(task => task.id), createdAt, updatedAt };
		})
		.sort((a, b) => b.createdAt.localeCompare(a.createdAt)), [overview.tasks]);
	// Comparisons used to live only in this window's storage: once the workspace has loaded, they move into chat groups,
	// and the old list is dropped once every one of them has moved.
	const migrating = useRef(false);
	useEffect(() => {
		if (!api || !ready || migrating.current) return;
		let stored: unknown;
		try { const raw = window.localStorage.getItem(legacyCompareGroupsKey); if (!raw) return; stored = JSON.parse(raw); } catch { return; }
		migrating.current = true;
		void (async () => {
			let moved = true;
			for (const { ids, group } of compareMigration(stored, overview.tasks)) {
				try { setOverview(await api.command({ type: "set-group", ids, group, expected: null })); } catch { moved = false; }
			}
			if (moved) try { window.localStorage.removeItem(legacyCompareGroupsKey); } catch { /* Tried again next time. */ }
		})();
	}, [api, ready, overview.tasks]);
	const taskById = useCallback((id: string) => overview.tasks.find(task => task.id === id), [overview.tasks]);
	// An Orbit's chat opened from a notification, search or a link shows in Orbits, with its sidebar.
	const selectedOrbit = Boolean(selectedId && overview.tasks.find(task => task.id === selectedId)?.orbitId);
	useEffect(() => { if (selectedOrbit && mode !== "orbits") setModeState("orbits"); }, [selectedOrbit, mode, setModeState]);
	const select = useCallback((id?: string) => {
		// Every way to a fresh new chat (button, Ctrl+N, palette, menus) leaves "New chat in group", which sets its group after this.
		if (id === undefined) setNewChatGroup(undefined);
		setCompareId(undefined); setSelectedId(id); setSettings(undefined); setScheduled(false); setPullRequestsPage(false); setIssuesPage(false); setInboxPage(false); setUsagePage(false);
		const task = id ? overview.tasks.find(value => value.id === id) : undefined;
		if (task) setModeState(taskMode(task));
		// A Code thread, or a new chat in Code, shows in Threads.
		if (task ? taskMode(task) === "code" : mode === "code") setCodeViewState("threads");
	}, [overview.tasks, mode, setCompareId, setSelectedId, setModeState, setSettings, setCodeViewState, setNewChatGroup]);
	const openThread = useCallback((id: string) => {
		setCompareId(undefined); setSelectedId(id); setSettings(undefined); setScheduled(false); setPullRequestsPage(false); setIssuesPage(false); setInboxPage(false); setUsagePage(false);
		setModeState("code"); setCodeViewState("threads");
	}, [setCompareId, setSelectedId, setModeState, setSettings, setCodeViewState]);
	const openCompare = useCallback((id?: string, mode: WorkspaceMode = "chat") => { setSelectedId(undefined); setCompareId(id); setSettings(undefined); setScheduled(false); setPullRequestsPage(false); setIssuesPage(false); setInboxPage(false); setUsagePage(false); if (id) setModeState(mode); }, [setSelectedId, setCompareId, setModeState, setSettings]);
	const openScheduled = useCallback(() => { setSelectedId(undefined); setCompareId(undefined); setSettings(undefined); setPullRequestsPage(false); setIssuesPage(false); setInboxPage(false); setUsagePage(false); setScheduled(true); }, [setSelectedId, setCompareId, setSettings]);
	const openPullRequests = useCallback(() => { setSelectedId(undefined); setCompareId(undefined); setSettings(undefined); setScheduled(false); setInboxPage(false); setUsagePage(false); setIssuesPage(false); setPullRequestsPage(true); setModeState("code"); setCodeViewState("threads"); }, [setSelectedId, setCompareId, setModeState, setSettings, setCodeViewState]);
	const openIssues = useCallback(() => { setSelectedId(undefined); setCompareId(undefined); setSettings(undefined); setScheduled(false); setInboxPage(false); setUsagePage(false); setPullRequestsPage(false); setIssuesPage(true); setModeState("code"); setCodeViewState("threads"); }, [setSelectedId, setCompareId, setModeState, setSettings, setCodeViewState]);
	const openInbox = useCallback(() => { setSelectedId(undefined); setCompareId(undefined); setSettings(undefined); setScheduled(false); setPullRequestsPage(false); setIssuesPage(false); setUsagePage(false); setInboxPage(true); }, [setSelectedId, setCompareId, setSettings]);
	const openUsage = useCallback((view?: UsageView) => { setSelectedId(undefined); setCompareId(undefined); setSettings(undefined); setScheduled(false); setPullRequestsPage(false); setIssuesPage(false); setInboxPage(false); if (view) setUsageView(view); setUsagePage(true); }, [setSelectedId, setCompareId, setSettings, setUsageView]);
	const setMode = useCallback((next: WorkspaceMode) => {
		setModeState(next); setSettings(undefined); setScheduled(false); setPullRequestsPage(false); setIssuesPage(false); setInboxPage(false); setUsagePage(false);
		const task = selectedId ? overview.tasks.find(value => value.id === selectedId) : undefined;
		if (task && taskMode(task) !== next) setSelectedId(undefined);
		if (next === "code") setCompareId(undefined);
	}, [selectedId, overview.tasks, setModeState, setSelectedId, setCompareId, setSettings]);
	const setCodeView = useCallback((view: CodeView) => { setMode("code"); setCodeViewState(view); }, [setMode, setCodeViewState]);
	const openFactory = useCallback((route?: FactoryRoute) => { setMode("code"); setCodeViewState("factory"); if (route) setFactoryRoute(route); }, [setMode, setCodeViewState, setFactoryRoute]);

	// A popped-out thread opens Settings and Usage in the app window (right-pane surfaces go to RightPanel).
	useEffect(() => popoutThreadId ? undefined : window.phaseoDesktop?.threadWindows?.onOpenPage(page => {
		if ("pane" in page) return;
		if ("usage" in page) { openUsage(usageViews.find(view => view === page.usage)); return; }
		if (page.settings === "project" && page.projectId) setSettingsProjectId(page.projectId);
		setSettings(page.settings as SettingsPage);
	}), [openUsage, setSettings]);

	const value: WorkspaceState = {
		api, overview, ready, setOverview, command, error, setError,
		mode, setMode, codeView, setCodeView, factoryRoute, openFactory, openThread, selectedId, select, compareId, openCompare,
		compareGroups,
		saveCompareGroup: group => command({ type: "set-group", ids: group.taskIds, group: { id: group.id, name: cleanGroupName(group.title, "Model comparison"), kind: "compare" } }),
		removeCompareGroup: id => { if (compareId === id) setCompareId(undefined); void command({ type: "ungroup", groupId: id }); },
		newChatGroup, setNewChatGroup,
		newChatProjectId, setNewChatProjectId,
		theme, setTheme, resolvedTheme,
		sidebarOpen, setSidebarOpen,
		rightPanel, setRightPanel,
		scheduled, openScheduled,
		pullRequestsPage, openPullRequests,
		issuesPage, openIssues,
		inboxPage, openInbox, usagePage, openUsage, usageView, setUsageView,
		settings, openSettings: page => setSettings(page ?? "general"), closeSettings: () => setSettings(undefined),
		settingsProjectId, openProjectSettings: id => { setSettingsProjectId(id); setSettings("project"); },
		commandsOpen, setCommandsOpen,
		history: { back: () => move(-1), forward: () => move(1), canBack: navigation.index > 0, canForward: navigation.index < navigation.entries.length - 1 },
		taskById,
		welcome, welcomeSkipped,
		openWelcome: () => { select(undefined); setWelcome(true); },
		closeWelcome: () => { setWelcome(false); setWelcomeSkipped(true); },
	};
	if (popoutThreadId) {
		// The window shows its one thread. Other chats open where they live; pages open in the app window.
		const thread = popoutThreadId, task = overview.tasks.find(value => value.id === thread);
		const elsewhere = (id?: string) => { if (id && id !== thread) threadWindows.reveal(id); };
		const page = (value: Parameters<NonNullable<Window["phaseoDesktop"]>["threadWindows"]["openPage"]>[0]) => void window.phaseoDesktop?.threadWindows.openPage(value).catch(() => undefined);
		Object.assign(value, {
			selectedId: thread, compareId: undefined, mode: task?.projectId ? "code" : "chat", codeView: "threads", settings: undefined, scheduled: false, pullRequestsPage: false, issuesPage: false, inboxPage: false, usagePage: false, welcome: false,
			select: elsewhere, openThread: elsewhere,
			openSettings: (settings?: SettingsPage) => page({ settings: settings ?? "general" }),
			openProjectSettings: (projectId: string) => page({ settings: "project", projectId }),
			openUsage: (usage?: UsageView) => page({ usage: usage ?? "cost" }),
		} satisfies Partial<WorkspaceState>);
	}
	return <WorkspaceContext value={value}>{children}</WorkspaceContext>;
}

export function useWorkspace() {
	const value = useContext(WorkspaceContext);
	if (!value) throw new Error("useWorkspace must be used inside WorkspaceProvider");
	return value;
}

/** For components that also render outside the workspace, such as message previews and tests. */
export function useOptionalWorkspace() { return useContext(WorkspaceContext); }

/** Phaseo accounts that can currently call the gateway. */
export function usablePhaseoAccounts(overview: WorkspaceOverview) {
	return overview.accounts.filter(account => account.harness === "phaseo" && account.configured && !account.archived && (!account.oauthExpiresAt || Date.parse(account.oauthExpiresAt) > Date.now()));
}
