import type { UserBrowserStatus } from "./userBrowser";
import type { BrowserDownload, BrowserDownloadCommand } from "./browserDownloads";
import type { KeybindingEntry } from "./keybindings";
import type { BrowserAgentTabOpened, BrowserCapture, BrowserCommand, BrowserKey, BrowserLocalServer, BrowserOpenTab, BrowserPick, BrowserRecording, BrowserState } from "./browser";
import type { WorkspaceApi } from "./workspace";
import type { DiagnosticsApi } from "./diagnostics";
import type { MaintenanceApi } from "./maintenance";
import type { FactoryApi } from "./factory/types";
import type { DesktopAnalyticsMessage } from "./analytics";

export type DesktopRuntimeInfo = {
	platform: NodeJS.Platform;
	version: string;
	isPackaged: boolean;
	/** The commit the app was built from, when the build knew it. */
	commit?: string;
};

export type DesktopWindowState = {
	isFocused: boolean;
	isFullScreen: boolean;
	isMaximized: boolean;
};

export type DesktopWindowAction = "close" | "minimize" | "toggle-maximize";
export type DesktopAppAction =
	| "copy"
	| "cut"
	| "paste"
	| "quit"
	| "reload"
	| "select-all"
	| "toggle-full-screen"
	| "zoom-in"
	| "zoom-out"
	| "zoom-reset";

export type DesktopUpdateState = {
	status: "checking" | "available" | "downloading" | "ready" | "unavailable" | "unsupported" | "error";
	version?: string;
	message?: string;
};

export type PhaseoDesktopApi = {
	analytics: (message: DesktopAnalyticsMessage) => Promise<void>;
	readonly platform: NodeJS.Platform;
	workspace: WorkspaceApi;
	/** Code ▸ Factory: work items, their stages and runs (see shared/factory/types.ts). */
	factory: FactoryApi;
	browserDownload: (command: BrowserDownloadCommand) => Promise<BrowserDownload[]>;
	onBrowserDownloads: (listener: (downloads: BrowserDownload[]) => void) => () => void;
	browser: (command: BrowserCommand) => Promise<BrowserState | undefined>;
	onBrowserOpenTab: (listener: (request: BrowserOpenTab) => void) => () => void;
	onBrowserState: (listener: (state: BrowserState) => void) => () => void;
	/** Holding the quit shortcut (Settings → Chat → Quitting): shows how long is left, and hides when let go. */
	onQuitHold: (listener: (state: QuitHoldState) => void) => () => void;
	/** Screenshot of a tab's page, also copied to the clipboard. */
	browserCapture: (id: string) => Promise<BrowserCapture>;
	/** Lets the person click an element on the page; undefined when cancelled. Pass cancel to stop a pick in progress. */
	browserPick: (id: string, cancel?: boolean) => Promise<BrowserPick | undefined>;
	browserLocalServers: () => Promise<BrowserLocalServer[]>;
	/** Whether a local address answers HTTP yet (only addresses on this computer). */
	browserProbe: (url: string) => Promise<boolean>;
	/** A stream id for recording a tab's page with getUserMedia (chromeMediaSource "tab"); valid for ten seconds. */
	browserRecordingSource: (id: string) => Promise<string>;
	/** Saves a recording (MP4 or WebM) in the app's recordings folder. */
	browserRecordingSave: (mimeType: string, data: Uint8Array) => Promise<BrowserRecording>;
	/** Shows a saved recording in the file manager. */
	browserRecordingReveal: (path: string) => Promise<void>;
	/** Deletes a browser profile's cookies, site storage and cache (Settings → Browser, after the person confirms). */
	browserProfileClear: (profile: string) => Promise<void>;
	/** Your browser (Settings → Browser): status, pairing a browser with a code, forgetting one, and copying out the extension. */
	userBrowser: (command: { type: "status" | "pair" | "cancel-pairing" | "setup" | "connect-app" } | { type: "forget"; keyId: string } | { type: "forget-app"; id: string }) => Promise<UserBrowserStatus>;
	onUserBrowserStatus: (listener: (status: UserBrowserStatus) => void) => () => void;
	/** A page an agent opened in one of a chat's browser tabs. */
	onBrowserAgentTab: (listener: (tab: BrowserAgentTabOpened) => void) => () => void;
	/** An agent asks the window to start or stop recording a tab; the window answers with browserAgentRecorded. */
	onBrowserAgentRecord: (listener: (request: { requestId: string; action: "start" | "stop"; tabId: string; url: string }) => void) => () => void;
	browserAgentRecorded: (requestId: string, recording?: BrowserRecording, error?: string) => Promise<void>;
	/** An app shortcut pressed while a page had focus. */
	onBrowserKey: (listener: (key: BrowserKey) => void) => () => void;
	/** The mouse's back and forward buttons, or a macOS swipe, outside a browser page. */
	onNavigate: (listener: (direction: "back" | "forward") => void) => () => void;
	getRuntimeInfo: () => Promise<DesktopRuntimeInfo>;
	getWindowState: () => Promise<DesktopWindowState>;
	performWindowAction: (action: DesktopWindowAction) => Promise<void>;
	/** Threads popped out into their own windows. Each call answers with the popped-out threads' ids. */
	threadWindows: {
		list: () => Promise<string[]>;
		/** Opens the thread in its own window, or brings that window forward. */
		open: (taskId: string) => Promise<string[]>;
		/** Closes the thread's window; the app window shows the thread again. */
		close: (taskId: string) => Promise<string[]>;
		/** Closes the thread's window and opens the thread in the app window, in front. */
		bringBack: (taskId: string) => Promise<string[]>;
		/** Shows a chat: its own window when popped out, else the app window, in front. */
		reveal: (taskId: string) => Promise<string[]>;
		onChange: (listener: (taskIds: string[]) => void) => () => void;
		/** From a popped-out thread: opens a page of Settings or Usage in the app window. */
		openPage: (page: ThreadWindowPage) => Promise<void>;
		onOpenPage: (listener: (page: ThreadWindowPage) => void) => () => void;
	};
	performAppAction: (action: DesktopAppAction) => Promise<void>;
	/** keybindings.json: the person's own shortcuts. */
	keybindings: {
		get: () => Promise<KeybindingsState>;
		save: (entries: KeybindingEntry[]) => Promise<KeybindingsState>;
		open: () => Promise<void>;
		onChange: (listener: (state: KeybindingsState) => void) => () => void;
	};
	/** Settings → Diagnostics: the app's processes, their recent resource use and its local trace file. */
	diagnostics: DiagnosticsApi;
	/** Settings → Maintenance: storage retention and the licence notices. */
	maintenance: MaintenanceApi;
	checkForUpdates: () => Promise<DesktopUpdateState>;
	installUpdate: () => Promise<void>;
	onWindowStateChange: (listener: (state: DesktopWindowState) => void) => () => void;
	onUpdateStateChange: (listener: (state: DesktopUpdateState) => void) => () => void;
	openExternal: (url: string) => Promise<boolean>;
	/** Where a dropped or pasted file is on disk; empty for one with no file behind it (a pasted screenshot). */
	pathForFile?: (file: File) => string;
	/** The unread count on the dock or launcher icon; Windows shows `overlay`, a PNG data URL the renderer draws, on the taskbar button. */
	setBadge: (count: number, overlay?: string) => Promise<void>;
};

