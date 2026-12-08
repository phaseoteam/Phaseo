import { claudeSubagent } from "./nativeSubagents";
import { confirmClaudeNativeAction } from "./claudeNativeActions";
import { nativeActionText, type NativeAction } from "../shared/nativeActions";
import { parsePlanSteps, type PlanStep } from "../shared/planSteps";
import { query } from "@anthropic-ai/claude-agent-sdk";
import type { SDKUserMessage } from "@anthropic-ai/claude-agent-sdk";
import type { Account, AgentQuestion, Task } from "../shared/workspace";
import { nativeAccountEnvironment } from "./nativeAccountEnvironment";
import type { AgentAdapter, AgentCallbacks } from "./agentAdapter";
import { resolveNativeCommand } from "./nativeProcess";
import type { AttachmentContent } from "./attachments";
import { attachmentPrompt } from "./attachmentPrompt";
import { claudeRunOptions } from "./claudeModels";
import { nativeMcpName, type McpConnection, stdioEnvironment } from "../shared/mcp";
import { waitClaudeMcp } from "./claudeMcp";
import { AgentInputRejectedError } from "./agentAdapter";
import { respondMcpElicitation } from "./mcpElicitation";
import { orchestrationInstructions } from "../shared/orchestration";
import { claudeUsage } from "./harnessUsage";
import { handoffPrompt } from "./handoffPrompt";
import { claudePluginRoots } from "./agentPlugins/registry";

/** AskUserQuestion's questions for the answer panel: header, options with descriptions and Markdown previews, and an own answer. */
export function claudeQuestions(raw: unknown[]): AgentQuestion[] {
	return raw.flatMap((value, index) => {
		if (!value || typeof value !== "object") return [];
		const entry = value as Record<string, unknown>;
		const question = typeof entry.question === "string" ? entry.question.trim() : "";
		if (!question) return [];
		const options = Array.isArray(entry.options) ? entry.options.flatMap(option => {
			const item = option && typeof option === "object" ? option as Record<string, unknown> : {};
			const label = typeof item.label === "string" ? item.label.trim() : "";
			return label ? [{ label, ...(typeof item.description === "string" && item.description.trim() ? { description: item.description.trim() } : {}), ...(typeof item.preview === "string" && item.preview.trim() ? { preview: item.preview } : {}) }] : [];
		}) : [];
		return [{ id: String(index), header: typeof entry.header === "string" && entry.header.trim() ? entry.header.trim() : `Question ${index + 1}`, question, options, isOther: true, multiSelect: entry.multiSelect === true }];
	});
}

/** Claude Code's --resume failure when the saved conversation is gone (deleted, or never written). */
const conversationNotFound = "No conversation found with session ID";
/** The session this turn resumed no longer exists; the turn has not started. */
export class ClaudeSessionMissingError extends Error {}

const claudeBackgroundGuide = "- To wait for a background command or Monitor you started (a build, a test run), call background_wait with its task id before you end your turn; you are woken when it finishes.";

