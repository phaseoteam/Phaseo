import type { IRChatRequest } from "./ir";
import { isClaude56, isClaudeOpus55, claudeModelWithoutForcedToolChoice } from "./claudeModelCapabilities";

export type ClaudeRequestIssue = { field: string; message: string };

// These constraints are model contracts, independent of the incoming wire format.
export function claudeRequestIssues(ir: IRChatRequest, model: string, providerId?: string): ClaudeRequestIssue[] {
	const modern = isClaude56(model);
	if (!modern && (ir.anthropicTaskBudget || ir.anthropicBlockBinding)) {
		const budget = Boolean(ir.anthropicTaskBudget);
		return [{
			field: budget ? "output_config.task_budget" : "thinking.block_binding",
			message: "Phaseo supports task budgets and thinking block binding on Claude Opus 5.6 and Sonnet 5.6 routes only.",
		}];
	}
	if (!modern && !isClaudeOpus55(model)) {
		// Sonnet 5.5 and Fable and Mythos 5.1 and 5.2 share only the forced tool choice rule.
		const label = claudeModelWithoutForcedToolChoice(model);
		return label && forcesToolChoice(ir)
			? [{ field: "tool_choice", message: `${label}: forced tool choice is not supported; use auto or none.` }]
			: [];
	}
	const issues: ClaudeRequestIssue[] = [];
	const add = (field: string, message: string) => issues.push({ field, message: `${claudeModelWithoutForcedToolChoice(model)}: ${message}` });
	// The Messages API accepts temperature=1 and top_p in [0.99, 1] for
	// backwards compatibility. Adaptive conversion omits these no-op defaults.
	// https://platform.claude.com/docs/en/api/messages/create
	if (modern && ir.temperature !== undefined) add("temperature", "omit temperature.");
	else if (ir.temperature !== undefined && ir.temperature !== 1) {
		add("temperature", "omit temperature or use its supported default of 1.");
	}
	if (modern && ir.topP !== undefined) add("top_p", "omit top_p.");
	else if (ir.topP !== undefined && !(ir.topP >= 0.99 && ir.topP <= 1)) {
		add("top_p", "omit top_p or use a supported default value between 0.99 and 1.");
	}
	if (ir.topK !== undefined) add("top_k", "omit top_k; it is not supported.");
	if (ir.reasoning?.enabled === false || ir.reasoning?.effort === "none") {
		add("thinking", "thinking cannot be disabled; choose a supported reasoning effort instead.");
	}
	if (ir.reasoning?.maxTokens !== undefined) {
		add("thinking", "thinking token budgets are not supported; choose a reasoning effort instead.");
	}
	if (forcesToolChoice(ir)) {
		add("tool_choice", "forced tool choice is not supported; use auto or none.");
	}
	if (ir.messages.at(-1)?.role === "assistant") {
		add("messages", "assistant prefill is not supported; end the conversation with a user message or tool result.");
	}
	if (modern) {
		const direct = providerId === "anthropic" || providerId === "anthropic-us";
		const nativeControls = direct || providerId === "anthropic-aws" || providerId === "anthropic-aws-us" ||
			providerId === "google-vertex" || providerId === "google-vertex-eu" || providerId === "google-vertex-us" || providerId === "azure";
		if (ir.anthropicTaskBudget && (!nativeControls || (providerId === "azure" && model.toLowerCase().includes("opus")))) {
			add("output_config", "task budgets require a supported Claude Messages provider.");
		}
		const nativeMessages = nativeControls || providerId === "amazon-bedrock";
		if (!nativeMessages && (ir.anthropicBlockBinding || ir.anthropicThinkingDisplay === "titles")) {
			add("thinking", "thinking binding controls and titles require a native Claude Messages provider.");
		}
		const inlineDefinitions = direct || providerId === "anthropic-aws" || providerId === "anthropic-aws-us" || providerId === "azure";
		if (!inlineDefinitions && ir.messages.some(m => m.role === "system" && m.content.some(part => part.type === "provider_block" &&
			(part.block.type === "tool_addition" || part.block.type === "tool_removal") &&
			(!nativeMessages || part.block.tool?.type !== "tool_reference")))) {
			add("messages", "this provider cannot apply the requested inline tool change.");
		}
		if (ir.anthropicMcpServers && !direct) {
			add("mcp_servers", "MCP servers require the direct Claude API.");
		}
		const serverNames = new Set(ir.anthropicMcpServers?.map(server => server.name));
		for (const tool of ir.tools ?? []) {
			if (tool.type === "mcp_toolset" && !serverNames.has(tool.raw?.mcp_server_name)) {
				add("tools", "each MCP toolset must reference a declared MCP server.");
			}
			if (/^computer_\d+$/.test(tool.type ?? "")) {
				add("tools", "replace the legacy computer tool with computer_toolset_20260801 and update the client tool loop.");
			}
			if (tool.type?.startsWith("text_editor_") &&
				(tool.type !== "text_editor_20250728" || tool.name !== "str_replace_based_edit_tool")) {
				add("tools", "use text_editor_20250728 named str_replace_based_edit_tool.");
			}
			if (tool.type === "advisor_20260301" && typeof tool.raw?.model === "string") {
				const advisor = tool.raw.model;
				const self = model.toLowerCase().includes("sonnet") && advisor === "claude-sonnet-5-6";
				if (!self && !/^claude-(?:(?:mythos|fable)-5(?:-[12])?|opus-5(?:-[56])?)$/.test(advisor)) {
					add("tools", "choose a supported Claude 5 advisor for this model.");
				}
			}
		}
	}
	if (modern && ir.maxTokens !== undefined && ir.maxTokens > 128000) {
		add("max_tokens", "the maximum output is 128000 tokens.");
	}
	if (modern && (ir.serviceTier === "fast" || ir.serviceTier === "priority") &&
		(providerId !== "google-vertex" || !model.toLowerCase().includes("claude-opus-"))) {
		add("service_tier", "Claude 5.6 Fast mode requires Opus on global Google Vertex.");
	}
	if (!modern && providerId === "amazon-bedrock") {
		if ((ir.responseFormat && ir.responseFormat.type !== "text") || ir.rawRequest?.structured_outputs === true) {
			add("response_format", "structured outputs are not supported on Bedrock.");
		}
		if (ir.tools?.some(tool => tool.strict === true || tool.raw?.strict === true)) {
			add("tools", "strict tool use is not supported on Bedrock.");
		}
	}
	return issues;
}

function forcesToolChoice(ir: IRChatRequest): boolean {
	return ir.toolChoice === "required" || Boolean(ir.toolChoice && typeof ir.toolChoice === "object");
}

export function assertClaudeRequestSupported(ir: IRChatRequest, model: string, providerId?: string): void {
	const issue = claudeRequestIssues(ir, model, providerId)[0];
	if (issue) throw new Error(`${issue.field}: ${issue.message}`);
}