/**
 * A right-pane surface a popped-out thread opens in the app window, beside its chat there: a turn's diff, a project
 * file, or a pull request (no number: the chat's linked list).
 */
export type ThreadWindowPane = { pane: "diff"; taskId: string; messageId: string; path?: string } | { pane: "file"; taskId: string; projectId: string; path: string; line?: number } | { pane: "pull"; taskId: string; number?: number };
/** A page a popped-out thread opens in the app window. */
export type ThreadWindowPage = { settings: string; projectId?: string } | { usage: string } | ThreadWindowPane;

function validThreadWindowPane({ pane, taskId, messageId, projectId, path, line, number }: Record<string, unknown>): ThreadWindowPane | undefined {
	const id = (part: unknown): part is string => typeof part === "string" && part.length > 0 && part.length <= 200;
	const count = (part: unknown): part is number => typeof part === "number" && Number.isSafeInteger(part) && part > 0;
	const file = (part: unknown): part is string => typeof part === "string" && part.length > 0 && part.length <= 4096 && !part.includes("\0");
	if (!id(taskId)) return undefined;
	if (pane === "diff" && id(messageId)) return { pane, taskId, messageId, ...file(path) ? { path } : {} };
	if (pane === "file" && id(projectId) && file(path)) return { pane, taskId, projectId, path, ...count(line) ? { line } : {} };
	if (pane === "pull" && (number === undefined || count(number))) return { pane, taskId, ...count(number) ? { number } : {} };
	return undefined;
}

/** Checks a page request from a window: page names are short lowercase words. */
export function validThreadWindowPage(value: unknown): ThreadWindowPage | undefined {
	if (!value || typeof value !== "object") return undefined;
	if ("pane" in value) return validThreadWindowPane(value as Record<string, unknown>);
	const { settings, usage, projectId } = value as Record<string, unknown>;
	const name = (part: unknown) => typeof part === "string" && /^[a-z-]{1,40}$/.test(part);
	if (name(settings)) return { settings: settings as string, ...typeof projectId === "string" && projectId.length > 0 && projectId.length <= 200 ? { projectId } : {} };
	if (name(usage)) return { usage: usage as string };
	return undefined;
}

/** A hold of the quit shortcut: started (quits after ms), let go early, or done. */
export type QuitHoldState = { state: "holding"; ms: number } | { state: "cancelled" } | { state: "quitting" };

export const ALLOWED_EXTERNAL_HOSTS = new Set([
	"phaseo.app",
	"docs.phaseo.app",
	"github.com",
]);

export function isAllowedExternalUrl(value: string): boolean {
	try {
		const url = new URL(value);
		return url.protocol === "https:" && ALLOWED_EXTERNAL_HOSTS.has(url.hostname);
	} catch {
		return false;
	}
}

export type KeybindingsState = { entries: KeybindingEntry[]; path: string; error?: string };
