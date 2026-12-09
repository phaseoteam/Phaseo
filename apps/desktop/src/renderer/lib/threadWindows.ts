import { useSyncExternalStore } from "react";
import { showToast } from "../components/ui/toast";

/** The thread this window shows on its own, when it is a popped-out thread's window (main.ts loads it with `?thread=`). */
export const popoutThreadId: string | undefined = (() => {
	try { return new URLSearchParams(window.location.search).get("thread") || undefined; } catch { return undefined; }
})();

let ids: ReadonlySet<string> = new Set();
const listeners = new Set<() => void>();
let started = false;
const update = (next: string[]) => {
	if (next.length === ids.size && next.every(id => ids.has(id))) return;
	ids = new Set(next);
	for (const listener of listeners) listener();
};
function subscribe(listener: () => void) {
	if (!started) {
		started = true;
		const api = window.phaseoDesktop?.threadWindows;
		if (api) { api.onChange(update); void api.list().then(update, () => undefined); }
	}
	listeners.add(listener);
	return () => { listeners.delete(listener); };
}

/** The threads open in their own windows, kept up to date across every window. */
export function usePoppedOutThreads() {
	return useSyncExternalStore(subscribe, () => ids);
}

const run = (call: (api: NonNullable<Window["phaseoDesktop"]>["threadWindows"]) => Promise<string[]>, failed: string) => {
	const api = window.phaseoDesktop?.threadWindows;
	if (!api) return;
	void call(api).then(update, (reason: unknown) => showToast("error", failed, reason instanceof Error ? reason.message.replace(/^Error invoking remote method '[^']+': (?:Error: )?/, "") : undefined));
};

/** Pop out, bring back and the rest, from any window. */
export const threadWindows = {
	popOut: (taskId: string) => run(api => api.open(taskId), "Could not open the chat in its own window"),
	/** Closes the thread's window; the app window shows the thread again. */
	close: (taskId: string) => run(api => api.close(taskId), "Could not close the chat's window"),
	/** Closes the thread's window and opens the thread in the app window. */
	bringBack: (taskId: string) => run(api => api.bringBack(taskId), "Could not bring the chat back"),
	/** Shows a chat: in its own window when popped out, else in the app window. */
	reveal: (taskId: string) => run(api => api.reveal(taskId), "Could not open the chat"),
};
