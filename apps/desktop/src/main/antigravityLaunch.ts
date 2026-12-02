import { execFile } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import type { Account } from "../shared/workspace";
import { resolveNativeCommand } from "./nativeProcess";

/** Antigravity 1.5.0 serves only allowlisted editors; earlier releases have no usable ACP server. */
export const minimumAntigravityVersion = [1, 5, 1] as const;
/** The sign-in method Phaseo profiles use: a Google account, through agy's own `--login`. */
export const antigravityAuthMethod = "oauth-personal";
export const antigravityAppDirectory = "antigravity-acp";

export async function resolveAntigravityCommand() { return resolveNativeCommand("agy"); }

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
	const command = await resolveAntigravityCommand();
	const output = await new Promise<string>((resolve, reject) => execFile(command.executable, [...command.prefix, "--version"], { windowsHide: true, shell: false, timeout: 5000, maxBuffer: 16 * 1024, encoding: "utf8", env: { ...process.env, AGY_CLI_DISABLE_AUTO_UPDATE: "true" } }, (error, stdout) => error ? reject(new Error("The Antigravity version check failed. Check its installation and try again.")) : resolve(stdout)));
	// Only the version is shown: never arbitrary CLI output.
	const version = output.split(/\r?\n/).map(line => parseAntigravityVersion(line)).find(Boolean);
	if (!version) throw new Error("Antigravity did not return a recognized version. Check its installation and try again.");
	return version;
}
