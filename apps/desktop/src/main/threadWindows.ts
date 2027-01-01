import { validThreadWindowPage, type ThreadWindowPage } from "../shared/desktop";

/** A thread popped out into its own window: one window per thread, its place remembered for next time. */
export type ThreadWindowBounds = { x: number; y: number; width: number; height: number };
type Size = { width: number; height: number };
type Placement = Partial<ThreadWindowBounds> & Size;

/** What ThreadWindows needs of a BrowserWindow, so the logic is testable without Electron. */
export type ThreadWindow = {
	show(): void;
	focus(): void;
	restore(): void;
	isMinimized(): boolean;
	isDestroyed(): boolean;
	getNormalBounds(): ThreadWindowBounds;
	close(): void;
	once(event: "close" | "closed", listener: () => void): unknown;
};

type Saved = { threads: Record<string, ThreadWindowBounds>; last?: ThreadWindowBounds };
export type ThreadWindowsDeps = {
	/** Makes and shows the window for a thread; `bounds` is its remembered place, or just a size. */
	create: (taskId: string, bounds?: Placement) => ThreadWindow;
	/** The screens' work areas. */
	displays: () => ThreadWindowBounds[];
	load: () => unknown;
	save: (saved: Saved) => void;
	/** The popped-out threads, after one opens or closes. */
	changed: (taskIds: string[]) => void;
};

/** How many threads' places are remembered. */
const rememberedLimit = 40;
const minimum = { width: 480, height: 400 };
/** How much of the title bar must show on a screen for a remembered place to be used. */
const titleBar = { height: 40, width: 120 };

const isBounds = (value: unknown): value is ThreadWindowBounds => {
	if (!value || typeof value !== "object") return false;
	const { x, y, width, height } = value as Record<string, unknown>;
	return [x, y, width, height].every(part => typeof part === "number" && Number.isFinite(part)) && (width as number) > 0 && (height as number) > 0;
};

/** Bounds that fit the screens: the size kept within the largest screen, and the place only if its title bar is on one. */
export function fitThreadWindowBounds(bounds: ThreadWindowBounds, displays: ThreadWindowBounds[]): Placement {
	const widest = Math.max(minimum.width, ...displays.map(display => display.width)), tallest = Math.max(minimum.height, ...displays.map(display => display.height));
	const width = Math.round(Math.min(widest, Math.max(minimum.width, bounds.width))), height = Math.round(Math.min(tallest, Math.max(minimum.height, bounds.height)));
	const visible = displays.some(display => bounds.y >= display.y && bounds.y + titleBar.height <= display.y + display.height
		&& bounds.x + width - titleBar.width >= display.x && bounds.x + titleBar.width <= display.x + display.width);
	return visible ? { x: Math.round(bounds.x), y: Math.round(bounds.y), width, height } : { width, height };
}

export class ThreadWindows {
	private readonly windows = new Map<string, ThreadWindow>();
	private saved: Saved;

	constructor(private readonly deps: ThreadWindowsDeps) {
		this.saved = ThreadWindows.read(deps.load());
	}

	private static read(raw: unknown): Saved {
		const value = raw && typeof raw === "object" ? raw as Record<string, unknown> : {};
		const threads: Record<string, ThreadWindowBounds> = {};
		if (value.threads && typeof value.threads === "object") for (const [id, bounds] of Object.entries(value.threads)) if (isBounds(bounds)) threads[id] = bounds;
		return { threads, ...isBounds(value.last) ? { last: value.last } : {} };
	}

	ids() { return [...this.windows.keys()]; }
	has(taskId: string) { return this.windows.has(taskId); }
	window(taskId: string) { const window = this.windows.get(taskId); return window && !window.isDestroyed() ? window : undefined; }

	/** Opens the thread's window, or brings it to the front when it is already open. */
	open(taskId: string): "opened" | "focused" {
		const existing = this.window(taskId);
		if (existing) {
			if (existing.isMinimized()) existing.restore();
			existing.show(); existing.focus();
			return "focused";
		}
		const remembered = this.saved.threads[taskId];
		const displays = this.deps.displays();
		const placement = remembered ? fitThreadWindowBounds(remembered, displays) : this.saved.last ? (({ width, height }) => ({ width, height }))(fitThreadWindowBounds(this.saved.last, displays)) : undefined;
		const window = this.deps.create(taskId, placement);
		this.windows.set(taskId, window);
		// The place is read as the window closes; after "closed" it is gone.
		window.once("close", () => { if (!window.isDestroyed()) this.remember(taskId, window.getNormalBounds()); });
		window.once("closed", () => { if (this.windows.get(taskId) === window) { this.windows.delete(taskId); this.deps.changed(this.ids()); } });
		this.deps.changed(this.ids());
		return "opened";
	}

	/** Closes the thread's window, which brings the thread back to the main window. */
	close(taskId: string) {
		const window = this.window(taskId);
		if (!window) return false;
		// It counts as back at once, though the window takes a moment to go.
		this.windows.delete(taskId);
		this.deps.changed(this.ids());
		window.close();
		return true;
	}

	closeAll() { for (const id of this.ids()) this.close(id); }

	private remember(taskId: string, bounds: ThreadWindowBounds) {
		if (!isBounds(bounds)) return;
		const threads = { ...this.saved.threads };
		delete threads[taskId];
		threads[taskId] = bounds;
		const ids = Object.keys(threads);
		for (const id of ids.slice(0, Math.max(0, ids.length - rememberedLimit))) delete threads[id];
		this.saved = { threads, last: bounds };
		try { this.deps.save(this.saved); } catch { /* A place that isn't saved is only forgotten. */ }
	}
}

export type ThreadWindowRequestDeps = {
	windows: ThreadWindows;
	taskExists: (taskId: string) => boolean;
	shuttingDown: () => boolean;
	/** Shows a chat in the app window (or its own window when popped out); no chat just shows the app window. */
	reveal: (taskId: string | undefined) => void;
	openPage: (page: ThreadWindowPage) => void;
};

/**
 * A window's pop-out request (desktop:thread-window). Close and Bring back work on a chat that has gone, so a
 * popped-out chat deleted from the app window can still close; opening or showing one needs the chat.
 */
export function threadWindowRequest(action: unknown, taskId: unknown, deps: ThreadWindowRequestDeps): string[] | undefined {
	const { windows } = deps;
	if (action === "list") return windows.ids();
	if (action === "open-page") {
		const page = validThreadWindowPage(taskId);
		if (!page) throw new Error("Unknown page.");
		deps.openPage(page);
		return undefined;
	}
	if (typeof taskId !== "string") throw new Error("This chat could not be found.");
	const exists = deps.taskExists(taskId);
	if (action === "close") windows.close(taskId);
	else if (action === "bring-back") { windows.close(taskId); deps.reveal(exists ? taskId : undefined); }
	else if (action === "open" || action === "reveal") {
		if (!exists) throw new Error("This chat could not be found.");
		if (action === "reveal") deps.reveal(taskId);
		else if (!deps.shuttingDown()) windows.open(taskId);
	}
	else throw new Error("Unknown window request.");
	return windows.ids();
}
