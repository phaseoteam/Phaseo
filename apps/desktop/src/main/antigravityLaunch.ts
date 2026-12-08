import { execFile } from "node:child_process";
import { accessSync, constants, mkdirSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import type { Account } from "../shared/workspace";
import { managedAntigravity, reportedAntigravityVersion, type ManagedAntigravity } from "./antigravityInstallation";
import { resolveNativeCommand } from "./nativeProcess";

/**
 * The first executable file named `name` in PATH (POSIX), as an absolute path, or undefined. A relative PATH entry is
 * resolved against this app's folder now, since agy is later started from a temporary or project folder.
 */
export function findExecutableOnPath(name: string, value = process.env.PATH ?? "", executable = (file: string) => { try { accessSync(file, constants.X_OK); return statSync(file).isFile(); } catch { return false; } }, cwd = process.cwd()) {
	for (const directory of value.split(":")) {
		if (!directory) continue;
		const candidate = path.posix.resolve(cwd, directory, name);
		if (executable(candidate)) return candidate;
	}
	return undefined;
}

/** Antigravity 1.5.0 serves only allowlisted editors; earlier releases have no usable ACP server. */
export const minimumAntigravityVersion = [1, 5, 1] as const;
/** The sign-in method Phaseo profiles use: a Google account, through agy's own `--login`. */
export const antigravityAuthMethod = "oauth-personal";
export const antigravityAppDirectory = "antigravity-acp";

/** `agy usage --json` (Usage & limits) arrived in 1.5.22, so a managed copy older than this offers an update. */
export const minimumUsageVersion = [1, 5, 22] as const;

/** Where Phaseo keeps its own copy of the CLI (antigravityInstallation.ts); set once main knows its user-data folder. */
let managedDirectory: string | undefined;
export function setManagedAntigravityDirectory(directory: string) { managedDirectory = directory; }
export function managedAntigravityDirectory() { return managedDirectory; }

export type AntigravityInstallation = { executable: string; prefix: string[]; source: "path" | "managed"; version?: string };
type InstallationSources = { onPath: () => Promise<{ executable: string; prefix: string[] } | undefined>; pathVersion: (executable: string) => Promise<string | undefined>; managed: () => ManagedAntigravity | undefined };

// `agy --version` on PATH, by file and its size and time, so each chat doesn't start the CLI twice.
const pathVersions = new Map<string, { stamp: string; version?: string }>();
async function cachedPathVersion(executable: string) {
	let stamp = "";
	try { const info = statSync(executable); stamp = `${info.size}:${info.mtimeMs}`; } catch { /* Not a file Phaseo can stat (a POSIX name); checked each time. */ }
	const cached = pathVersions.get(executable);
	if (stamp && cached?.stamp === stamp) return cached.version;
	const version = await reportedAntigravityVersion(executable);
	if (stamp) pathVersions.set(executable, { stamp, version });
	return version;
}
const defaultSources: InstallationSources = {
	onPath: async () => {
		if (process.platform === "win32") return resolveNativeCommand("agy").catch(() => undefined);
		// resolveNativeCommand returns the bare name elsewhere, even when nothing is installed; only a real file counts.
		const executable = findExecutableOnPath("agy");
		return executable ? { executable, prefix: [] } : undefined;
	},
	pathVersion: cachedPathVersion,
	managed: () => managedDirectory ? managedAntigravity(managedDirectory) : undefined,
};

/**
 * Which agy runs, as T3 Code chooses (82a879acd9): the one on PATH when it reports a version new enough for Phaseo;
 * otherwise Phaseo's managed copy; otherwise whatever is on PATH (too old, or no version), so the ACP handshake or the
 * "too old" message says what to update.
 */
export async function resolveAntigravityInstallation(sources: InstallationSources = defaultSources): Promise<AntigravityInstallation> {
	const onPath = await sources.onPath();
	const pathVersion = onPath ? await sources.pathVersion(onPath.executable) : undefined;
	if (onPath && pathVersion && antigravityVersionAtLeast(pathVersion, minimumAntigravityVersion)) return { ...onPath, source: "path", version: pathVersion };
	const managed = sources.managed();
	if (managed) return { executable: managed.executablePath, prefix: [], source: "managed", version: managed.version };
	if (onPath) return { ...onPath, source: "path", ...pathVersion ? { version: pathVersion } : {} };
	throw new Error("Install the Antigravity CLI (agy) to use this harness.");
}

export async function resolveAntigravityCommand() { const { executable, prefix } = await resolveAntigravityInstallation(); return { executable, prefix }; }

/** `agy acp` with the account's own profile: agy places its app data beneath --gemini-dir, even for an absolute path. */
export function antigravityArgs(profile: string): string[] { return ["acp", "--gemini-dir", profile, "--app-data-dir", antigravityAppDirectory]; }

// Inherited Google credentials or projects would route a profile to another account or bill it elsewhere.
const removed = new Set(["GEMINI_API_KEY", "GOOGLE_API_KEY", "GOOGLE_APPLICATION_CREDENTIALS", "GOOGLE_CLOUD_PROJECT", "GOOGLE_CLOUD_LOCATION", "GOOGLE_CLOUD_QUOTA_PROJECT", "GOOGLE_GENAI_USE_VERTEXAI", "GCLOUD_PROJECT", "CLOUDSDK_CORE_PROJECT", "AGY_ACP_CCPA_PROJECT", "AGY_ACP_ENABLE_OAUTH", "GEMINI_HOME", "AGY_ACP_FORCE_FILE_STORAGE", "AGY_CLI_FORCE_FILE_TOKEN_STORAGE", "AGY_CLI_DISABLE_AUTO_UPDATE", "BROWSER", "CHROME_CRASHPAD_PIPE_NAME"]);

/**
 * The environment for one Antigravity profile, as overrides on process.env (undefined removes a variable; Windows names
 * are matched without case). Never carries a credential: the Google sign-in lives in the profile.
 */
export function antigravityEnvironment(account: Account, base: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
	if (account.harness !== "antigravity" || account.kind !== "native" || !account.configDirectory) throw new Error("Choose a native Antigravity profile.");
	return {
		...Object.fromEntries(Object.keys(base).filter(name => removed.has(name.toUpperCase())).map(name => [name, undefined])),
		// Older agy releases use the SSH fallback. Newer ones can use a shared keyring even over SSH.
		SSH_CONNECTION: base.SSH_CONNECTION || "127.0.0.1 0 127.0.0.1 0",
		GEMINI_HOME: account.configDirectory,
		AGY_ACP_FORCE_FILE_STORAGE: "1",
		AGY_CLI_FORCE_FILE_TOKEN_STORAGE: "1",
		// agy reads only the string "true"; with "1" it keeps updating itself.
		AGY_CLI_DISABLE_AUTO_UPDATE: "true",
		PYTHONUNBUFFERED: "1",
	};
}

/** Writes the profile's ACP settings: the sign-in method, so agy's own sign-out clears only that one. Never a credential. */
export function prepareAntigravityProfile(profile: string) {
	const directory = path.join(profile, antigravityAppDirectory);
	mkdirSync(directory, { recursive: true, mode: 0o700 });
	writeFileSync(path.join(directory, "settings.json"), `${JSON.stringify({ auth: { type: antigravityAuthMethod } }, null, 2)}\n`, { mode: 0o600 });
}

/** The x.y.z in agy's reported version ("agy_acp_server_1.5.12", "v1.5.12", "1.5.12"). */
export function parseAntigravityVersion(value: unknown): string | undefined {
	return typeof value === "string" ? /(?:^|[_\sv])(\d{1,6}\.\d{1,6}\.\d{1,6})(?:$|[\s+-])/.exec(value.trim())?.[1] : undefined;
}

export function antigravityVersionAtLeast(version: string, minimum: readonly [number, number, number]) {
	const parts = version.split(".").map(Number);
	const different = minimum.findIndex((part, index) => part !== parts[index]);
	return different === -1 || parts[different] > minimum[different];
}

/** Refuses an agy that cannot serve Phaseo; an unreported version is let through for the protocol to decide. */
export function assertAntigravityVersion(version: string | undefined) {
	if (version && !antigravityVersionAtLeast(version, minimumAntigravityVersion)) throw new Error(`Antigravity ${version} is too old for Phaseo. Update agy to ${minimumAntigravityVersion.join(".")} or later.`);
}

/** The installed agy's version, from `agy --version`, without a shell, login or model request. */
export async function antigravityVersion(): Promise<string> {
	const command = await resolveAntigravityInstallation();
	if (command.version) return command.version;
	const output = await new Promise<string>((resolve, reject) => execFile(command.executable, [...command.prefix, "--version"], { windowsHide: true, shell: false, timeout: 5000, maxBuffer: 16 * 1024, encoding: "utf8", env: { ...process.env, AGY_CLI_DISABLE_AUTO_UPDATE: "true" } }, (error, stdout) => error ? reject(new Error("The Antigravity version check failed. Check its installation and try again.")) : resolve(stdout)));
	// Only the version is shown: never arbitrary CLI output.
	const version = output.split(/\r?\n/).map(line => parseAntigravityVersion(line)).find(Boolean);
	if (!version) throw new Error("Antigravity did not return a recognized version. Check its installation and try again.");
	return version;
}
