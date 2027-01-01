import type { AgentInstallProgress, AgentSetupState, SetupHarness } from "../shared/workspace";
import type { AntigravityInstallation } from "./antigravityLaunch";
import { antigravityVersionAtLeast, minimumAntigravityVersion, minimumUsageVersion } from "./antigravityLaunch";
import type { AntigravityRelease, InstallProgress } from "./antigravityInstallation";
import { vendorCliNames } from "./vendorCliInstall";

export const setupHarnesses: readonly SetupHarness[] = ["claude", "codex", "antigravity"];
export const isSetupHarness = (value: unknown): value is SetupHarness => setupHarnesses.includes(value as SetupHarness);

/** The CLI is installed, but its version check failed or timed out, so Phaseo can't tell whether it works. */
export class AgentCheckFailedError extends Error {}

/** What the Welcome page's checks and installs run on; main passes the real ones, tests pass fakes. */
export type AgentSetupDeps = {
	/** The installed CLI's version; throws when it isn't installed, or AgentCheckFailedError when its check fails. */
	version: (harness: SetupHarness) => Promise<string>;
	/** Which agy runs (PATH or Phaseo's copy); throws when there is none. */
	antigravity: () => Promise<AntigravityInstallation>;
	signedIn: (harness: SetupHarness) => Promise<boolean>;
	latestAntigravity: () => Promise<AntigravityRelease | undefined>;
	runScript: (harness: SetupHarness, signal: AbortSignal) => Promise<void>;
	installManaged: (release: AntigravityRelease, signal: AbortSignal, onProgress: (progress: InstallProgress) => void) => Promise<unknown>;
	/** The version of Phaseo's own copy, read from its folder, whichever agy runs; undefined when there is none. */
	managedVersion: () => string | undefined;
	/** Forgets cached lookups (PATH, versions) after an install, so the new CLI is found. */
	refresh?: () => void;
};

const message = (error: unknown, fallback: string) => error instanceof Error && error.message ? error.message : fallback;
/** Whether `latest` is a newer x.y.z than `installed`. */
const older = (installed: string | undefined, latest: string | undefined) => {
	const parts = installed?.split(".").map(Number);
	return !!latest && !!parts && parts.length === 3 && latest !== installed && antigravityVersionAtLeast(latest, [parts[0], parts[1], parts[2]]);
};

const atLeast = (version: string | undefined, minimum: readonly [number, number, number]) => !!version && antigravityVersionAtLeast(version, minimum);

/**
 * Claude Code, Codex and Antigravity as the Welcome page shows them. A missing CLI reads as not installed, with why; one
 * whose version check failed reads as unchecked, so the page offers Check again rather than an install over it.
 */
export async function agentSetupStates(deps: AgentSetupDeps): Promise<AgentSetupState[]> {
	return Promise.all(setupHarnesses.map(async (harness): Promise<AgentSetupState> => {
		let installed: Omit<AgentSetupState, "signedIn"> | undefined;
		try {
			if (harness === "antigravity") {
				const resolved = await deps.antigravity();
				installed = { harness, installed: true, source: resolved.source, ...resolved.version ? { version: resolved.version } : {} };
			} else installed = { harness, installed: true, version: await deps.version(harness) };
		} catch (error) {
			if (error instanceof AgentCheckFailedError) return { harness, installed: false, checkFailed: true, signedIn: false, error: message(error, `Phaseo couldn't check ${vendorCliNames[harness]}.`) };
			return { harness, installed: false, signedIn: false, error: message(error, `${vendorCliNames[harness]} is not installed.`) };
		}
		const signedIn = await deps.signedIn(harness).catch(() => false);
		if (harness !== "antigravity") return { ...installed, signedIn };
		// Phaseo updates only its own copy, or replaces an agy on PATH that is too old or can't report its version (the
		// resolver prefers Phaseo's copy over both); a working agy on PATH is its installer's to update.
		const { version, source } = installed;
		const unverified = source === "path" && !version;
		const tooOld = !!version && !atLeast(version, minimumAntigravityVersion);
		const belowUsage = source === "managed" && !!version && !atLeast(version, minimumUsageVersion);
		if (source !== "managed" && !tooOld && !unverified) return { ...installed, signedIn };
		const latest = await deps.latestAntigravity().catch(() => undefined);
		// An update is offered only when it would run: new enough for Phaseo, and newer than Phaseo's own copy (never a downgrade).
		const improves = !!latest && atLeast(latest.version, minimumAntigravityVersion) && (source !== "managed" || older(version, latest.version));
		// Sign-in waits only for an update that fixes what blocks it; otherwise it stays available with a notice.
		const required = improves && (tooOld || (belowUsage && atLeast(latest!.version, minimumUsageVersion)));
		const notice = unverified ? "The agy on PATH didn't report its version. If signing in fails, install Phaseo's copy."
			: tooOld && !improves ? `Antigravity ${version} is older than Phaseo needs (${minimumAntigravityVersion.join(".")}), and Google doesn't offer a newer release yet. Update agy, then check again.`
				: belowUsage && !required ? `Antigravity ${version} can't show Usage & limits, which needs ${minimumUsageVersion.join(".")}. Chats still work.`
					: undefined;
		return { ...installed, signedIn, ...improves ? { update: { version: latest!.version, required } } : {}, ...notice ? { notice } : {} };
	}));
}

/**
 * Runs one install or update at a time. An installed CLI is never reinstalled,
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
	/** Whether the CLI already works. Antigravity must report a supported version; an installed CLI whose check fails stops the install. */
	private async usable(harness: SetupHarness) {
		try {
			if (harness !== "antigravity") { await this.deps.version(harness); return true; }
			return atLeast((await this.deps.antigravity()).version, minimumAntigravityVersion);
		} catch (error) {
			if (error instanceof AgentCheckFailedError) throw new Error(`${vendorCliNames[harness]} is installed, but Phaseo couldn't check its version, so it wasn't reinstalled. Check again in a moment.`, { cause: error });
			return false;
		}
	}
	/** Installs Google's latest release as Phaseo's copy, only when it is new enough for Phaseo and newer than the copy it replaces. */
	private async managed(signal: AbortSignal) {
		const release = await this.deps.latestAntigravity();
		if (!release) throw new Error("Could not read Google's Antigravity release information. Check the network connection, then try again.");
		if (signal.aborted) throw new Error("Installation cancelled.");
		if (!atLeast(release.version, minimumAntigravityVersion)) throw new Error(`Google's latest Antigravity release (${release.version}) is older than Phaseo needs (${minimumAntigravityVersion.join(".")}). Nothing was installed.`);
		// Phaseo's copy itself, not the agy that runs: a supported agy on PATH is chosen first and says nothing about the copy this replaces.
		const current = this.deps.managedVersion();
		if (current && !older(current, release.version)) throw new Error(`Phaseo's copy is Antigravity ${current}, and Google doesn't offer a newer release yet. Nothing was changed.`);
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
