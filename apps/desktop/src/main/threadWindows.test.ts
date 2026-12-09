import { EventEmitter } from "node:events";
import { describe, expect, it, vi } from "vitest";
import { fitThreadWindowBounds, threadWindowRequest, ThreadWindows, type ThreadWindow, type ThreadWindowBounds } from "./threadWindows";
import { validThreadWindowPage } from "../shared/desktop";

class FakeWindow extends EventEmitter implements ThreadWindow {
	destroyed = false; minimized = false; shown = 0; focused = 0;
	constructor(readonly taskId: string, public bounds: ThreadWindowBounds) { super(); }
	show() { this.shown++; }
	focus() { this.focused++; }
	restore() { this.minimized = false; }
	isMinimized() { return this.minimized; }
	isDestroyed() { return this.destroyed; }
	getNormalBounds() { return this.bounds; }
	close() { this.emit("close"); this.destroyed = true; this.emit("closed"); }
}

const display = { x: 0, y: 0, width: 1920, height: 1040 };
function setup(saved: Record<string, unknown> = {}) {
	const created: FakeWindow[] = [];
	const changes: string[][] = [];
	const save = vi.fn();
	const windows = new ThreadWindows({
		create: (taskId, bounds) => { const window = new FakeWindow(taskId, { x: 100, y: 100, width: 820, height: 760, ...bounds }); created.push(window); return window; },
		displays: () => [display],
		load: () => saved,
		save,
		changed: ids => changes.push(ids),
	});
	return { windows, created, changes, save };
}

describe("thread windows", () => {
	it("opens one window per thread and focuses it when asked again", () => {
		const { windows, created, changes } = setup();
		expect(windows.open("a")).toBe("opened");
		expect(windows.open("a")).toBe("focused");
		expect(created).toHaveLength(1);
		expect(created[0].focused).toBe(1);
		expect(windows.ids()).toEqual(["a"]);
		expect(changes).toEqual([["a"]]);
	});

	it("restores a minimised window before focusing it", () => {
		const { windows, created } = setup();
		windows.open("a"); created[0].minimized = true;
		windows.open("a");
		expect(created[0].minimized).toBe(false);
		expect(created[0].shown).toBe(1);
	});

	it("brings the thread back when its window closes, and remembers where it was", () => {
		const { windows, created, changes, save } = setup();
		windows.open("a");
		created[0].bounds = { x: 300, y: 200, width: 700, height: 600 };
		created[0].close();
		expect(windows.ids()).toEqual([]);
		expect(windows.has("a")).toBe(false);
		expect(changes.at(-1)).toEqual([]);
		expect(save).toHaveBeenLastCalledWith(expect.objectContaining({ threads: { a: { x: 300, y: 200, width: 700, height: 600 } }, last: { x: 300, y: 200, width: 700, height: 600 } }));
		windows.open("a");
		expect(created[1].bounds).toEqual({ x: 300, y: 200, width: 700, height: 600 });
	});

	it("gives a new thread the last size but lets the system place it", () => {
		const { windows, created } = setup({ last: { x: 300, y: 200, width: 700, height: 600 } });
		windows.open("b");
		expect(created[0].bounds).toEqual({ x: 100, y: 100, width: 700, height: 600 });
	});

	it("drops a remembered position that is no longer on any screen", () => {
		const { windows, created } = setup({ threads: { a: { x: 5000, y: 3000, width: 700, height: 600 } } });
		windows.open("a");
		expect(created[0].bounds).toEqual({ x: 100, y: 100, width: 700, height: 600 });
	});

	it("ignores remembered bounds that are not numbers", () => {
		const { windows, created } = setup({ threads: { a: { x: "1", y: 2, width: 700, height: 600 } }, last: "nope" });
		windows.open("a");
		expect(created[0].bounds).toEqual({ x: 100, y: 100, width: 820, height: 760 });
	});

	it("closes one window, or every window when the app window goes", () => {
		const { windows, created } = setup();
		windows.open("a"); windows.open("b");
		expect(windows.close("a")).toBe(true);
		expect(windows.close("a")).toBe(false);
		expect(created[0].destroyed).toBe(true);
		windows.closeAll();
		expect(created[1].destroyed).toBe(true);
		expect(windows.ids()).toEqual([]);
	});

	it("keeps the remembered places to a bounded list", () => {
		const { windows, created, save } = setup();
		for (let index = 0; index < 60; index++) { windows.open(`t${index}`); created[index].close(); }
		const saved = save.mock.lastCall![0] as { threads: Record<string, unknown> };
		expect(Object.keys(saved.threads)).toHaveLength(40);
		expect(saved.threads.t59).toBeDefined();
		expect(saved.threads.t0).toBeUndefined();
	});

	it("finds the window for a thread", () => {
		const { windows, created } = setup();
		windows.open("a");
		expect(windows.window("a")).toBe(created[0]);
		expect(windows.window("b")).toBeUndefined();
	});
});

describe("fitThreadWindowBounds", () => {
	it("keeps bounds whose top edge shows on a screen", () => {
		expect(fitThreadWindowBounds({ x: 1800, y: 900, width: 700, height: 600 }, [display])).toEqual({ x: 1800, y: 900, width: 700, height: 600 });
	});
	it("shrinks a window bigger than every screen", () => {
		expect(fitThreadWindowBounds({ x: 0, y: 0, width: 4000, height: 3000 }, [display])).toEqual({ x: 0, y: 0, width: 1920, height: 1040 });
	});
	it("keeps the size but not the place when the title bar would be off screen", () => {
		expect(fitThreadWindowBounds({ x: 100, y: -500, width: 700, height: 600 }, [display])).toEqual({ width: 700, height: 600 });
	});
});

