import { spawn } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { createInterface } from "node:readline";
import type { Account } from "../shared/workspace";
import { antigravityArgs, antigravityEnvironment, prepareAntigravityProfile, resolveAntigravityCommand } from "./antigravityLaunch";
import { explainAntigravityFailure } from "./nodeRuntime";

/** Where `agy acp --login` sends Google; that page shows a code the person pastes back. */
const codeRedirect = "https://antigravity.google/oauth-callback";
type PendingLogin = { url: string; state: string };

/** The Google sign-in link agy printed, when it is one for this flow; undefined for anything else. */
export function antigravityLoginUrl(value: string): PendingLogin | undefined {
	if (value.length > 8192 || /\s/.test(value)) return undefined;
	let url: URL;
	try { url = new URL(value); } catch { return undefined; }
	const one = (name: string) => url.searchParams.getAll(name).length === 1 ? url.searchParams.get(name) : null;
	const state = one("state");
	if (url.origin !== "https://accounts.google.com" || url.pathname !== "/o/oauth2/auth" || url.username || url.password || url.hash || one("response_type") !== "code" || one("redirect_uri") !== codeRedirect || !state || state.length > 512) return undefined;
	return { url: url.href, state };
}

/** What agy reads after its link: the code the Antigravity page shows, or that page's URL for this sign-in. Undefined for anything else. */
export function antigravityLoginResponse(pending: PendingLogin, response: string): string | undefined {
	const value = response.trim();
	if (/^[\w./~-]{1,2048}$/.test(value)) return value;
	if (value.length > 8192 || /\s/.test(value)) return undefined;
	let url: URL;
	try { url = new URL(value); } catch { return undefined; }
	if (`${url.origin}${url.pathname}` !== codeRedirect || url.username || url.password || url.searchParams.getAll("state").length !== 1 || url.searchParams.get("state") !== pending.state || url.searchParams.getAll("code").length !== 1 || !url.searchParams.get("code")) return undefined;
	return value;
}

/**
 * Google sign-in for one Antigravity profile through agy's own `--login`, which stores the sign-in where its ACP server
 * reads it. The link opens in the browser; the person pastes the code it shows, which `onCode` lets them submit.
 * Neither the link's output nor the code is kept or logged.
 */
export async function antigravitySignIn(account: Account, openUrl: (url: string) => Promise<void>, onCode: (submit: (code: string) => void) => void, signal: AbortSignal): Promise<void> {
	const environment = antigravityEnvironment(account);
	if (signal.aborted) throw new Error("Sign-in cancelled.");
	prepareAntigravityProfile(account.configDirectory!);
	const command = await resolveAntigravityCommand();
	if (signal.aborted) throw new Error("Sign-in cancelled.");
	const cwd = await mkdtemp(path.join(tmpdir(), "phaseo-antigravity-login-"));
	// Without a display agy prints the link instead of opening a browser itself.
	const child = spawn(command.executable, [...command.prefix, ...antigravityArgs(account.configDirectory!), "--login"], { cwd, windowsHide: true, shell: false, stdio: ["pipe", "pipe", "pipe"], env: { ...process.env, ...environment, DISPLAY: undefined, WAYLAND_DISPLAY: undefined } });
	child.stderr.resume();
	let fail: ((error: Error) => void) | undefined;
	const cancel = () => { fail?.(new Error("Sign-in cancelled.")); child.kill(); };
	signal.addEventListener("abort", cancel, { once: true });
	const deadline = setTimeout(() => { fail?.(new Error("Antigravity sign-in timed out.")); child.kill(); }, 10 * 60 * 1000);
	try {
		await new Promise<void>((resolve, reject) => {
			fail = reject;
			let pending: PendingLogin | undefined;
			createInterface({ input: child.stdout }).on("line", line => {
				const value = line.trim();
				if (pending || !value.startsWith("https://accounts.google.com/")) return;
				pending = antigravityLoginUrl(value);
				if (!pending) { reject(new Error("Antigravity returned an invalid Google sign-in link.")); child.kill(); return; }
				const login = pending;
				openUrl(login.url).then(() => onCode(code => {
					const response = antigravityLoginResponse(login, code);
					if (!response) throw new Error("Paste the code from the Antigravity page, or that page's address.");
					child.stdin.write(`${response}\n`);
				}), error => { reject(error instanceof Error ? error : new Error("The sign-in page could not open.")); child.kill(); });
			});
			child.once("error", () => reject(new Error("Antigravity sign-in could not start. Install the Antigravity CLI (agy).")));
			// Stopping before it printed a link means agy itself could not run, which a missing Node.js would explain.
			child.once("exit", code => code === 0 && pending && !signal.aborted ? resolve() : reject(pending || signal.aborted ? new Error("Antigravity could not finish Google sign-in. Start sign-in again.") : explainAntigravityFailure(new Error("Antigravity stopped before showing a Google sign-in link. Check its installation and start sign-in again."))));
			if (signal.aborted) cancel();
		});
	} finally { clearTimeout(deadline); signal.removeEventListener("abort", cancel); child.kill(); await rm(cwd, { recursive: true, force: true }).catch(() => {}); }
}
