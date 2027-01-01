import type { spawn } from "node:child_process";
import { EventEmitter } from "node:events";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { PassThrough } from "node:stream";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AgentCheckFailedError, AgentInstaller, agentSetupStates, isSetupHarness, type AgentSetupDeps } from "./agentSetup";
import { antigravityCliTarget, fileSha512, installManagedAntigravity, managedAntigravity, parseAntigravityRelease, type AntigravityRelease } from "./antigravityInstallation";
import { findExecutableOnPath, resolveAntigravityInstallation } from "./antigravityLaunch";
import { earlyAntigravityExit } from "./antigravityProbe";
import { RequestError } from "@agentclientprotocol/sdk";
import { antigravityNodeMessage, explainAntigravityFailure, findNodeExecutable } from "./nodeRuntime";
import { pathWithVendorDirectories, runVendorInstall, vendorInstallCommand, vendorInstallDirectories } from "./vendorCliInstall";

const sha = (bytes: Uint8Array) => createHash("sha512").update(bytes).digest("hex");
const windowsUrl = (version: string) => `https://storage.googleapis.com/antigravity-public/antigravity-cli/${version}-123/windows-x64/cli_windows_x64.exe`;

describe("vendor install scripts", () => {
	it("runs each vendor's own PowerShell script from System32 on Windows, without a profile or prompts", () => {
		const { command, args } = vendorInstallCommand("codex", "win32", { SystemRoot: "C:\\Windows" });
		expect(command).toBe("C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe");
		expect(args).toEqual(["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-Command", "$env:CODEX_NON_INTERACTIVE='1'; irm https://chatgpt.com/codex/install.ps1 | iex"]);
		expect(vendorInstallCommand("claude", "win32", {}).args.at(-1)).toBe("irm https://claude.ai/install.ps1 | iex");
		expect(vendorInstallCommand("antigravity", "darwin")).toEqual({ command: "/bin/sh", args: ["-c", "curl -fsSL https://antigravity.google/cli/install.sh | bash"] });
	});
	it("adds the per-user install folders to PATH once, ignoring case on Windows", () => {
		const folders = vendorInstallDirectories("win32", "C:\\Users\\a", { USERPROFILE: "C:\\Users\\a", LOCALAPPDATA: "C:\\Users\\a\\AppData\\Local" });
		expect(folders).toEqual(["C:\\Users\\a\\.local\\bin", "C:\\Users\\a\\AppData\\Local\\Programs\\OpenAI\\Codex\\bin", "C:\\Users\\a\\AppData\\Local\\agy\\bin"]);
		expect(pathWithVendorDirectories("C:\\Windows;c:\\users\\a\\.local\\bin\\", folders, "win32")).toBe("C:\\Windows;c:\\users\\a\\.local\\bin\\;C:\\Users\\a\\AppData\\Local\\Programs\\OpenAI\\Codex\\bin;C:\\Users\\a\\AppData\\Local\\agy\\bin");
		expect(vendorInstallDirectories("linux", "/home/a", {})).toEqual(["/home/a/.local/bin"]);
	});
	const fakeSpawn = (exit: number | null, calls: unknown[][] = []) => ((...args: unknown[]) => {
		calls.push(args);
		const child = Object.assign(new EventEmitter(), { stdout: new PassThrough(), stderr: new PassThrough(), kill: vi.fn(() => { setTimeout(() => child.emit("close", null), 0); return true; }) });
		if (exit !== null) setTimeout(() => child.emit("close", exit), 0);
		return child;
	}) as unknown as typeof spawn;
	it("reports a failed script by its exit code, never its output", async () => {
		const calls: unknown[][] = [];
		await expect(runVendorInstall("claude", { signal: new AbortController().signal, cwd: "/home/a", platform: "linux", spawn: fakeSpawn(0, calls) })).resolves.toBeUndefined();
		expect(calls[0][2]).toMatchObject({ windowsHide: true, shell: false, stdio: ["ignore", "pipe", "pipe"] });
		await expect(runVendorInstall("codex", { signal: new AbortController().signal, cwd: "/", platform: "linux", spawn: fakeSpawn(3) })).rejects.toThrow("The Codex installer failed (exit code 3).");
	});
	it("stops the script's whole process tree when cancelled, even if a child keeps the pipes open", async () => {
		const controller = new AbortController(), calls: unknown[][] = [];
		// A child that never closes: only the tree kill and the end of the wait can unstick the install.
		const stuck = ((...args: unknown[]) => { calls.push(args); return Object.assign(new EventEmitter(), { stdout: new PassThrough(), stderr: new PassThrough(), kill: vi.fn() }); }) as unknown as typeof spawn;
		const killTree = vi.fn(async () => {});
		const run = runVendorInstall("antigravity", { signal: controller.signal, cwd: "/", platform: "linux", spawn: stuck, killTree });
		controller.abort();
		await expect(run).rejects.toThrow("Installation cancelled.");
		expect(killTree).toHaveBeenCalledOnce();
		expect(calls[0][2]).toMatchObject({ detached: true });
	});
	// No wall-clock waits: the kill is held open by a promise the test resolves itself.
	it("waits for the tree kill to finish before the install ends", async () => {
		const controller = new AbortController();
		let finishKill: () => void = () => {};
		const killTree = vi.fn(() => new Promise<void>(resolve => { finishKill = resolve; }));
		const stuck = (() => Object.assign(new EventEmitter(), { stdout: new PassThrough(), stderr: new PassThrough(), kill: vi.fn() })) as unknown as typeof spawn;
		const run = runVendorInstall("codex", { signal: controller.signal, cwd: "/", platform: "win32", env: {}, spawn: stuck, killTree });
		controller.abort();
		// The kill has started and not finished; every pending event and promise has run by the next check phase.
		expect(killTree).toHaveBeenCalledOnce();
		expect(await Promise.race([run.then(() => "ended", () => "ended"), new Promise(resolve => setImmediate(() => resolve("pending")))])).toBe("pending");
		finishKill();
		await expect(run).rejects.toThrow("Installation cancelled.");
	});
	it("doesn't end when the shell closes after a cancel, until the tree kill has finished", async () => {
		const controller = new AbortController();
		let finishKill: () => void = () => {};
		const killTree = vi.fn(() => new Promise<void>(resolve => { finishKill = resolve; }));
		const child = Object.assign(new EventEmitter(), { stdout: new PassThrough(), stderr: new PassThrough(), kill: vi.fn() });
		const run = runVendorInstall("codex", { signal: controller.signal, cwd: "/", platform: "win32", env: {}, spawn: (() => child) as unknown as typeof spawn, killTree });
		controller.abort();
		child.emit("close", 1);
		// The kill has started and not finished; every pending event and promise has run by the next check phase.
		expect(killTree).toHaveBeenCalledOnce();
		expect(await Promise.race([run.then(() => "ended", () => "ended"), new Promise(resolve => setImmediate(() => resolve("pending")))])).toBe("pending");
		finishKill();
		await expect(run).rejects.toThrow("Installation cancelled.");
	});
	it("stops the process tree when the script takes too long", async () => {
		const killTree = vi.fn(async () => {});
		const stuck = (() => Object.assign(new EventEmitter(), { stdout: new PassThrough(), stderr: new PassThrough(), kill: vi.fn() })) as unknown as typeof spawn;
		await expect(runVendorInstall("codex", { signal: new AbortController().signal, cwd: "/", platform: "win32", env: {}, spawn: stuck, killTree, timeoutMs: 10 })).rejects.toThrow("took too long");
		expect(killTree).toHaveBeenCalledOnce();
	});
});

