/** How long the hold outlasts the last working chat, so back-to-back runs (a queue, the next scheduled task) don't let the computer sleep in between. */
export const keepAwakeGraceMs = 60_000;

type Timer = ReturnType<typeof setTimeout>;

/**
 * Settings → Maintenance → Keep the computer awake while agents work: one power-save blocker (Electron's
 * "prevent-app-suspension") held while `wanted` is true and for a grace period after it turns false; true again inside the
 * grace keeps the same blocker. Holds at most one id at a time and stops exactly the id it started; `close` releases it at
 * once, for quitting. Closing a laptop lid still puts it to sleep.
 */
export class KeepAwake {
	private id: number | undefined;
	private release: Timer | undefined;
	private closed = false;
	constructor(private readonly deps: { start: () => number; stop: (id: number) => void; graceMs?: number; setTimer?: (run: () => void, ms: number) => Timer; clearTimer?: (timer: Timer) => void }) {}
	get holding() { return this.id !== undefined; }
	update(wanted: boolean) {
		if (this.closed) return;
		if (wanted) {
			this.cancelRelease();
			if (this.id === undefined) this.id = this.deps.start();
			return;
		}
		if (this.id === undefined || this.release) return;
		const timer: Timer = (this.deps.setTimer ?? ((run, ms) => setTimeout(run, ms)))(() => { this.release = undefined; this.stop(); }, this.deps.graceMs ?? keepAwakeGraceMs);
		(timer as { unref?: () => void }).unref?.();
		this.release = timer;
	}
	close() { this.closed = true; this.cancelRelease(); this.stop(); }
	private cancelRelease() { if (this.release) { (this.deps.clearTimer ?? clearTimeout)(this.release); this.release = undefined; } }
	private stop() { const id = this.id; this.id = undefined; if (id !== undefined) this.deps.stop(id); }
}
