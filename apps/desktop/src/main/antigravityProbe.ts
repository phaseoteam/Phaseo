import { spawn } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { Readable, Writable } from "node:stream";
import { client, ndJsonStream, PROTOCOL_VERSION, RequestError } from "@agentclientprotocol/sdk";
import type { Account, AccountStatus, ModelOption } from "../shared/workspace";
import { acpModels } from "./acpModels";
import { antigravityArgs, antigravityEnvironment, parseAntigravityVersion, prepareAntigravityProfile, resolveAntigravityCommand } from "./antigravityLaunch";
import { antigravityProtocolVersions, antigravityStart, antigravitySignInRequired } from "./antigravityAdapter";
import { AgentInputRejectedError } from "./agentAdapter";
import { readAntigravityLimits } from "./antigravityLimits";
import { explainAntigravityFailure } from "./nodeRuntime";

export type AntigravityProbe = { status: AccountStatus; models: ModelOption[]; version?: string };

/**
 * One ACP start of a profile: whether it is signed in, and (when it is) the models a fresh session offers. Runs in an
 * empty folder with no client tools, so the check never touches a project.
 */
export async function antigravityProbe(account: Account, signal: AbortSignal = AbortSignal.timeout(30000)): Promise<AntigravityProbe> {
	const environment = antigravityEnvironment(account);
	prepareAntigravityProfile(account.configDirectory!);
	const command = await resolveAntigravityCommand();
	if (signal.aborted) throw new Error("Account status check cancelled.");
	const cwd = await mkdtemp(path.join(tmpdir(), "phaseo-antigravity-check-"));
	const child = spawn(command.executable, [...command.prefix, ...antigravityArgs(account.configDirectory!)], { cwd, windowsHide: true, shell: false, stdio: ["pipe", "pipe", "pipe"], env: { ...process.env, ELECTRON_RUN_AS_NODE: "1", ...environment } });
	child.stderr.resume();
	const connection = client({ name: "phaseo-account-check" }).connect(ndJsonStream(Writable.toWeb(child.stdin), Readable.toWeb(child.stdout) as ReadableStream<Uint8Array>));
	child.on("error", () => connection.close(new Error("Antigravity could not start. Install the Antigravity CLI (agy).")));
	let closed = false, answered = false;
	child.stdout.once("end", () => { closed = true; });
	child.on("exit", () => { closed = true; connection.close(new Error("Antigravity stopped during the account check.")); });
	const abort = () => connection.close(new Error("Account status check cancelled."));
	signal.addEventListener("abort", abort, { once: true });
	try {
		const initialized = await connection.agent.request("initialize", { protocolVersion: PROTOCOL_VERSION, clientInfo: { name: "phaseo-desktop", version: "0.1.0" }, clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false } });
		if (!(antigravityProtocolVersions as readonly number[]).includes(initialized.protocolVersion)) throw new Error("Antigravity uses an unsupported ACP protocol version.");
		const version = parseAntigravityVersion(initialized.agentInfo?.version);
		const checkedAt = new Date().toISOString();
		try { await antigravityStart(connection, initialized); answered = true; }
		catch (error) {
			if (error instanceof AgentInputRejectedError && antigravitySignInRequired(error.cause)) return { status: { checkedAt, authenticated: false }, models: [], ...version ? { version } : {} };
			throw error;
		}
		const session = await connection.agent.request("session/new", { cwd, mcpServers: [] });
		return { status: { checkedAt, authenticated: true, method: "Google account" }, models: acpModels(session.configOptions), ...version ? { version } : {} };
	} catch (error) { throw earlyAntigravityExit(error, { closed, answered, aborted: signal.aborted }); }
	finally { signal.removeEventListener("abort", abort); connection.close(); child.kill(); await rm(cwd, { recursive: true, force: true }).catch(() => {}); }
}

/**
 * agy closing its side before it answered initialize and authenticate means it could not run, which a missing Node.js
 * would explain; the "ACP connection closed" rejection can arrive before the exit event. Cancellation and errors agy
 * answered with (sign-in, protocol, version) are kept as they are.
 */
export function earlyAntigravityExit(error: unknown, state: { closed: boolean; answered: boolean; aborted: boolean }, explain: (error: unknown) => unknown = explainAntigravityFailure) {
	// Errors agy answered with (protocol, sign-in, version) are never read as a closed pipe, whatever their wording.
	if (state.aborted || state.answered || error instanceof RequestError || error instanceof AgentInputRejectedError) return error;
	// Writing to a closed pipe (EPIPE, ECONNRESET) can reject before stdout ends or the exit event arrives; the SDK's own
	// close is exactly "ACP connection closed", and the exit handler's is this file's own message.
	const pipeClosed = error instanceof Error && (["EPIPE", "ECONNRESET"].includes(String((error as NodeJS.ErrnoException).code)) || error.message === "ACP connection closed" || error.message === "Antigravity stopped during the account check.");
	if (!pipeClosed && !state.closed) return error;
	return explain(new Error("Antigravity stopped before it answered. Check its installation and try again.", { cause: error }));
}

export async function antigravityAccountStatus(account: Account, signal: AbortSignal, readLimits = true): Promise<AccountStatus> {
	const deadline = AbortSignal.timeout(30_000);
	const { status, version } = await antigravityProbe(account, AbortSignal.any([signal, deadline]));
	if (!status.authenticated) return status;
	// agy usage reads the profile's quota with its sign-in, so it waits for usage access; the sign-in probe does not.
	if (!readLimits) return { ...status, needsUsageAccess: true };
	return { ...status, ...await readAntigravityLimits(account, version, signal, deadline), checkedAt: new Date().toISOString() };
}