describe("Phaseo's Antigravity copy", () => {
	let directory: string;
	beforeEach(() => { directory = mkdtempSync(path.join(tmpdir(), "agy-managed-")); });
	afterEach(() => rmSync(directory, { recursive: true, force: true }));
	const bytes = new TextEncoder().encode("fake agy executable");
	const release = (version = "1.5.30", content = bytes): AntigravityRelease => ({ version, url: windowsUrl(version), sha512: sha(content), executable: "agy.exe", format: "executable" });
	const request = (content = bytes) => vi.fn(async () => new Response(content, { headers: { "content-length": String(content.byteLength) } })) as unknown as typeof fetch;

	it("trusts only Google's https bucket path for this computer and a SHA-512", () => {
		const valid = { version: "1.5.30", url: windowsUrl("1.5.30"), sha512: "A".repeat(128) };
		expect(antigravityCliTarget("win32", "x64")).toBe("windows_amd64");
		expect(parseAntigravityRelease(valid, "win32", "x64")).toEqual({ version: "1.5.30", url: valid.url, sha512: "a".repeat(128), executable: "agy.exe", format: "executable" });
		expect(parseAntigravityRelease({ ...valid, url: valid.url.replace("https:", "http:") }, "win32", "x64")).toBeUndefined();
		expect(parseAntigravityRelease({ ...valid, url: "https://example.com/agy.exe" }, "win32", "x64")).toBeUndefined();
		expect(parseAntigravityRelease({ ...valid, sha512: "abc" }, "win32", "x64")).toBeUndefined();
		expect(parseAntigravityRelease(valid, "win32", "ia32")).toBeUndefined();
	});
	it("installs a download that matches its hash and version, and switches to it", async () => {
		const progress: string[] = [];
		const installed = await installManagedAntigravity({ directory, release: release(), signal: new AbortController().signal, request: request(), version: async () => "1.5.30", onProgress: value => progress.push(value.phase) });
		expect(installed.version).toBe("1.5.30");
		expect(readFileSync(installed.executablePath, "utf8")).toBe("fake agy executable");
		expect(managedAntigravity(directory)).toEqual(installed);
		expect(progress).toEqual(["downloading", "extracting", "verifying"]);
	});
	it("keeps nothing when the hash or the reported version is wrong", async () => {
		await expect(installManagedAntigravity({ directory, release: release("1.5.30", new TextEncoder().encode("other")), signal: new AbortController().signal, request: request(), version: async () => "1.5.30" })).rejects.toThrow("checksum");
		await expect(installManagedAntigravity({ directory, release: release(), signal: new AbortController().signal, request: request(), version: async () => "1.5.29" })).rejects.toThrow("did not identify");
		expect(managedAntigravity(directory)).toBeUndefined();
	});
	it("hashes the file as written to disk", async () => {
		const file = path.join(directory, "written");
		writeFileSync(file, bytes);
		expect(await fileSha512(file)).toBe(sha(bytes));
	});
	it("stops a download when Google stops sending headers or data, and says so", async () => {
		// Each fake ends only when the install aborts it: the idle timeout is the only way out.
		const stallHeaders = (async (_url: string, init: RequestInit) => new Promise<Response>((_resolve, reject) => init.signal!.addEventListener("abort", () => reject(new Error("aborted"))))) as unknown as typeof fetch;
		const stallBody = (async (_url: string, init: RequestInit) => new Response(new ReadableStream<Uint8Array>({ start(controller) { controller.enqueue(bytes.slice(0, 4)); init.signal!.addEventListener("abort", () => controller.error(new Error("aborted"))); } }))) as unknown as typeof fetch;
		for (const stalled of [stallHeaders, stallBody]) await expect(installManagedAntigravity({ directory, release: release(), signal: new AbortController().signal, request: stalled, version: async () => "1.5.30", idleTimeoutMs: 20 })).rejects.toThrow("stopped sending data");
		const controller = new AbortController();
		const cancelled = installManagedAntigravity({ directory, release: release(), signal: controller.signal, request: stallBody, version: async () => "1.5.30", idleTimeoutMs: 60_000 });
		controller.abort();
		await expect(cancelled).rejects.toThrow("Installation cancelled.");
		expect(managedAntigravity(directory)).toBeUndefined();
	});
	it("refuses a download that isn't https", async () => {
		await expect(installManagedAntigravity({ directory, release: { ...release(), url: "http://storage.googleapis.com/x" }, signal: new AbortController().signal, request: request(), version: async () => "1.5.30" })).rejects.toThrow("https");
	});
	it("updates to a newer release and reads a changed executable as missing", async () => {
		await installManagedAntigravity({ directory, release: release(), signal: new AbortController().signal, request: request(), version: async () => "1.5.30" });
		const newer = new TextEncoder().encode("newer agy executable");
		const updated = await installManagedAntigravity({ directory, release: release("1.6.0", newer), signal: new AbortController().signal, request: request(newer), version: async () => "1.6.0" });
		expect(managedAntigravity(directory)?.version).toBe("1.6.0");
		writeFileSync(updated.executablePath, "tampered and longer than before");
		expect(managedAntigravity(directory)).toBeUndefined();
	});
});

