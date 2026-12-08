import { RequestError, type ClientConnection, type PromptResponse, type ToolCallUpdate } from "@agentclientprotocol/sdk";
import type { Account, Task } from "../shared/workspace";
import type { McpConnection } from "../shared/mcp";
import type { HarnessUsage } from "../shared/usageLedger";
import type { AttachmentContent } from "./attachments";
import { AgentInputRejectedError, type AgentAdapter, type AgentCallbacks } from "./agentAdapter";
import { AcpAdapter } from "./acpAdapter";
import { antigravityArgs, antigravityAuthMethod, antigravityEnvironment, assertAntigravityVersion, parseAntigravityVersion, prepareAntigravityProfile, resolveAntigravityCommand } from "./antigravityLaunch";
import { antigravityFailure, watchAntigravityTurn } from "./antigravityOutcome";

/** agy answers 1 or 2; Phaseo sends the SDK's version. */
export const antigravityProtocolVersions = [1, 2] as const;

/** Whether an ACP error means the profile has no usable sign-in (agy 1.5 says "No browser is available here" when it would open one). */
export function antigravitySignInRequired(error: unknown) {
	return error instanceof RequestError && (error.code === -32000 || (error.code === -32603 && /^No browser is available here/.test(error.message)));
}

/** Checks the agy version and signs the profile in with its stored Google sign-in, before any session opens. */
export async function antigravityStart(connection: ClientConnection, initialized: { agentInfo?: { version?: string } | null }) {
	try { assertAntigravityVersion(parseAntigravityVersion(initialized.agentInfo?.version)); }
	catch (error) { throw new AgentInputRejectedError(error instanceof Error ? error.message : "Update Antigravity.", { cause: error }); }
	try { await connection.agent.request("authenticate", { methodId: antigravityAuthMethod }); }
	catch (error) {
		if (antigravitySignInRequired(error)) throw new AgentInputRejectedError("Sign in to this Antigravity account in Settings → Accounts, then resume the chat.", { cause: error });
		throw error;
	}
}

/** The model id prices are looked up by: agy names one model with effort and routing suffixes. */
export function antigravityRateModel(model: string) {
	return model.replace(/(?:-(?:minimal|low|medium|high|xhigh|max|thinking|tiered|orchestrator))+$/i, "");
}

/** One turn's tokens from the prompt result. In agy 1.5+ input excludes cache reads, and output already includes thinking. */
export function antigravityUsage(result: PromptResponse, key: string, model?: string): HarnessUsage | undefined {
	const usage = result.usage;
	if (!usage) return undefined;
	const count = (value: unknown) => typeof value === "number" && Number.isFinite(value) && value > 0 ? Math.round(value) : 0;
	const tokens = { input: count(usage.inputTokens), cached: count(usage.cachedReadTokens), cacheWrite: count(usage.cachedWriteTokens), output: count(usage.outputTokens), reasoning: count(usage.thoughtTokens) };
	if (!tokens.input && !tokens.cached && !tokens.cacheWrite && !tokens.output) return undefined;
	return { key, ...tokens, ...model ? { model: antigravityRateModel(model) } : {} };
}

const field = (value: unknown, ...names: string[]) => { const record = value && typeof value === "object" ? value as Record<string, unknown> : {}; return names.map(name => record[name]).find(entry => entry !== undefined && entry !== null); };
/** agy reports run_command as completed even when the shell exits non-zero; the exit code in its output decides. */
export function antigravityToolStatus(tool: ToolCallUpdate): ToolCallUpdate["status"] {
	const command = field(tool.rawInput, "CommandLine", "command_line", "commandLine", "command") ?? field(tool.rawOutput, "commandLine", "command_line");
	const exitCode = field(tool.rawOutput, "exitCode", "exit_code");
	const execute = tool.kind === "execute" || (!tool.kind && typeof command === "string" && command.trim() !== "");
	return execute && tool.status === "completed" && typeof exitCode === "number" && exitCode !== 0 ? "failed" : tool.status;
}

/** Google Antigravity's `agy` CLI over ACP, in the account's own profile. */
export class AntigravityAdapter implements AgentAdapter {
	private adapter?: AcpAdapter;
	private cancelled = false;
	constructor(private readonly mcp: McpConnection[] = []) {}
	async run(task: Task, cwd: string, text: string, callbacks: AgentCallbacks, account?: Account, attachments: AttachmentContent[] = []) {
		if (!account) throw new AgentInputRejectedError("Add an Antigravity account in Settings → Accounts and sign in to it.");
		if (account.harness !== "antigravity" || account.kind !== "native" || !account.configDirectory) throw new AgentInputRejectedError("Choose a native Antigravity profile.");
		const profile = account.configDirectory;
		try {
			prepareAntigravityProfile(profile);
			const command = await resolveAntigravityCommand();
			if (this.cancelled) throw new AgentInputRejectedError("Task stopped.");
			this.adapter = new AcpAdapter({ id: "antigravity", name: "Antigravity", executable: command.executable, arguments: [...command.prefix, ...antigravityArgs(profile)] }, this.mcp, antigravityEnvironment(account), {
				protocolVersions: antigravityProtocolVersions,
				// agy swaps its diff edits for whole-file writes when the client offers them; it edits and runs commands itself.
				clientTools: false,
				resume: "resume",
				afterInitialize: antigravityStart,
				toolStatus: antigravityToolStatus,
				promptOutcome: async (sessionId, promptId, turn) => {
					const check = await watchAntigravityTurn(profile, sessionId);
					return result => {
						const usage = antigravityUsage(result, `antigravity:${sessionId}:${promptId}`, task.model !== "default" ? task.model : undefined);
						if (usage) turn.onUsage?.(usage);
						const log = check();
						const failure = antigravityFailure(result.stopReason, log.errorText, log.reachedModel);
						if (failure) throw new Error(failure.message);
					};
				},
			});
		} catch (error) { if (error instanceof AgentInputRejectedError) throw error; throw new AgentInputRejectedError("Install the Antigravity CLI (agy) to use this harness.", { cause: error }); }
		await this.adapter.run(task, cwd, text, callbacks, account, attachments);
	}
	async cancel() { this.cancelled = true; await this.adapter?.cancel(); }
}