export class ClaudeAdapter implements AgentAdapter {
	private controller = new AbortController();
	constructor(private readonly mcp: McpConnection[] = []) {}
	/**
	 * Runs a turn. When the saved conversation is gone, the chat drops it and sends the same message once to a fresh session,
	 * with the conversation so far (and its files) as handoff context. A native action goes back to the queue instead; a
	 * /compact, often the automatic one queued before the person's message, has nothing to compact and ends quietly.
	 */
	async run(task: Task, cwd: string, text: string, callbacks: AgentCallbacks, account?: Account, attachments: AttachmentContent[] = [], nativeAction?: NativeAction): Promise<void> {
		try { return await this.attempt(task, cwd, text, callbacks, account, attachments, nativeAction); }
		catch (error) {
			if (!(error instanceof ClaudeSessionMissingError) || this.controller.signal.aborted) throw error;
			let carried: AttachmentContent[] | undefined;
			try { carried = await callbacks.onSessionReset?.(); }
			// Only a retry needs the files; the session is cleared before they load.
			catch (reset) { if (!nativeAction && (attachments.length || text.trim() !== "/compact")) throw new AgentInputRejectedError(reset instanceof Error ? reset.message : "This conversation cannot move to a new session.", { cause: reset }); }
			if (nativeAction) throw new AgentInputRejectedError("The saved Claude conversation no longer exists. Send again to continue in a new session with this chat as context.", { cause: error });
			if (!attachments.length && text.trim() === "/compact") {
				callbacks.onActivity?.({ id: "compaction:missing-session", type: "compaction", title: "Nothing to compact", text: "The saved Claude conversation no longer exists. The next message starts a new session with this chat as context.", status: "completed" });
				return;
			}
			const fresh: Task = { ...task, nativeSessionId: undefined, nativeForkFrom: undefined, handoffFrom: task.handoffFrom ?? "claude" };
			// Most recent messages that fit: the person cannot ask for a summary in a chat whose session is gone.
			return await this.attempt(fresh, cwd, handoffPrompt(fresh, text, { fit: true }), callbacks, account, carried ?? attachments, undefined, true);
		}
	}
	private async attempt(task: Task, cwd: string, text: string, callbacks: AgentCallbacks, account?: Account, attachments: AttachmentContent[] = [], nativeAction?: NativeAction, recovering = false): Promise<void> {
		const command = await resolveNativeCommand("claude");
		if (nativeAction) text = nativeActionText(nativeAction);
		const manualCompact = !attachments.length && text.trim() === "/compact";
		if (manualCompact) text = "/compact";
		const tuning = claudeRunOptions(task.model, task.modelOptions);
		if (tuning.promptPrefix && !nativeAction && !text.trimStart().startsWith("/")) text = tuning.promptPrefix + text;
		const images = attachments.filter(attachment => attachment.kind === "image");
		const content: SDKUserMessage["message"]["content"] = [{ type: "text", text: attachmentPrompt(text, attachments) }, ...images.map(attachment => ({ type: "image" as const, source: { type: "base64" as const, media_type: attachment.mimeType as "image/png" | "image/jpeg" | "image/gif" | "image/webp", data: attachment.dataUrl!.split(",")[1] } }))];
		// Chat admits only the orchestration server: no built-in tools (tools: []), no other MCP (strictMcpConfig) and canUseTool denies the rest.
		const managedMcp = task.mode === "chat" ? this.mcp.filter(server => server.orchestration) : this.mcp; const gated = !!nativeAction || !!managedMcp.length; let promptAllowed = !gated; let releasePrompt!: () => void;
		const gate = gated ? new Promise<void>(resolve => { releasePrompt = resolve; }) : Promise.resolve(); const signal = this.controller.signal;
		const orchestration = managedMcp.find(server => server.orchestration), orchestrationTool = orchestration ? `mcp__${nativeMcpName(orchestration)}__` : undefined;
		// Claude ends its background shells when its input closes, so a turn waiting on one (background_wait) keeps the input open until they finish.
		const background = orchestrationTool ? callbacks.background : undefined;
		let release!: () => void; const held = background ? new Promise<void>(resolve => { release = resolve; }) : Promise.resolve();
		if (!background) release = () => undefined;
		let cleanup: (() => void) | undefined;
		const resuming = Boolean(task.nativeSessionId || task.nativeForkFrom);
		let stderrTail = "", received = false, initialized = false, savedSession = false;
		async function* prompt(): AsyncGenerator<SDKUserMessage> { await gate; if (promptAllowed && !signal.aborted) { yield { type: "user", message: { role: "user", content }, parent_tool_use_id: null, session_id: "" }; await Promise.race([held, new Promise(resolve => signal.addEventListener("abort", resolve, { once: true }))]); } }
		const execution = query({ prompt: images.length || gated ? prompt() : attachmentPrompt(text, attachments), options: {
			cwd,
			mcpServers: Object.fromEntries(managedMcp.map(server => [nativeMcpName(server), server.transport === "stdio" ? { command: server.executable, args: server.arguments, env: stdioEnvironment(server) } : { type: "http" as const, url: server.url, ...(server.headers ? { headers: server.headers } : {}) }])),
			...(task.mode === "chat" ? { strictMcpConfig: true } : {}),
			// The SDK otherwise sends an empty system prompt, so this adds only the shared orchestration guidance.
			...(orchestration ? { systemPrompt: `${orchestrationInstructions}
${claudeBackgroundGuide}` } : {}),
			...(account?.configDirectory ? { env: { ...process.env, ...nativeAccountEnvironment(account) } } : {}),
			pathToClaudeCodeExecutable: command.executable,
			abortController: this.controller,
			// Kept only to recognise a resume of a conversation that no longer exists.
			stderr: data => { stderrTail = (stderrTail + data).slice(-4096); },
			...(task.model === "default" ? {} : { model: tuning.model }),
			...(tuning.effort ? { effort: tuning.effort } : {}),
			...(tuning.settings ? { settings: tuning.settings } : {}),
			...(task.nativeSessionId ? { resume: task.nativeSessionId } : task.nativeForkFrom ? { resume: task.nativeForkFrom, forkSession: true } : {}),
			// Plan mode wins over full access, so ExitPlanMode still reaches the person; implementing then switches to full access.
			permissionMode: task.mode === "plan" ? "plan" : task.permissionMode === "full-access" ? "bypassPermissions" : task.permissionMode === "accept-edits" ? "acceptEdits" : "default",
			...(task.permissionMode === "full-access" ? { allowDangerouslySkipPermissions: true } : {}),
			...(task.mode === "chat" ? { tools: ["AskUserQuestion"] } : {}),
			includePartialMessages: true,
			// Options may carry a Markdown preview, which the answer panel shows under the chosen option.
			toolConfig: { askUserQuestion: { previewFormat: "markdown" } },
			onElicitation: (request, options) => task.mode === "chat" ? Promise.resolve({ action: "decline" as const }) : respondMcpElicitation(request, callbacks, options.signal),
			// Someone else's checkout (Factory's) loads only the person's own settings: a repository's .claude settings
			// and hooks, and its .mcp.json servers, would otherwise run with the person's credentials before any tool is asked for.
			settingSources: task.untrustedCheckout ? ["user"] : ["user", "project", "local"],
			// Enabled Agent Plugins Claude Code can load itself; their MCP servers come through mcpServers above instead.
			...(claudePluginRoots().length ? { plugins: claudePluginRoots().map(root => ({ type: "local" as const, path: root, skipMcpDiscovery: true })) } : {}),
			canUseTool: async (toolName, input) => {
				// The orchestration server asks for approval itself where a thread action needs it.
				if (orchestrationTool && toolName.startsWith(orchestrationTool)) return { behavior: "allow", updatedInput: input };
				// Claude Code asks for AskUserQuestion and ExitPlanMode even under bypassPermissions (they require user interaction), so full access still reaches here.
				if (toolName === "AskUserQuestion" && callbacks.onQuestion && Array.isArray(input.questions)) {
					const questions = claudeQuestions(input.questions);
					const answers = await callbacks.onQuestion(questions);
					if (this.controller.signal.aborted) return { behavior: "deny", message: "Task stopped." };
					if (!Object.keys(answers).length) return { behavior: "deny", message: "The user dismissed these questions. Continue without the answers, or ask again only if you cannot proceed." };
					return { behavior: "allow", updatedInput: { ...input, answers: Object.fromEntries(questions.map(question => [question.question, (answers[question.id] ?? []).join(", ")])) } };
				}
				// ExitPlanMode is the proposed plan: Implement allows it (and leaves plan mode), Revise denies it with the person's feedback.
				const plan = toolName === "ExitPlanMode" && typeof input.plan === "string" && input.plan.trim() ? input.plan.trim() : undefined;
				if (plan && callbacks.onPlan) {
					const review = await callbacks.onPlan(plan);
					if (this.controller.signal.aborted) return { behavior: "deny", message: "Task stopped." };
					if (review.decision === "accept") return { behavior: "allow", updatedInput: input, ...(task.permissionMode === "full-access" ? { updatedPermissions: [{ type: "setMode", mode: "bypassPermissions", destination: "session" }] } : {}) };
					return { behavior: "deny", message: review.feedback ? `The user wants changes before you implement this plan:\n\n${review.feedback}\n\nRevise the plan, then present it again with ExitPlanMode.` : "The user did not approve this plan. Stay in plan mode and wait for their instructions." };
				}
				if (task.mode === "chat") return { behavior: "deny", message: "Tools are unavailable in Chat mode." };
				const decision = await callbacks.onApproval(toolName, JSON.stringify(input, null, 2));
				return decision === "accept" ? { behavior: "allow", updatedInput: input } : { behavior: "deny", message: "The user declined this action." };
			},
		} });
		let completed = false; let nativeOutput = false;
		let messageId = "assistant";
		const streamed = new Set<string>();
		const todos = new Map<string, { steps: PlanStep[]; text: string }>();
		let sessionId = task.nativeSessionId;
		let compaction: { id: string; title: string } | undefined;
		let compactBoundary = false; let compactFailed = false; let compactFailure: string | undefined;
		const compactOutput: string[] = []; let compactCommandOutput: string | undefined;
		const compactEvents = new Set<string>();
		try {
   if (nativeAction) {
    const confirm = async (refresh = false) => { try { await confirmClaudeNativeAction(execution, nativeAction, signal, refresh); } catch (error) { throw new AgentInputRejectedError("Claude action was not submitted. " + (error instanceof Error ? error.message : "Check the native catalog."), { cause: error }); } };
    await confirm(); if (signal.aborted) throw new AgentInputRejectedError("Claude action cancelled before submission.");
    if (await callbacks.onApproval("Claude command · " + nativeAction.name, "Run this registered native action? Its skill or command can use native hooks and configured tools; tool approvals still apply.\n\n" + nativeAction.arguments) !== "accept") throw new AgentInputRejectedError("Claude action declined; your input was not submitted.");
    if (signal.aborted) throw new AgentInputRejectedError("Claude action cancelled before submission."); await confirm(true);
   }
			if (managedMcp.length) { try { await waitClaudeMcp(execution, managedMcp, signal); } catch (error) { throw new AgentInputRejectedError(error instanceof Error ? error.message : "MCP setup failed.", { cause: error }); } }
			if (gated) { promptAllowed = true; releasePrompt(); }
			const nativeAgents = new Set<string>();
			// After a result, awaited work finishing wakes Claude for one more answer; if it does not within a minute, the turn ends.
			let answered = false, grace: ReturnType<typeof setTimeout> | undefined;
			const unsubscribe = background?.onChange(() => { if (answered && !background.pending && !grace) grace = setTimeout(release, 60_000); });
			cleanup = () => { unsubscribe?.(); clearTimeout(grace); release(); };
			for await (const message of execution) {
				received = true;
				if (resuming && message.type === "result" && message.subtype !== "success" && message.errors.some(error => error.includes(conversationNotFound))) throw new ClaudeSessionMissingError(message.errors.join("\n"));
				if (message.type === "system" && message.subtype === "init") initialized = true;
				if (background && message.type === "system" && (message.subtype === "task_started" || message.subtype === "task_notification")) { if (message.subtype === "task_started") background.start(message.task_id); else background.finish(message.task_id); }
				const nativeAgent = claudeSubagent(message);
				if (nativeAgent && message.type === "system" && message.subtype === "task_started" && message.task_type === "local_agent") nativeAgents.add(nativeAgent.nativeAgent!.id);
				if (nativeAgent && nativeAgents.has(nativeAgent.nativeAgent!.id)) callbacks.onActivity?.(nativeAgent);
				const compactEvent = message.type === "system" && (message.subtype === "compact_boundary" || message.subtype === "status");
				if ((compactEvent || manualCompact || !!nativeAction) && "session_id" in message && sessionId && message.session_id !== sessionId) continue;
				if ("session_id" in message && message.session_id) {
					if (!sessionId || (message.type === "system" && message.subtype === "init")) sessionId = message.session_id;
					callbacks.onSession(message.session_id); savedSession = true;
				}
				if (manualCompact && message.type === "system" && message.subtype === "local_command_output") compactCommandOutput = message.content;
				if (nativeAction && !manualCompact && message.type === "system" && message.subtype === "local_command_output") { nativeOutput ||= !!message.content; callbacks.onActivity?.({ id: `command:${message.uuid}`, type: "tool", title: "Native command result", text: message.content, status: "completed" }); }
				if (compactEvent) {
					if (compactEvents.has(message.uuid)) continue;
					compactEvents.add(message.uuid);
					if (message.subtype === "status" && message.status === "compacting" && !compaction) {
						compaction = { id: `compaction:${message.uuid}`, title: "Context compaction" };
						callbacks.onActivity?.({ ...compaction, type: "compaction", text: "", status: "running" });
					}
					if (message.subtype === "status" && message.compact_result === "failed") {
						callbacks.onActivity?.({ ...(compaction ?? { id: `compaction:${message.uuid}`, title: "Context compaction" }), type: "compaction", text: message.compact_error ?? "Native compaction failed.", status: "failed" });
						compaction = undefined; compactFailed = true; compactFailure = message.compact_error;
					}
					if (message.subtype === "compact_boundary") {
						compactBoundary = true;
						const metadata = message.compact_metadata;
						const compactionInfo = Number.isSafeInteger(metadata.pre_tokens) && metadata.pre_tokens >= 0 ? { beforeTokens: metadata.pre_tokens, ...(Number.isSafeInteger(metadata.post_tokens) && metadata.post_tokens! >= 0 ? { afterTokens: metadata.post_tokens } : {}), ...(Number.isFinite(metadata.duration_ms) && metadata.duration_ms! >= 0 ? { durationMs: metadata.duration_ms } : {}) } : undefined;
						callbacks.onActivity?.({ id: compaction?.id ?? `compaction:${message.uuid}`, type: "compaction", title: message.compact_metadata.trigger === "auto" ? "Automatic context compaction" : "Context compaction", text: JSON.stringify(message.compact_metadata, null, 2), status: "completed", compaction: compactionInfo });
						compaction = undefined;
					}
				}
				if (message.type === "stream_event" && !message.parent_tool_use_id) {
					if (message.event.type === "message_start") messageId = message.event.message.id;
					// The final output count arrives with the message's end; the rest came with its start.
					if (message.event.type === "message_delta" && messageId) { const usage = claudeUsage(messageId, undefined, message.event.usage); if (usage) callbacks.onUsage?.(usage); }
					if (message.event.type === "content_block_delta" && message.event.delta.type === "text_delta") {
						nativeOutput ||= !!message.event.delta.text; streamed.add(messageId); if (manualCompact) compactOutput.push(message.event.delta.text); callbacks.onDelta(messageId, message.event.delta.text);
					}
					if (message.event.type === "content_block_delta" && message.event.delta.type === "thinking_delta") callbacks.onActivity?.({ id: `${messageId}:reasoning`, type: "reasoning", title: "Reasoning", text: message.event.delta.thinking, append: true });
				}
				// Every API response, the main agent's and its subagents', counts towards usage.
				if (message.type === "assistant") { const usage = claudeUsage(message.message.id, message.message.model, message.message.usage); if (usage) callbacks.onUsage?.(usage); }
				if (message.type === "assistant") for (const block of message.message.content) {
					if (block.type === "tool_use") callbacks.onActivity?.({ id: block.id, type: "tool", title: block.name, text: JSON.stringify(block.input, null, 2), status: "running" });
					if (block.type === "tool_use" && block.name === "TodoWrite" && !message.parent_tool_use_id) {
						const steps = parsePlanSteps((block.input as { todos?: unknown } | null)?.todos, "claude");
						if (steps) todos.set(block.id, { steps, text: JSON.stringify(block.input, null, 2) });
					}
					if (block.type === "thinking") callbacks.onActivity?.({ id: `${message.message.id}:reasoning`, type: "reasoning", title: "Reasoning", text: block.thinking, status: "completed" });
				}
				if (message.type === "user" && Array.isArray(message.message.content)) for (const block of message.message.content) {
					if (block.type === "tool_result") callbacks.onActivity?.({ id: block.tool_use_id, type: "tool", title: "Tool result", text: typeof block.content === "string" ? block.content : JSON.stringify(block.content, null, 2), status: block.is_error ? "failed" : "completed" });
					if (block.type === "tool_result" && !message.parent_tool_use_id) {
						const plan = todos.get(block.tool_use_id); todos.delete(block.tool_use_id);
						if (plan && !block.is_error) callbacks.onActivity?.({ id: "todo-plan", type: "plan", title: "Task progress", ...plan });
					}
				}
				if (message.type === "assistant" && !message.parent_tool_use_id && !streamed.has(message.message.id)) {
					for (const block of message.message.content) if (block.type === "text") { nativeOutput ||= !!block.text; if (manualCompact) compactOutput.push(block.text); callbacks.onDelta(message.message.id, block.text); }
				}
				if (message.type === "result") {
					if (message.subtype !== "success") throw new Error(message.errors.join("\n"));
					if (message.is_error) throw new Error(message.result);
					if (nativeAction && !manualCompact && !nativeOutput && message.result) callbacks.onActivity?.({ id: `command-result:${message.uuid}`, type: "tool", title: "Native command result", text: message.result, status: "completed" });
					if (manualCompact && compactFailed && !compactBoundary) throw new Error(compactFailure ?? "Native compaction failed.");
					if (manualCompact && !compactBoundary && !compactFailed) {
						callbacks.onActivity?.({ id: compaction?.id ?? `compaction-result:${message.uuid}`, type: "compaction", title: "Compaction result", text: message.result || compactCommandOutput || compactOutput.join("") || "The native command finished without confirming a compaction boundary.", status: "completed" });
						compaction = undefined;
					}
					completed = true; answered = true;
					if (!background?.pending) release();
				}
			}
			if (!completed) throw new Error("Claude stopped before completing the turn.");
		} catch (error) {
			if (resuming && !received && !(error instanceof ClaudeSessionMissingError) && [error instanceof Error ? error.message : "", stderrTail].some(value => value.includes(conversationNotFound))) throw new ClaudeSessionMissingError(conversationNotFound, { cause: error });
			// A new session is written only after init: a recovery whose CLI stopped before then left nothing to resume.
			if (recovering && !initialized && savedSession && !this.controller.signal.aborted) await callbacks.onSessionReset?.().catch(() => undefined);
			throw error;
		} finally {
			cleanup?.(); execution.close(); releasePrompt?.();
			if (compaction) callbacks.onActivity?.({ ...compaction, type: "compaction", title: "Compaction completion unconfirmed", text: "The native stream ended without confirming compaction completion.", status: "failed" });
		}
	}
	async cancel() { this.controller.abort(); }
}
