// Phaseo Chat with the person's connections (Settings > Connections on the web). The gateway runs their tools itself,
// on the Responses API: a tool its server doesn't mark read-only is handed back unrun (the reply ends with the
// `function_call`), the person approves or denies it here, and the next request carries an `mcp_approval_response`.
// That exchange happens inside one model step, so the agent loop only ever sees the reply's text and the calls to its
// own tools: a handed-back connection call is an approval request, never an unknown local tool.
import { AgentStreamError } from "@phaseo/agent-sdk";
import type { AgentMessage, AgentModelRequest, AgentModelResponse, AgentToolCall } from "@phaseo/agent-sdk";
import {
	applyAlwaysAllow, buildMcpConnectionTools, buildMcpContinuationInput, describeMcpToolCall, parseMcpToolName, replaceMcpTools, usableHandles,
	type ChatConnection, type ChatMcpSettings, type McpApprovalDecision, type McpReplyRound, type McpToolCallLike,
} from "@phaseo/app-kit/mcp-connections";
import type { AgentActivity, ApprovalDecision } from "../shared/workspace";

/** Approval exchanges one model step may go through, as on the web. */
export const maxApprovalRounds = 8;

/** The connections one turn uses, and how it reaches the person. */
export type ConnectionsTurn = {
	/** Ticked handles that still name a usable connection. */
	handles: string[];
	connections: ChatConnection[];
	/** The chat's saved choice; "Always allow" adds to it. */
	settings: ChatMcpSettings | undefined;
	saveSettings?: (settings: ChatMcpSettings) => void;
	onApproval: (title: string, details: string, choices?: { always?: string }, options?: { ask?: boolean }) => Promise<ApprovalDecision>;
	onActivity?: (activity: AgentActivity) => void;
};

/** The handles a chat's turn may use: its saved choice, kept to connections that still work, or none. */
export function turnHandles(settings: ChatMcpSettings | undefined, connections: ChatConnection[]) {
	return usableHandles(settings, connections);
}

const record = (value: unknown): Record<string, unknown> => value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};

/** The loop's history as Responses input items. */
export function responsesInput(messages: AgentMessage[]): unknown[] {
	return messages.flatMap((message): unknown[] => {
		if (message.role === "system") return [{ role: "system", content: message.content }];
		if (message.role === "user") return [{ role: "user", content: typeof message.content === "string" ? message.content : message.content.map(part => part.type === "text" ? { type: "input_text", text: part.text } : { type: "input_image", image_url: part.image_url.url }) }];
		if (message.role === "tool") return [{ type: "function_call_output", call_id: message.toolCallId, output: message.content }];
		return [
			...message.content.trim() ? [{ role: "assistant", content: message.content }] : [],
			...(message.toolCalls ?? []).map(call => ({ type: "function_call", call_id: call.id, name: call.name, arguments: JSON.stringify(call.input ?? {}) })),
		];
	});
}

/** The loop's own tools in the Responses shape. */
export function responsesFunctionTools(tools: AgentModelRequest["tools"]) {
	return tools.map(tool => ({ type: "function", name: tool.id, description: tool.description, parameters: tool.parameters }));
}

/** A Responses output item, as far as Chat reads it. */
export type ResponsesItem = { type: string; id?: string; call_id?: string; name?: string; arguments?: string; output?: unknown; status?: string };

const errorText = (value: unknown): string | undefined => typeof value === "string" && value.trim() ? value : value && typeof value === "object" ? errorText(record(value).message) ?? errorText(record(value).error) : undefined;

