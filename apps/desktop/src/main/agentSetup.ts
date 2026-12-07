import type { AgentInstallProgress, AgentSetupState, SetupHarness } from "../shared/workspace";
import type { AntigravityInstallation } from "./antigravityLaunch";
import { antigravityVersionAtLeast, minimumAntigravityVersion, minimumUsageVersion } from "./antigravityLaunch";
import type { AntigravityRelease, InstallProgress } from "./antigravityInstallation";
import { vendorCliNames } from "./vendorCliInstall";

export const setupHarnesses: readonly SetupHarness[] = ["claude", "codex", "antigravity"];
export const isSetupHarness = (value: unknown): value is SetupHarness => setupHarnesses.includes(value as SetupHarness);

/** What the Welcome page's checks and installs run on; main passes the real ones, tests pass fakes. */
export type AgentSetupDeps = {
	/** The installed CLI's version; throws when it isn't installed. */
	version: (harness: SetupHarness) => Promise<string>;
	/** Which agy runs (PATH or Phaseo's copy); throws when there is none. */
	antigravity: () => Promise<AntigravityInstallation>;
	signedIn: (harness: SetupHarness) => Promise<boolean>;
	latestAntigravity: () => Promise<AntigravityRelease | undefined>;
	runScript: (harness: SetupHarness, signal: AbortSignal) => Promise<void>;
	installManaged: (release: AntigravityRelease, signal: AbortSignal, onProgress: (progress: InstallProgress) => void) => Promise<unknown>;
	/** Forgets cached lookups (PATH, versions) after an install, so the new CLI is found. */
	refresh?: () => void;
};

const message = (error: unknown, fallback: string) => error instanceof Error && error.message ? error.message : fallback;
/** Whether `latest` is a newer x.y.z than `installed`. */
const older = (installed: string | undefined, latest: string | undefined) => {
	const parts = installed?.split(".").map(Number);
	return !!latest && !!parts && parts.length === 3 && latest !== installed && antigravityVersionAtLeast(latest, [parts[0], parts[1], parts[2]]);
};

/** Claude Code, Codex and Antigravity as the Welcome page shows them. A failed check reads as not installed, with why. */
export async function agentSetupStates(deps: AgentSetupDeps): Promise<AgentSetupState[]> {
	return Promise.all(setupHarnesses.map(async (harness): Promise<AgentSetupState> => {
		let installed: Omit<AgentSetupState, "signedIn"> | undefined;
		try {
			if (harness === "antigravity") {
				const resolved = await deps.antigravity();
				installed = { harness, installed: true, source: resolved.source, ...resolved.version ? { version: resolved.version } : {} };
			} else installed = { harness, installed: true, version: await deps.version(harness) };
		} catch (error) { return { harness, installed: false, signedIn: false, error: message(error, `${vendorCliNames[harness]} is not installed.`) }; }
		const signedIn = await deps.signedIn(harness).catch(() => false);
		if (harness !== "antigravity") return { ...installed, signedIn };
		// Phaseo updates only its own copy, or replaces an agy on PATH too old to run; a newer agy on PATH is its installer's to update.
		const tooOld = !!installed.version && !antigravityVersionAtLeast(installed.version, minimumAntigravityVersion);
		const belowUsage = !!installed.version && !antigravityVersionAtLeast(installed.version, minimumUsageVersion);
		if (installed.source !== "managed" && !tooOld) return { ...installed, signedIn };
		const latest = await deps.latestAntigravity().catch(() => undefined);
		const required = tooOld || (installed.source === "managed" && belowUsage);
		if (required || older(installed.version, latest?.version)) return { ...installed, signedIn, update: { ...latest ? { version: latest.version } : {}, required } };
		return { ...installed, signedIn };
	}));
}

/**
 * Runs one install or update at a time, as T3 Code's VendorCliInstallation does: an installed CLI is never reinstalled,
 * the vendor's script runs next, and for Antigravity a failed script (or one that left no usable agy) falls back to
 * Phaseo's own copy. Update installs Phaseo's copy directly. The last result stays readable until the next run.
 */
export class AgentInstaller {
	private running?: { controller: AbortController; done: Promise<void> };
	private progress?: AgentInstallProgress;
	constructor(private readonly deps: AgentSetupDeps) {}
	status() { return this.progress; }
	busy() { return !!this.running; }
	cancel() { this.running?.controller.abort(); }
	async start(harness: SetupHarness, action: "install" | "update") {
		if (this.running) throw new Error("Another install is running. Try again when it finishes.");
		const controller = new AbortController();
		const done = this.run(harness, action, controller.signal).then(
			() => { this.progress = { harness, phase: "done" }; },
			error => { this.progress = { harness, phase: "failed", error: controller.signal.aborted ? "Installation cancelled." : message(error, `Could not install ${vendorCliNames[harness]}.`) }; throw error; },
		).finally(() => { this.running = undefined; this.deps.refresh?.(); });
		this.running = { controller, done };
		await done;
	}
	/** Waits for a running install to stop, for shutdown. */
	async settle() { this.running?.controller.abort(); await this.running?.done.catch(() => {}); }
	private set(harness: SetupHarness, phase: AgentInstallProgress["phase"], extra: Partial<AgentInstallProgress> = {}) { this.progress = { harness, phase, ...extra }; }
	private async usable(harness: SetupHarness) {
		try {
			if (harness !== "antigravity") { await this.deps.version(harness); return true; }
			const resolved = await this.deps.antigravity();
			return !resolved.version || antigravityVersionAtLeast(resolved.version, minimumAntigravityVersion);
		} catch { return false; }
	}
	private async managed(signal: AbortSignal) {
		const release = await this.deps.latestAntigravity();
		if (!release) throw new Error("Could not read Google's Antigravity release information. Check the network connection, then try again.");
		if (signal.aborted) throw new Error("Installation cancelled.");
		await this.deps.installManaged(release, signal, progress => this.set("antigravity", progress.phase, { ...progress.downloadedBytes !== undefined ? { downloadedBytes: progress.downloadedBytes } : {}, ...progress.totalBytes ? { totalBytes: progress.totalBytes } : {} }));
	}
	private async run(harness: SetupHarness, action: "install" | "update", signal: AbortSignal) {
		const name = vendorCliNames[harness];
		if (action === "update") {
			if (harness !== "antigravity") throw new Error(`Update ${name} in Settings → Agents.`);
			this.set(harness, "downloading"); await this.managed(signal); return;
		}
		this.set(harness, "verifying");
		if (await this.usable(harness)) return;
		this.set(harness, "installing");
		let scriptError: unknown;
		try { await this.deps.runScript(harness, signal); } catch (error) { scriptError = error; }
		if (signal.aborted) throw new Error("Installation cancelled.");
		this.deps.refresh?.();
		if (!scriptError) { this.set(harness, "verifying"); if (await this.usable(harness)) return; }
		if (harness !== "antigravity") throw scriptError ?? new Error(`The ${name} installer finished, but Phaseo cannot find the CLI. Restart Phaseo and check again.`);
		this.set(harness, "downloading"); await this.managed(signal);
	}
}
