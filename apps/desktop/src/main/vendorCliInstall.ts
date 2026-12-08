import { execFile, spawn as spawnProcess, type ChildProcess } from "node:child_process";
import path from "node:path";

/** The agents the Welcome page can install with their vendor's own script. */
export type VendorCliHarness = "claude" | "codex" | "antigravity";
export const vendorCliHarnesses: readonly VendorCliHarness[] = ["claude", "codex", "antigravity"];
export const vendorCliNames: Record<VendorCliHarness, string> = { claude: "Claude Code", codex: "Codex", antigravity: "Antigravity" };

/**
 * The vendors' own install scripts, as T3 Code runs them (packages/shared/src/vendorCliInstall.ts). Each installs for
 * the current user only, so none needs administrator rights, and none needs Node.js.
 */
const scripts: Record<VendorCliHarness, { posix: string; windows: string }> = {
	claude: { posix: "curl -fsSL https://claude.ai/install.sh | bash", windows: "irm https://claude.ai/install.ps1 | iex" },
	// CODEX_NON_INTERACTIVE skips the script's "Start Codex now?" question.
	codex: { posix: "curl -fsSL https://chatgpt.com/codex/install.sh | CODEX_NON_INTERACTIVE=1 sh", windows: "$env:CODEX_NON_INTERACTIVE='1'; irm https://chatgpt.com/codex/install.ps1 | iex" },
	antigravity: { posix: "curl -fsSL https://antigravity.google/cli/install.sh | bash", windows: "irm https://antigravity.google/cli/install.ps1 | iex" },
};

/** The program and arguments that run a vendor's script. PowerShell is named by its full path, never looked up on PATH. */
export function vendorInstallCommand(harness: VendorCliHarness, platform: NodeJS.Platform = process.platform, env: NodeJS.ProcessEnv = process.env) {
	if (platform === "win32") {
		const powershell = path.win32.join(env.SystemRoot || env.SYSTEMROOT || "C:\\Windows", "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
		return { command: powershell, args: ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-Command", scripts[harness].windows] };
	}
	return { command: "/bin/sh", args: ["-c", scripts[harness].posix] };
}

/**
 * Where each script puts its CLI. None of them changes the PATH of a running app, so Phaseo adds these to its own PATH
 * (the order matters only for finding the CLI that was just installed).
 */
export function vendorInstallDirectories(platform: NodeJS.Platform, home: string, env: NodeJS.ProcessEnv): string[] {
	if (platform !== "win32") return [path.posix.join(env.HOME?.trim() || home, ".local", "bin")];
	const profile = env.USERPROFILE?.trim() || home;
	const local = env.LOCALAPPDATA?.trim() || path.win32.join(profile, "AppData", "Local");
	return [path.win32.join(profile, ".local", "bin"), path.win32.join(local, "Programs", "OpenAI", "Codex", "bin"), path.win32.join(local, "agy", "bin")];
}

/** PATH with the vendor install folders appended when missing (Windows compares without case). */
export function pathWithVendorDirectories(current: string | undefined, directories: readonly string[], platform: NodeJS.Platform = process.platform) {
	const separator = platform === "win32" ? ";" : ":";
	const entries = (current ?? "").split(separator).filter(Boolean);
	const key = (value: string) => platform === "win32" ? value.replace(/[\\/]+$/, "").toLowerCase() : value.replace(/\/+$/, "");
	const seen = new Set(entries.map(key));
	for (const directory of directories) if (!seen.has(key(directory))) { entries.push(directory); seen.add(key(directory)); }
	return entries.join(separator);
}

type Spawn = typeof spawnProcess;

/**
 * Stops the script and everything it started, as runHarnessUpdate does: taskkill /T on Windows, the process group
 * elsewhere (the script runs detached in its own group). Killing only the shell would leave a download running.
 */
export function killProcessTree(child: ChildProcess, platform: NodeJS.Platform = process.platform): Promise<void> {
	return new Promise(resolve => {
		// Resolves once taskkill has finished, so nothing new starts while the old installer is still being stopped.
		if (child.pid && platform === "win32" && child.exitCode === null) execFile("taskkill.exe", ["/PID", String(child.pid), "/T", "/F"], { windowsHide: true, timeout: 5_000 }, error => { if (error) child.kill(); resolve(); });
		else if (child.pid && platform !== "win32") { try { process.kill(-child.pid, "SIGKILL"); } catch { child.kill("SIGKILL"); } resolve(); }
		else { child.kill(); resolve(); }
	});
}

/**
 * Runs a vendor's install script to the end, with no input (a script that asks a question reads end of file and stops)
 * and no window. Its output is read and dropped: errors are Phaseo's own plain messages, never script text.
 */
export async function runVendorInstall(harness: VendorCliHarness, options: { signal: AbortSignal; cwd: string; platform?: NodeJS.Platform; env?: NodeJS.ProcessEnv; spawn?: Spawn; timeoutMs?: number; killTree?: (child: ChildProcess) => Promise<void> }) {
	const name = vendorCliNames[harness];
	const platform = options.platform ?? process.platform, env = options.env ?? process.env;
	const { command, args } = vendorInstallCommand(harness, platform, env);
	if (options.signal.aborted) throw new Error("Installation cancelled.");
	const child = (options.spawn ?? spawnProcess)(command, args, { cwd: options.cwd, env, windowsHide: true, shell: false, detached: platform !== "win32", stdio: ["ignore", "pipe", "pipe"] });
	child.stdout?.resume(); child.stderr?.resume();
	let stopped: string | undefined;
	let settle: (() => void) | undefined;
	const stop = (reason: string) => {
		if (stopped) return; stopped = reason;
		// A grandchild that outlives the kill could hold the pipes open, so the wait ends when the kill has finished
		// rather than on "close".
		void (options.killTree ?? (value => killProcessTree(value, platform)))(child).catch(() => {}).then(() => { child.stdout?.destroy(); child.stderr?.destroy(); settle?.(); });
	};
	const cancel = () => stop("Installation cancelled.");
	options.signal.addEventListener("abort", cancel, { once: true });
	const timer = setTimeout(() => stop(`The ${name} installer took too long and was stopped.`), options.timeoutMs ?? 15 * 60_000);
	try {
		const code = await new Promise<number | null>((resolve, reject) => {
			child.once("error", () => reject(new Error(`Could not run the ${name} installer.`)));
			settle = () => resolve(null);
			// Once a cancel or timeout has started, only the finished tree kill settles the install.
			child.once("close", value => { if (!stopped) resolve(value); });
		});
		if (stopped) throw new Error(stopped);
		if (code !== 0) throw new Error(`The ${name} installer failed (exit code ${code ?? "unknown"}).`);
	} finally { clearTimeout(timer); options.signal.removeEventListener("abort", cancel); }
}