/** Reads one streamed Responses reply: its text as it arrives, its output items and usage. A stream that sends nothing for idleMs is abandoned. */
export async function readResponsesStream(response: Response, onText: (text: string) => void, idleMs?: number): Promise<{ text: string; items: ResponsesItem[]; usage?: Record<string, unknown> }> {
	if (!response.body) throw new Error("The provider returned no response stream.");
	const reader = response.body.getReader(), decoder = new TextDecoder("utf-8", { fatal: true });
	const items = new Map<number, ResponsesItem>();
	let buffer = "", text = "", finished = false, usage: Record<string, unknown> | undefined;
	const consume = (block: string) => {
		const data = block.split(/\r?\n/).filter(line => line.startsWith("data:")).map(line => line.slice(5).trimStart()).join("\n");
		if (!data || data === "[DONE]") return;
		const event = JSON.parse(data) as Record<string, unknown>;
		const type = String(event.type ?? "");
		if (type === "error" || type === "response.failed") throw new AgentStreamError(errorText(event.error) ?? errorText(record(event.response).error) ?? "The model provider reported an error partway through the response.", { code: "stream_error", retryable: true });
		if (type === "response.output_text.delta" && typeof event.delta === "string") { text += event.delta; onText(event.delta); return; }
		if (type === "response.output_item.done" && event.item && typeof event.item === "object") {
			const index = typeof event.output_index === "number" ? event.output_index : items.size;
			items.set(index, event.item as ResponsesItem);
			return;
		}
		if (type === "response.completed" || type === "response.incomplete") {
			const final = record(event.response);
			if (type === "response.incomplete" && record(final.incomplete_details).reason === "max_output_tokens") throw new AgentStreamError("The answer reached the model's output limit before it finished.", { code: "max_output_tokens", retryable: false });
			if (final.usage && typeof final.usage === "object") usage = final.usage as Record<string, unknown>;
			// Items the stream didn't announce one by one (a turn the gateway ran whole) come from the final output.
			const output = Array.isArray(final.output) ? final.output as ResponsesItem[] : [];
			const seen = new Set([...items.values()].map(item => item.call_id ?? item.id));
			output.forEach((item, index) => { if (item && typeof item === "object" && !seen.has(item.call_id ?? item.id)) items.set(items.size + index + 1000, item); });
			finished = true;
		}
	};
	let stalled = false, timer: ReturnType<typeof setTimeout> | undefined;
	const arm = () => { if (!idleMs) return; clearTimeout(timer); timer = setTimeout(() => { stalled = true; void reader.cancel().catch(() => {}); }, idleMs); };
	try {
		arm();
		while (true) {
			const { done, value } = await reader.read().catch((error: unknown) => { throw error instanceof TypeError ? new AgentStreamError("The connection to the model provider dropped before the response finished.", { code: "stream_dropped", retryable: true, cause: error }) : error; }); arm();
			if (stalled) throw new AgentStreamError(`The model sent nothing for ${Math.round(idleMs! / 1000)} seconds.`, { code: "stream_idle", retryable: true });
			buffer += done ? decoder.decode() : decoder.decode(value, { stream: true });
			if (buffer.length > 8 * 1024 * 1024) throw new Error("The provider stream exceeded the packet size limit.");
			let match: RegExpExecArray | null;
			while ((match = /\r?\n\r?\n/.exec(buffer))) { consume(buffer.slice(0, match.index)); buffer = buffer.slice(match.index + match[0].length); }
			if (done) { if (buffer.trim()) consume(buffer); break; }
		}
		if (!finished) throw new AgentStreamError("The model's response ended before it finished.", { code: "stream_truncated", retryable: true });
		return { text, usage, items: [...items.entries()].sort(([a], [b]) => a - b).map(([, item]) => item) };
	} finally { clearTimeout(timer); await reader.cancel().catch(() => {}); reader.releaseLock(); }
}

const hasOutput = (call: { output?: unknown }) => call.output !== undefined && call.output !== null && call.output !== "";
const pretty = (value: unknown) => {
	if (typeof value === "string") { try { return JSON.stringify(JSON.parse(value), null, 2); } catch { return value; } }
	try { return JSON.stringify(value, null, 2) ?? ""; } catch { return String(value); }
};
const stateText: Record<string, string> = { running: "Running", waiting: "Waiting for approval", failed: "Failed", declined: "Denied", not_run: "Not run" };

/** A connection call as a tool row: "Linear: Create issue", a short detail first, then its arguments and result. */
export function connectionActivity(call: McpToolCallLike, connections: ChatConnection[], options: { waiting?: boolean } = {}): AgentActivity | undefined {
	const described = describeMcpToolCall(call, connections, options);
	if (!described) return undefined;
	const first = described.state === "completed" ? described.headline ?? "Done" : stateText[described.state];
	const sections = [first, `Arguments\n${pretty(call.inputText || "{}")}`, ...hasOutput(call) ? [`Result\n${pretty(described.result)}`] : []];
	return {
		id: call.id, type: "tool", title: `${described.serviceName}: ${described.toolLabel}`, text: sections.join("\n\n"),
		status: described.state === "running" || described.state === "waiting" ? "running" : described.state === "failed" ? "failed" : "completed",
		...described.serverUrl ? { serviceUrl: described.serverUrl } : {},
	};
}

function localCall(item: ResponsesItem): AgentToolCall {
	const id = String(item.call_id ?? item.id ?? ""), name = String(item.name ?? "");
	// Arguments the model got wrong go back to it as an error on that call, as on Chat Completions.
	try {
		const input = JSON.parse(item.arguments || "{}") as unknown;
		if (!input || typeof input !== "object" || Array.isArray(input)) return { id, name, input: {}, inputError: "the arguments must be a JSON object" };
		return { id, name, input: input as Record<string, unknown> };
	} catch (error) { return { id, name, input: {}, inputError: error instanceof Error ? error.message : "invalid JSON" }; }
}

function addUsage(total: Record<string, unknown> | undefined, next: Record<string, unknown> | undefined) {
	if (!next) return total;
	if (!total) return { ...next };
	const sum: Record<string, unknown> = { ...total };
	for (const [key, value] of Object.entries(next)) if (typeof value === "number" && typeof sum[key] === "number") sum[key] = (sum[key] as number) + value; else if (sum[key] === undefined) sum[key] = value;
	return sum;
}