describe("choosing which agy runs", () => {
	const managed = () => ({ executablePath: "/data/agy", version: "1.5.30" });
	it("prefers a new enough agy on PATH, and Phaseo's copy over one that reports no version", async () => {
		expect(await resolveAntigravityInstallation({ onPath: async () => ({ executable: "/usr/bin/agy", prefix: [] }), pathVersion: async () => "1.5.40", managed })).toMatchObject({ executable: "/usr/bin/agy", source: "path", version: "1.5.40" });
		expect(await resolveAntigravityInstallation({ onPath: async () => ({ executable: "/usr/bin/agy", prefix: [] }), pathVersion: async () => undefined, managed })).toMatchObject({ source: "managed" });
		expect(await resolveAntigravityInstallation({ onPath: async () => ({ executable: "/usr/bin/agy", prefix: [] }), pathVersion: async () => undefined, managed: () => undefined })).toMatchObject({ source: "path" });
	});
	it("finds agy on a POSIX PATH only as a real executable file", () => {
		expect(findExecutableOnPath("agy", "/usr/bin:/home/a/.local/bin", file => file === "/home/a/.local/bin/agy")).toBe("/home/a/.local/bin/agy");
		expect(findExecutableOnPath("agy", "/usr/bin:/bin", () => false)).toBeUndefined();
		// A relative PATH entry comes back absolute, so a chat started in another folder runs the same file.
		expect(findExecutableOnPath("agy", "bin:/usr/bin", file => file === "/opt/phaseo/bin/agy", "/opt/phaseo")).toBe("/opt/phaseo/bin/agy");
	});
	it("uses Phaseo's copy when PATH has none or one too old, and the old one only as a last resort", async () => {
		expect(await resolveAntigravityInstallation({ onPath: async () => undefined, pathVersion: async () => undefined, managed })).toEqual({ executable: "/data/agy", prefix: [], source: "managed", version: "1.5.30" });
		expect(await resolveAntigravityInstallation({ onPath: async () => ({ executable: "/usr/bin/agy", prefix: [] }), pathVersion: async () => "1.4.0", managed })).toMatchObject({ source: "managed" });
		expect(await resolveAntigravityInstallation({ onPath: async () => ({ executable: "/usr/bin/agy", prefix: [] }), pathVersion: async () => "1.4.0", managed: () => undefined })).toMatchObject({ source: "path", version: "1.4.0" });
		await expect(resolveAntigravityInstallation({ onPath: async () => undefined, pathVersion: async () => undefined, managed: () => undefined })).rejects.toThrow("Install the Antigravity CLI");
	});
});