describe("validThreadWindowPage", () => {
	it("passes Settings and Usage pages a popped-out thread asks the app window for", () => {
		expect(validThreadWindowPage({ settings: "mcp" })).toEqual({ settings: "mcp" });
		expect(validThreadWindowPage({ settings: "project", projectId: "p1" })).toEqual({ settings: "project", projectId: "p1" });
		expect(validThreadWindowPage({ usage: "limits" })).toEqual({ usage: "limits" });
	});
	it("refuses anything else", () => {
		for (const value of [undefined, "mcp", {}, { settings: "../x" }, { settings: "A" }, { usage: 3 }, { settings: "x".repeat(41) }]) expect(validThreadWindowPage(value)).toBeUndefined();
		expect(validThreadWindowPage({ settings: "project", projectId: 5 })).toEqual({ settings: "project" });
	});
});

describe("threadWindowRequest", () => {
	function request(tasks: string[] = ["a"]) {
		const { windows, created } = setup();
		const reveal = vi.fn(), openPage = vi.fn();
		const deps = { windows, taskExists: (id: string) => tasks.includes(id), shuttingDown: () => false, reveal, openPage };
		return { windows, created, reveal, openPage, deps, tasks };
	}
	it("opens and reveals only chats that exist", () => {
		const { deps, windows, reveal } = request();
		expect(threadWindowRequest("open", "a", deps)).toEqual(["a"]);
		expect(() => threadWindowRequest("open", "gone", deps)).toThrow("This chat could not be found.");
		expect(() => threadWindowRequest("reveal", "gone", deps)).toThrow("This chat could not be found.");
		expect(windows.ids()).toEqual(["a"]);
		threadWindowRequest("reveal", "a", deps);
		expect(reveal).toHaveBeenCalledWith("a");
	});
	it("closes a window after its chat was deleted", () => {
		const { deps, windows, created, tasks } = request();
		threadWindowRequest("open", "a", deps);
		tasks.length = 0;
		expect(threadWindowRequest("close", "a", deps)).toEqual([]);
		expect(created[0].destroyed).toBe(true);
		expect(windows.ids()).toEqual([]);
	});
	it("brings back a window after its chat was deleted, showing the app window without it", () => {
		const { deps, created, reveal, tasks } = request();
		threadWindowRequest("open", "a", deps);
		tasks.length = 0;
		expect(threadWindowRequest("bring-back", "a", deps)).toEqual([]);
		expect(created[0].destroyed).toBe(true);
		expect(reveal).toHaveBeenCalledWith(undefined);
	});
	it("brings back a live chat into the app window", () => {
		const { deps, reveal } = request();
		threadWindowRequest("open", "a", deps);
		expect(threadWindowRequest("bring-back", "a", deps)).toEqual([]);
		expect(reveal).toHaveBeenCalledWith("a");
	});
	it("does not open windows while shutting down, and refuses bad requests", () => {
		const { deps, windows, openPage } = request();
		expect(threadWindowRequest("open", "a", { ...deps, shuttingDown: () => true })).toEqual([]);
		expect(windows.ids()).toEqual([]);
		expect(() => threadWindowRequest("close", 5, deps)).toThrow("This chat could not be found.");
		expect(() => threadWindowRequest("explode", "a", deps)).toThrow("Unknown window request.");
		expect(() => threadWindowRequest("open-page", { settings: "../x" }, deps)).toThrow("Unknown page.");
		threadWindowRequest("open-page", { usage: "cost" }, deps);
		expect(openPage).toHaveBeenCalledWith({ usage: "cost" });
	});
});

describe("validThreadWindowPage pane requests", () => {
	it("passes the right-pane surfaces a pop-out hands to the app window", () => {
		expect(validThreadWindowPage({ pane: "diff", taskId: "t1", messageId: "m1", path: "src/a.ts" })).toEqual({ pane: "diff", taskId: "t1", messageId: "m1", path: "src/a.ts" });
		expect(validThreadWindowPage({ pane: "diff", taskId: "t1", messageId: "m1" })).toEqual({ pane: "diff", taskId: "t1", messageId: "m1" });
		expect(validThreadWindowPage({ pane: "file", taskId: "t1", projectId: "p1", path: "README.md", line: 4 })).toEqual({ pane: "file", taskId: "t1", projectId: "p1", path: "README.md", line: 4 });
		expect(validThreadWindowPage({ pane: "pull", taskId: "t1", number: 12 })).toEqual({ pane: "pull", taskId: "t1", number: 12 });
		expect(validThreadWindowPage({ pane: "pull", taskId: "t1" })).toEqual({ pane: "pull", taskId: "t1" });
	});
	it("refuses malformed ones", () => {
		for (const value of [
			{ pane: "terminal", taskId: "t1" }, { pane: "diff", taskId: "", messageId: "m1" }, { pane: "diff", taskId: "t1" },
			{ pane: "file", taskId: "t1", projectId: "p1" }, { pane: "file", taskId: "t1", path: "a" }, { pane: "pull", taskId: "t1", number: -1 },
			{ pane: "pull", taskId: "t1", number: 1.5 }, { pane: "diff", taskId: "x".repeat(201), messageId: "m1" },
		]) expect(validThreadWindowPage(value)).toBeUndefined();
		expect(validThreadWindowPage({ pane: "file", taskId: "t1", projectId: "p1", path: "a", line: 0 })).toEqual({ pane: "file", taskId: "t1", projectId: "p1", path: "a" });
	});
});