/**
 * One model step on the Responses API with the chat's connections. Calls the gateway ran come back with their results
 * and become tool rows; calls it handed back wait for the person, then the answer goes back and the reply carries on,
 * up to maxApprovalRounds times. Calls to the loop's own tools are returned for the loop to run.
 */
export async function generateWithConnections(args: {
	request: AgentModelRequest; turn: ConnectionsTurn; url: string; headers: Record<string, string>; body: Record<string, unknown>;
	fetcher: typeof fetch; signal: AbortSignal; onText: (delta: string) => void; idleMs?: number; httpError: (response: Response) => Promise<Error>;
}): Promise<AgentModelResponse> {
	const { request, turn } = args;
	const local = new Set(request.tools.map(tool => tool.id));
	const isConnectionCall = (name: string | undefined) => !!name && !local.has(name) && parseMcpToolName(name, turn.handles) !== null;
	const input = responsesInput(request.messages);
	let settings = turn.settings;
	const rounds: McpReplyRound[] = [], calls = new Map<string, McpToolCallLike>(), decisions = new Map<string, McpApprovalDecision>(), seen = new Set<string>();
	let body: Record<string, unknown> = {
		...args.body, input, stream: true,
		...request.instructions ? { instructions: request.instructions } : {},
		tools: [...responsesFunctionTools(request.tools), ...buildMcpConnectionTools(turn.handles, settings)],
	};
	let text = "", usage: Record<string, unknown> | undefined;
	const show = (call: McpToolCallLike, options?: { waiting?: boolean }) => { const activity = connectionActivity(call, turn.connections, options); if (activity) turn.onActivity?.(activity); };
	for (let round = 0; ; round++) {
		const response = await args.fetcher(args.url, { method: "POST", signal: args.signal, redirect: "error", headers: args.headers, body: JSON.stringify(body) });
		if (!response.ok) throw await args.httpError(response);
		// Each round's text follows the last one's, as one answer.
		let started = false;
		const read = await readResponsesStream(response, delta => {
			if (!started && text) { text += "\n\n"; args.onText("\n\n"); }
			started = true; text += delta; args.onText(delta);
		}, args.idleMs);
		usage = addUsage(usage, read.usage);
		const functionCalls = read.items.filter(item => item.type === "function_call");
		const roundIds: string[] = [];
		for (const item of functionCalls.filter(item => isConnectionCall(item.name))) {
			const id = String(item.call_id ?? item.id ?? "");
			if (!id) continue;
			const call: McpToolCallLike = { id, name: String(item.name), inputText: item.arguments ?? "", ...hasOutput(item) ? { output: item.output } : {}, ...item.status === "failed" ? { status: "failed" } : {} };
			calls.set(id, { ...calls.get(id), ...call });
			if (!seen.has(id)) { seen.add(id); roundIds.push(id); }
			if (hasOutput(call)) show(calls.get(id)!);
		}
		rounds.push({ text: read.text, callIds: roundIds });
		const localCalls = functionCalls.filter(item => !isConnectionCall(item.name) && !hasOutput(item));
		const waiting = [...calls.values()].filter(call => !hasOutput(call) && call.status !== "failed" && !decisions.has(call.id));
		// A turn that also calls the loop's own tools ends here: those run first, and the waiting calls aren't run.
		if (!waiting.length || localCalls.length || round >= maxApprovalRounds) {
			for (const call of waiting) show(call);
			return { message: { role: "assistant", content: text, ...localCalls.length ? { toolCalls: localCalls.map(localCall) } : {} }, ...usage ? { usage } : {} };
		}
		const answers: McpApprovalDecision[] = [];
		for (const call of waiting) {
			args.signal.throwIfAborted();
			show(call, { waiting: true });
			const described = describeMcpToolCall(call, turn.connections);
			const title = described ? `Run ${described.toolLabel} in ${described.serviceName}?` : `Run ${call.name}?`;
			const details = `${described ? `This tool can change data in ${described.serviceName}. Check the details first.\n\n` : ""}${pretty(call.inputText || "{}")}`;
			const decision = await turn.onApproval(title, details, { always: "Always allow this tool in this chat" }, { ask: true });
			const answer = { callId: call.id, approve: decision === "accept" || decision === "always", always: decision === "always" };
			answers.push(answer); decisions.set(call.id, answer);
			if (answer.approve) turn.onActivity?.({ ...connectionActivity(call, turn.connections)!, status: "running", text: `Running\n\nArguments\n${pretty(call.inputText || "{}")}` });
			else show({ ...call, output: JSON.stringify({ status: "error", error: "mcp_approval_denied" }) });
		}
		args.signal.throwIfAborted();
		const next = applyAlwaysAllow(settings, waiting, answers, turn.handles);
		if (next && next !== settings) { settings = next; turn.saveSettings?.(next); }
		body = { ...body, input: buildMcpContinuationInput(input, rounds, calls, decisions), tools: replaceMcpTools(body.tools, buildMcpConnectionTools(turn.handles, settings)) };
	}
}