describe("Node.js for Antigravity", () => {
	it("finds node on PATH, but not this app's own executable", () => {
		const files = new Set(["C:\\app\\node.exe", "C:\\nodejs\\node.exe"]);
		expect(findNodeExecutable({ Path: "C:\\app;\"C:\\nodejs\"" }, "win32", "C:\\APP\\node.exe", file => files.has(file))).toBe("C:\\nodejs\\node.exe");
		expect(findNodeExecutable({ PATH: "/usr/bin" }, "linux", "/opt/phaseo", () => false)).toBeUndefined();
	});
	it("names Node.js when agy stops early and node is missing, and otherwise keeps the error", () => {
		const error = new Error("Antigravity stopped before it answered.");
		expect((explainAntigravityFailure(error, () => undefined) as Error).message).toBe(antigravityNodeMessage);
		expect(explainAntigravityFailure(error, () => "/usr/bin/node")).toBe(error);
		const cancelled = new Error("Sign-in cancelled.");
		expect(explainAntigravityFailure(cancelled, () => undefined)).toBe(cancelled);
	});
});

describe("Antigravity account check closing early", () => {
	const explain = (error: unknown) => new Error("node missing", { cause: error });
	it("explains a closed connection before initialize and authenticate answered, even before the exit event", () => {
		expect((earlyAntigravityExit(new Error("ACP connection closed"), { closed: false, answered: false, aborted: false }, explain) as Error).message).toBe("node missing");
		expect((earlyAntigravityExit(new Error("anything"), { closed: true, answered: false, aborted: false }, explain) as Error).message).toBe("node missing");
	});
	it("explains an EPIPE from authenticate that arrives before stdout ends or the child exits", () => {
		const epipe = Object.assign(new Error("write EPIPE"), { code: "EPIPE" });
		expect((earlyAntigravityExit(epipe, { closed: false, answered: false, aborted: false }, explain) as Error).message).toBe("node missing");
		const reset = Object.assign(new Error("read ECONNRESET"), { code: "ECONNRESET" });
		expect((earlyAntigravityExit(reset, { closed: false, answered: false, aborted: false }, explain) as Error).message).toBe("node missing");
		expect(earlyAntigravityExit(epipe, { closed: false, answered: true, aborted: false }, explain)).toBe(epipe);
	});
	it("keeps cancellation, answered errors and errors after authenticate as they are", () => {
		const closed = new Error("ACP connection closed");
		expect(earlyAntigravityExit(closed, { closed: true, answered: false, aborted: true }, explain)).toBe(closed);
		expect(earlyAntigravityExit(closed, { closed: true, answered: true, aborted: false }, explain)).toBe(closed);
		const protocol = new RequestError(-32603, "Internal error");
		expect(earlyAntigravityExit(protocol, { closed: true, answered: false, aborted: false }, explain)).toBe(protocol);
		// A protocol error that happens to mention a closed connection is still agy's own answer.
		const oauth = new RequestError(-32603, "OAuth connection closed");
		expect(earlyAntigravityExit(oauth, { closed: false, answered: false, aborted: false }, explain)).toBe(oauth);
		expect(earlyAntigravityExit(new Error("Upstream connection closed"), { closed: false, answered: false, aborted: false }, explain)).toHaveProperty("message", "Upstream connection closed");
		const other = new Error("Antigravity uses an unsupported ACP protocol version.");
		expect(earlyAntigravityExit(other, { closed: false, answered: false, aborted: false }, explain)).toBe(other);
	});
});

