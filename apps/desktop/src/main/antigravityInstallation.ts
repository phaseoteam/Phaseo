import { execFile } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { createReadStream, existsSync, readFileSync, statSync } from "node:fs";
import { chmod, mkdir, open, readdir, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";

/**
 * Phaseo's own copy of the Antigravity CLI, used when no new enough `agy` is on PATH. Google's update manifest names
 * one https file on storage.googleapis.com and its SHA-512, the download must match that hash, and nothing is kept unless it does.
 */
export const antigravityManifestBase = "https://antigravity-cli-auto-updater-974169037036.us-central1.run.app/manifests";
const maxDownloadBytes = 512 * 1024 * 1024;
/** How long the download may go without receiving anything (headers or data) before it is stopped. */
export const downloadIdleTimeoutMs = 60_000;
const recordName = ".install-complete.json";
const activeName = "active.json";

export type AntigravityRelease = { version: string; url: string; sha512: string; executable: "agy.exe" | "antigravity"; format: "executable" | "tar.gz" };
export type ManagedAntigravity = { executablePath: string; version: string };

/** The manifest's name for this computer, or undefined where Google publishes no CLI. */
export function antigravityCliTarget(platform: NodeJS.Platform, arch: string, musl = false) {
	if (!["darwin", "linux", "win32"].includes(platform) || !["x64", "arm64"].includes(arch)) return undefined;
	return `${platform === "win32" ? "windows" : platform}_${arch === "x64" ? "amd64" : arch}${platform === "linux" && musl ? "_musl" : ""}`;
}

/** A manifest's release, only when its file is the expected one for this computer on Google's https bucket. */
export function parseAntigravityRelease(value: unknown, platform: NodeJS.Platform, arch: string, musl = false): AntigravityRelease | undefined {
	if (!value || typeof value !== "object" || !antigravityCliTarget(platform, arch, musl)) return undefined;
	const { version, url, sha512 } = value as Record<string, unknown>;
	if (typeof version !== "string" || !/^\d+\.\d+\.\d+$/.test(version) || typeof url !== "string" || typeof sha512 !== "string" || !/^[a-fA-F0-9]{128}$/.test(sha512)) return undefined;
	const os = platform === "darwin" ? "mac" : platform === "win32" ? "windows" : "linux";
	const cpu = arch === "x64" ? "x64" : "arm64", suffix = platform === "linux" && musl ? "_musl" : "", extension = platform === "win32" ? "exe" : "tar.gz";
	const folder = `${platform === "win32" ? "windows" : platform}-${arch === "arm64" ? "arm" : "x64"}${suffix ? "-musl" : ""}`;
	const prefix = `https://storage.googleapis.com/antigravity-public/antigravity-cli/${version}-`;
	const rest = url.startsWith(prefix) ? url.slice(prefix.length) : "";
	if (!/^\d+\//.test(rest) || rest.replace(/^\d+\//, "") !== `${folder}/cli_${os}_${cpu}${suffix}.${extension}`) return undefined;
	return { version, url, sha512: sha512.toLowerCase(), executable: platform === "win32" ? "agy.exe" : "antigravity", format: platform === "win32" ? "executable" : "tar.gz" };
}

/** The release Google currently offers this computer; undefined when it can't be read or isn't one Phaseo trusts. */
export async function latestAntigravityRelease(request: typeof fetch = fetch, platform: NodeJS.Platform = process.platform, arch: string = process.arch): Promise<AntigravityRelease | undefined> {
	const musl = platform === "linux" && existsSync(arch === "arm64" ? "/lib/libc.musl-aarch64.so.1" : "/lib/libc.musl-x86_64.so.1");
	const target = antigravityCliTarget(platform, arch, musl);
	if (!target) return undefined;
	try {
		const response = await request(`${antigravityManifestBase}/${target}.json`, { signal: AbortSignal.timeout(10_000), headers: { accept: "application/json" } });
		return response.ok ? parseAntigravityRelease(await response.json(), platform, arch, musl) : undefined;
	} catch { return undefined; }
}

const isRecord = (value: unknown): value is { version: string; sha512: string; executable: { name: string; bytes: number } } => {
	if (!value || typeof value !== "object") return false;
	const record = value as Record<string, unknown>, executable = record.executable as Record<string, unknown> | undefined;
	return typeof record.version === "string" && /^\d+\.\d+\.\d+$/.test(record.version) && typeof record.sha512 === "string" && /^[a-f0-9]{128}$/.test(record.sha512)
		&& !!executable && typeof executable.name === "string" && /^(?:agy\.exe|antigravity)$/.test(executable.name) && typeof executable.bytes === "number" && Number.isSafeInteger(executable.bytes) && executable.bytes > 0;
};

/** The managed copy in use, when it is whole: its record matches and its executable has the size recorded. */
export function managedAntigravity(directory: string): ManagedAntigravity | undefined {
	try {
		const active = JSON.parse(readFileSync(path.join(directory, activeName), "utf8")) as { releaseId?: unknown };
		return typeof active.releaseId === "string" ? installedRelease(directory, active.releaseId) : undefined;
	} catch { return undefined; }
}

function installedRelease(directory: string, releaseId: string): ManagedAntigravity | undefined {
	if (!/^[a-f0-9]{64}$/.test(releaseId)) return undefined;
	try {
		const release = path.join(directory, "versions", releaseId);
		const record: unknown = JSON.parse(readFileSync(path.join(release, recordName), "utf8"));
		if (!isRecord(record) || record.sha512.slice(0, 64) !== releaseId) return undefined;
		const executablePath = path.join(release, record.executable.name), info = statSync(executablePath);
		return info.isFile() && info.size === record.executable.bytes ? { executablePath, version: record.version } : undefined;
	} catch { return undefined; }
}

async function activate(directory: string, releaseId: string) {
	const pointer = path.join(directory, `${activeName}.${randomUUID()}.tmp`);
	await writeFile(pointer, JSON.stringify({ releaseId }), { mode: 0o600 });
	await rename(pointer, path.join(directory, activeName));
	// Older copies go when nothing holds them; Windows keeps a running one locked, and it goes next time.
	const versions = path.join(directory, "versions");
	for (const entry of await readdir(versions).catch(() => [] as string[])) if (entry !== releaseId && /^[a-f0-9]{64}$/.test(entry)) await rm(path.join(versions, entry), { recursive: true, force: true }).catch(() => {});
	const installed = managedAntigravity(directory);
	if (!installed) throw new Error("Could not switch to the new Antigravity CLI. The previous copy is unchanged.");
	return installed;
}

export type InstallProgress = { phase: "downloading" | "extracting" | "verifying"; downloadedBytes?: number; totalBytes?: number };

/** `<executable> --version` with auto-update off: the version it reports, or undefined (also when it takes longer than `timeoutMs`). */
export function reportedAntigravityVersion(executablePath: string, signal?: AbortSignal, timeoutMs = 30_000) {
	return new Promise<string | undefined>(resolve => execFile(executablePath, ["--version"], { windowsHide: true, shell: false, timeout: timeoutMs, maxBuffer: 16 * 1024, encoding: "utf8", signal, env: { ...process.env, AGY_CLI_DISABLE_AUTO_UPDATE: "true" } }, (error, stdout) => {
		resolve(error ? undefined : stdout.split(/\r?\n/).map(line => /(?:^|[_\sv])(\d{1,6}\.\d{1,6}\.\d{1,6})(?:$|[\s+-])/.exec(line.trim())?.[1]).find(Boolean));
	}));
}

/** The SHA-512 of a file as stored, read back from disk. */
export async function fileSha512(file: string) {
	const hash = createHash("sha512");
	for await (const chunk of createReadStream(file)) hash.update(chunk as Buffer);
	return hash.digest("hex");
}

/** Pulls the archive's one executable out with the system tar, refusing anything else in it. */
async function extractExecutable(archive: string, name: string, destination: string, signal: AbortSignal) {
	const tar = (args: string[]) => new Promise<string>((resolve, reject) => execFile("tar", args, { windowsHide: true, shell: false, signal, maxBuffer: 64 * 1024, encoding: "utf8" }, (error, stdout) => error ? reject(new Error("Could not extract the Antigravity executable.")) : resolve(stdout)));
	const list = await tar(["-tzf", archive]), types = await tar(["-tvzf", archive]);
	if (list.trim() !== name || types.trim().split(/\r?\n/).length !== 1 || !types.startsWith("-")) throw new Error("The Antigravity archive must contain one regular executable.");
	await tar(["-xzf", archive, "-C", destination, name]);
}

/**
 * Downloads, checks and switches to a release, under `directory`. Each release lives in its own folder named by its
 * hash, so an older copy a chat is still running is never overwritten; the switch is one rename of active.json.
 */
export async function installManagedAntigravity(input: { directory: string; release: AntigravityRelease; signal: AbortSignal; request?: typeof fetch; onProgress?: (progress: InstallProgress) => void; version?: (executablePath: string, signal: AbortSignal) => Promise<string | undefined>; extract?: typeof extractExecutable; idleTimeoutMs?: number }): Promise<ManagedAntigravity> {
	const { directory, release, signal } = input;
	if (!release.url.startsWith("https://")) throw new Error("Antigravity downloads must use https.");
	const releaseId = release.sha512.slice(0, 64), versions = path.join(directory, "versions"), destination = path.join(versions, releaseId);
	await mkdir(versions, { recursive: true });
	const current = managedAntigravity(directory);
	if (current?.version === release.version && path.dirname(current.executablePath) === destination) return current;
	if (installedRelease(directory, releaseId)?.version === release.version) return activate(directory, releaseId);
	const staging = path.join(versions, `.install-${randomUUID()}`);
	await mkdir(staging, { recursive: true });
	try {
		const download = path.join(staging, "download");
		input.onProgress?.({ phase: "downloading", downloadedBytes: 0 });
		// The download stops when the user cancels, or when Google sends nothing (headers or body) for idleTimeoutMs.
		const transfer = new AbortController();
		let stalled = false, idle: ReturnType<typeof setTimeout> | undefined;
		const waitForData = () => { clearTimeout(idle); idle = setTimeout(() => { stalled = true; transfer.abort(); }, input.idleTimeoutMs ?? downloadIdleTimeoutMs); };
		const cancel = () => transfer.abort();
		signal.addEventListener("abort", cancel, { once: true });
		if (signal.aborted) cancel();
		const failure = (fallback: Error) => signal.aborted ? new Error("Installation cancelled.") : stalled ? new Error("The Antigravity download stopped sending data and was stopped. Check the network connection, then try again.") : fallback;
		try {
			let response: Response;
			waitForData();
			try { response = await (input.request ?? fetch)(release.url, { signal: transfer.signal }); }
			catch { throw failure(new Error("Could not download Antigravity from Google. Check the network connection and any proxy settings, then try again.")); }
			if (!response.ok || !response.body || (response.url && !response.url.startsWith("https://"))) throw new Error("Could not download Antigravity from Google. Check the network connection and any proxy settings, then try again.");
			const length = Number(response.headers.get("content-length"));
			const totalBytes = Number.isSafeInteger(length) && length > 0 && length <= maxDownloadBytes ? length : undefined;
			const file = await open(download, "wx", 0o600);
			let downloadedBytes = 0, reported = 0;
			try {
				waitForData();
				for await (const chunk of response.body as unknown as AsyncIterable<Uint8Array>) {
					waitForData();
					if (signal.aborted || stalled) throw failure(new Error("Installation cancelled."));
					downloadedBytes += chunk.byteLength;
					if (downloadedBytes > maxDownloadBytes) throw new Error("The Antigravity download exceeded its allowed size.");
					await file.write(chunk);
					if (downloadedBytes - reported >= 256 * 1024) { reported = downloadedBytes; input.onProgress?.({ phase: "downloading", downloadedBytes, ...totalBytes ? { totalBytes } : {} }); }
				}
			} catch (error) {
				throw failure(error instanceof Error && /Antigravity/.test(error.message) ? error : new Error("Could not download Antigravity from Google. Check the network connection and any proxy settings, then try again."));
			} finally { await file.close(); }
		} finally { clearTimeout(idle); signal.removeEventListener("abort", cancel); }
		// The file on disk is what runs, so that is what is hashed (a short write would otherwise go unnoticed).
		if (await fileSha512(download) !== release.sha512) throw new Error("The Antigravity download failed its checksum check. Nothing was installed.");
		input.onProgress?.({ phase: "extracting" });
		const executablePath = path.join(staging, release.executable);
		if (release.format === "executable") await rename(download, executablePath);
		else { await (input.extract ?? extractExecutable)(download, release.executable, staging, signal); await rm(download, { force: true }); }
		const bytes = statSync(executablePath).size;
		if (process.platform !== "win32") await chmod(executablePath, 0o755);
		input.onProgress?.({ phase: "verifying" });
		const reportedVersion = await (input.version ?? reportedAntigravityVersion)(executablePath, signal);
		if (signal.aborted) throw new Error("Installation cancelled.");
		if (reportedVersion !== release.version) throw new Error("The downloaded Antigravity CLI did not identify as the expected release. Nothing was installed.");
		await writeFile(path.join(staging, recordName), JSON.stringify({ version: release.version, sha512: release.sha512, executable: { name: release.executable, bytes } }), { mode: 0o600 });
		// An incomplete folder for this release (a stopped install) is replaced; a complete one returned above.
		await rm(destination, { recursive: true, force: true });
		await rename(staging, destination);
		return await activate(directory, releaseId);
	} finally { await rm(staging, { recursive: true, force: true }).catch(() => {}); }
}