describe("Welcome page agents", () => {
	const deps = (overrides: Partial<AgentSetupDeps> = {}): AgentSetupDeps => ({
		version: async harness => { if (harness === "codex") throw new Error("codex needs a supported native installation."); return "2.1.0"; },
		antigravity: async () => ({ executable: "/data/agy", prefix: [], source: "managed", version: "1.5.20" }),
		signedIn: async harness => harness === "claude",
		latestAntigravity: async () => ({ version: "1.5.30", url: windowsUrl("1.5.30"), sha512: "a".repeat(128), executable: "agy.exe", format: "executable" }),
		runScript: async () => {},
		installManaged: async () => ({}),
		managedVersion: () => "1.5.20",
		...overrides,
	});
	it("validates the agents it accepts", () => {
		expect(isSetupHarness("antigravity")).toBe(true);
		expect(isSetupHarness("grok")).toBe(false);
		expect(isSetupHarness(undefined)).toBe(false);
	});
	it("shows each agent's state and a required update for a managed copy too old for usage limits", async () => {
		expect(await agentSetupStates(deps())).toEqual([
			{ harness: "claude", installed: true, version: "2.1.0", signedIn: true },
			{ harness: "codex", installed: false, signedIn: false, error: "codex needs a supported native installation." },
			{ harness: "antigravity", installed: true, source: "managed", version: "1.5.20", signedIn: false, update: { version: "1.5.30", required: true } },
		]);
	});
	it("offers no update for a current agy on PATH", async () => {
		const [, , antigravity] = await agentSetupStates(deps({ antigravity: async () => ({ executable: "agy", prefix: [], source: "path", version: "1.5.25" }) }));
		expect(antigravity).toEqual({ harness: "antigravity", installed: true, source: "path", version: "1.5.25", signedIn: false });
	});
	it("offers Phaseo's copy, without blocking sign-in, when the agy on PATH can't report its version", async () => {
		const [, , antigravity] = await agentSetupStates(deps({ antigravity: async () => ({ executable: "/usr/bin/agy", prefix: [], source: "path" }) }));
		expect(antigravity).toMatchObject({ source: "path", signedIn: false, update: { version: "1.5.30", required: false } });
		expect(antigravity.notice).toContain("didn't report its version");
	});
	it("keeps sign-in open, with a notice, when no release fixes the version", async () => {
		const release = (version: string) => async (): Promise<AntigravityRelease> => ({ version, url: windowsUrl(version), sha512: "a".repeat(128), executable: "agy.exe", format: "executable" });
		// Google still lists the installed release, or an older one: no update, never a downgrade.
		for (const latest of ["1.5.20", "1.5.19"]) {
			const [, , antigravity] = await agentSetupStates(deps({ latestAntigravity: release(latest) }));
			expect(antigravity.update).toBeUndefined();
			expect(antigravity.notice).toContain("can't show Usage & limits");
		}
		// A newer release that still can't show usage is offered, but doesn't hold sign-in back.
		expect((await agentSetupStates(deps({ latestAntigravity: release("1.5.21") })))[2]).toMatchObject({ update: { version: "1.5.21", required: false } });
		const [, , tooOld] = await agentSetupStates(deps({ antigravity: async () => ({ executable: "/usr/bin/agy", prefix: [], source: "path", version: "1.4.0" }), latestAntigravity: async () => undefined }));
		expect(tooOld.update).toBeUndefined();
		expect(tooOld.notice).toContain("older than Phaseo needs");
	});
	it("shows a CLI whose version check failed as unchecked, and doesn't install over it", async () => {
		const version = async () => { throw new AgentCheckFailedError("Phaseo found Claude Code but couldn't check its version."); };
		const [claude] = await agentSetupStates(deps({ version }));
		expect(claude).toEqual({ harness: "claude", installed: false, checkFailed: true, signedIn: false, error: "Phaseo found Claude Code but couldn't check its version." });
		const runScript = vi.fn(async () => {});
		await expect(new AgentInstaller(deps({ version, runScript })).start("claude", "install")).rejects.toThrow("couldn't check its version");
		expect(runScript).not.toHaveBeenCalled();
	});
	it("doesn't count an agy on PATH without a version as installed", async () => {
		let managed = false;
		const runScript = vi.fn(async () => {}), installManaged = vi.fn(async () => { managed = true; return {}; });
		const antigravity = async () => managed ? { executable: "/data/agy", prefix: [], source: "managed" as const, version: "1.5.30" } : { executable: "/usr/bin/agy", prefix: [], source: "path" as const };
		const installer = new AgentInstaller(deps({ antigravity, runScript, installManaged }));
		await installer.start("antigravity", "install");
		expect(runScript).toHaveBeenCalledOnce();
		expect(installManaged).toHaveBeenCalledOnce();
		expect(installer.status()).toEqual({ harness: "antigravity", phase: "done" });
	});
	it("refuses a release older than Phaseo needs, or one that isn't newer than Phaseo's copy", async () => {
		const release = (version: string) => async (): Promise<AntigravityRelease> => ({ version, url: windowsUrl(version), sha512: "a".repeat(128), executable: "agy.exe", format: "executable" });
		const installManaged = vi.fn(async () => ({}));
		await expect(new AgentInstaller(deps({ installManaged, latestAntigravity: release("1.5.19") })).start("antigravity", "update")).rejects.toThrow("doesn't offer a newer release");
		await expect(new AgentInstaller(deps({ installManaged, latestAntigravity: release("1.5.20") })).start("antigravity", "update")).rejects.toThrow("doesn't offer a newer release");
		await expect(new AgentInstaller(deps({ installManaged, antigravity: async () => { throw new Error("none"); }, runScript: async () => { throw new Error("script failed"); }, latestAntigravity: release("1.4.0") })).start("antigravity", "install")).rejects.toThrow("older than Phaseo needs");
		// A supported agy on PATH runs, but the update replaces Phaseo's copy, so that copy's own version is what counts.
		const pathRuns = async () => ({ executable: "/usr/bin/agy", prefix: [], source: "path" as const, version: "1.5.25" });
		await expect(new AgentInstaller(deps({ installManaged, antigravity: pathRuns, managedVersion: () => "1.5.40", latestAntigravity: release("1.5.30") })).start("antigravity", "update")).rejects.toThrow("Phaseo's copy is Antigravity 1.5.40");
		expect(installManaged).not.toHaveBeenCalled();
		await new AgentInstaller(deps({ installManaged, antigravity: pathRuns, managedVersion: () => "1.5.22", latestAntigravity: release("1.5.30") })).start("antigravity", "update");
		expect(installManaged).toHaveBeenCalledOnce();
	});
	it("never reinstalls a CLI that is already there", async () => {
		const runScript = vi.fn(async () => {});
		await new AgentInstaller(deps({ runScript })).start("claude", "install");
		expect(runScript).not.toHaveBeenCalled();
	});
	it("runs the vendor script, and for Antigravity falls back to Phaseo's copy when the script fails", async () => {
		let installed = false;
		const installManaged = vi.fn(async (_release: AntigravityRelease, _signal: AbortSignal, onProgress: (value: { phase: "downloading"; downloadedBytes: number; totalBytes: number }) => void) => { onProgress({ phase: "downloading", downloadedBytes: 5, totalBytes: 10 }); installed = true; });
		const installer = new AgentInstaller(deps({ antigravity: async () => { if (!installed) throw new Error("none"); return { executable: "/data/agy", prefix: [], source: "managed", version: "1.5.30" }; }, runScript: async () => { throw new Error("The Antigravity installer failed (exit code 1)."); }, installManaged }));
		await installer.start("antigravity", "install");
		expect(installManaged).toHaveBeenCalledOnce();
		expect(installer.status()).toEqual({ harness: "antigravity", phase: "done" });
	});
	it("reports a vendor script failure for Codex and allows one install at a time", async () => {
		let finish: () => void = () => {};
		const installer = new AgentInstaller(deps({ runScript: () => new Promise<void>((_resolve, reject) => { finish = () => reject(new Error("The Codex installer failed (exit code 2).")); }) }));
		const first = installer.start("codex", "install");
		await vi.waitFor(() => expect(installer.status()?.phase).toBe("installing"));
		await expect(installer.start("claude", "install")).rejects.toThrow("Another install is running");
		finish();
		await expect(first).rejects.toThrow("exit code 2");
		expect(installer.status()).toEqual({ harness: "codex", phase: "failed", error: "The Codex installer failed (exit code 2)." });
	});
	it("updates only Antigravity, straight to Phaseo's copy", async () => {
		const runScript = vi.fn(async () => {}), installManaged = vi.fn(async () => ({}));
		const installer = new AgentInstaller(deps({ runScript, installManaged }));
		await installer.start("antigravity", "update");
		expect(runScript).not.toHaveBeenCalled();
		expect(installManaged).toHaveBeenCalledOnce();
		await expect(installer.start("codex", "update")).rejects.toThrow("Settings → Agents");
	});
});
