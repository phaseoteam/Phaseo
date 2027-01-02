// Purpose: Provider-doc compatibility checks for request parameters.
// Why: Reject documented model constraints without silently changing semantics.
// How: Keep existing advisory behavior except for explicit model contracts.

import type { Endpoint } from "@core/types";
import type { ProviderCandidate } from "./types";
import { isClaude56, isClaudeOpus55, claudeModelWithoutForcedToolChoice } from "@core/claudeModelCapabilities";
import { claudeRequestIssues } from "@core/claudeRequestValidation";
import { effectiveEffortFromMarkers } from "@core/claudePerMessageEffort";
import { decodeProtocol } from "@protocols/index";
import { dropVerbatimResponsesItems } from "@pipeline/execute/responsesItems";
import { forwardsOpenAIAllowedTools, resolveAllowedTools } from "@protocols/shared/text-normalizers";
import {
	GROK_5_BETA_REASONING_EFFORTS,
	isGrok5BetaModel,
	isGrok5BetaReasoningEffort,
} from "@core/grok5";
import { normalizeProviderId } from "@/lib/config/providerAliases";
import { err } from "./http";

type ValidationResult =
	| { ok: true; providers: ProviderCandidate[]; body: any }
	| { ok: false; response: Response };

export function validateProviderDocsCompliance(args: {
	endpoint: Endpoint;
	body: any;
	requestId: string;
	workspaceId: string;
	model: string;
	providers: ProviderCandidate[];
	requestedParams: string[];
}): ValidationResult {
	if (args.endpoint === "messages" && args.body?.mcp_servers != null && !isClaude56(args.model)) {
		return { ok: false, response: err("validation_error", {
			description: "MCP servers require a direct Claude Opus 5.6 or Sonnet 5.6 route.",
			request_id: args.requestId, workspace_id: args.workspaceId,
		}) };
	}
	const hasClaudeControls = args.endpoint === "messages" &&
		(args.body?.output_config?.task_budget != null || args.body?.thinking?.block_binding != null);
	if ((hasClaudeControls || isClaudeOpus55(args.model) || claudeModelWithoutForcedToolChoice(args.model)) && ["messages", "responses", "chat.completions"].includes(args.endpoint)) {
		const protocol = args.endpoint === "messages" ? "anthropic.messages" : args.endpoint === "responses" ? "openai.responses" : "openai.chat.completions";
		const ir = decodeProtocol(protocol, args.body);
		const failures = args.providers.map(provider => ({
			// Checked as the provider will receive it, without input items only OpenAI takes.
			provider, issues: claudeRequestIssues(dropVerbatimResponsesItems(ir, provider.providerId).ir, args.model, provider.providerId),
		}));
		const compatible = failures.filter(row => row.issues.length === 0);
		if (compatible.length) return { ok: true, providers: compatible.map(row => row.provider), body: args.body };
		if (failures.length) return { ok: false, response: err("validation_error", {
			description: failures[0].issues[0].message,
			details: failures.flatMap(row => row.issues.map(issue => ({ path: [issue.field], message: issue.message, keyword: "unsupported_model_option", params: { provider: row.provider.providerId } }))),
			request_id: args.requestId, workspace_id: args.workspaceId,
		}) };
	}
	const grok5Check = validateXAiGrok5Beta(args);
	if (grok5Check.ok === false) return grok5Check;
	args = { ...args, providers: grok5Check.providers };
	const reasoningCheck = excludeAlwaysReasoningProviders(args);
	if (reasoningCheck.ok === false) return reasoningCheck;
	args = { ...args, providers: reasoningCheck.providers };
	const allowedTools = unmatchedAllowedTools(args.endpoint, args.body);
	if (allowedTools.length > 0) {
		// Only OpenAI receives `allowed_tools` itself. Every other provider is sent just
		// the allowed tools, which cannot include one the request does not define.
		const providers = args.providers.filter(provider => forwardsOpenAIAllowedTools(provider.providerId));
		if (providers.length) return { ok: true, providers, body: args.body };
		const message = `tool_choice.allowed_tools lists ${allowedTools.map(name => `"${name}"`).join(", ")}, which ${allowedTools.length === 1 ? "is" : "are"} not in tools. List only tools the request defines.`;
		return { ok: false, response: err("validation_error", {
			description: message,
			details: [{ path: ["tool_choice"], message, keyword: "allowed_tools_not_defined", params: { tools: allowedTools } }],
			request_id: args.requestId, workspace_id: args.workspaceId,
		}) };
	}
	return { ok: true, providers: args.providers, body: args.body };
}

// Providers whose models always reason and have no way to turn it off. A request
// that disables reasoning skips them rather than being run with reasoning anyway.
// (Grok 5 beta has its own model-scoped check above.)
// lg: K-EXAONE forces enable_thinking on (https://docs.exaone.ai/en/docs/k-exaone-2.5).
// The SubQ executor also rejects these requests, for callers that reach it directly.
const ALWAYS_REASONING_PROVIDERS: Record<string, string> = {
	lg: "K-EXAONE always reasons and cannot turn reasoning off; choose reasoning effort low, high or max instead.",
	// subquadratic: Savant returns 400 for reasoning_effort none (https://docs.subq.ai/endpoints/chat-completions-api/).
	subquadratic: "SubQ Savant always reasons and cannot turn reasoning off; choose reasoning effort low, high or max instead.",
};

type Grok5BetaIssue = {
	param: string;
	value: unknown;
	message: string;
	path?: string[];
};

function unsupportedGrok5BetaServerToolType(tool: unknown): string | null {
	if (!tool || typeof tool !== "object" || Array.isArray(tool)) return null;
	const rawType = (tool as Record<string, unknown>).type;
	if (typeof rawType !== "string") return null;
	const type = rawType.trim().toLowerCase();
	if (!type) return null;
	if (type === "function" || type === "custom") return null;
	if (type.startsWith("phaseo:") || type.startsWith("gateway:")) return null;
	return type;
}

function isXAiGrok5BetaCandidate(
	provider: ProviderCandidate,
	model: string,
): boolean {
	const providerModelSlug = typeof provider.providerModelSlug === "string"
		? provider.providerModelSlug.trim()
		: "";
	const isXAi = normalizeProviderId(provider.providerId) === "spacex-ai";
	return isXAi && (isGrok5BetaModel(providerModelSlug) || (!providerModelSlug && isGrok5BetaModel(model)));
}

/**
 * Grok 5 beta accepts only low/medium/high/max reasoning and a single choice.
 * Reject unsupported switches instead of letting normalization clamp or drop them.
 */
function validateXAiGrok5Beta(args: {
	endpoint: Endpoint;
	body: any;
	requestId: string;
	workspaceId: string;
	model: string;
	providers: ProviderCandidate[];
}): { ok: true; providers: ProviderCandidate[] } | { ok: false; response: Response } {
	if (!["messages", "responses", "chat.completions"].includes(args.endpoint)) {
		return { ok: true, providers: args.providers };
	}
	const grok5Providers = args.providers.filter((provider) => isXAiGrok5BetaCandidate(provider, args.model));
	if (grok5Providers.length === 0) return { ok: true, providers: args.providers };

	const protocol = args.endpoint === "messages"
		? "anthropic.messages"
		: args.endpoint === "responses"
			? "openai.responses"
			: "openai.chat.completions";
	const ir = decodeProtocol(protocol, args.body);
	const issues: Grok5BetaIssue[] = [];
	const reasoning = ir.reasoning;
	const markerEffort = effectiveEffortFromMarkers(ir.messages ?? []);
	const effectiveEffort = markerEffort ?? reasoning?.effort;
	if (reasoning?.enabled === false) {
		issues.push({
			param: "reasoning.enabled",
			value: false,
			message: `Grok 5 beta cannot disable reasoning. Supported reasoning efforts: ${GROK_5_BETA_REASONING_EFFORTS.join(", ")}.`,
		});
	} else if (effectiveEffort != null && !isGrok5BetaReasoningEffort(effectiveEffort)) {
		issues.push({
			param: markerEffort ? "messages.output_config.effort" : "reasoning.effort",
			path: markerEffort ? ["messages"] : ["reasoning", "effort"],
			value: effectiveEffort,
			message: `Grok 5 beta does not support reasoning effort "${effectiveEffort}". Supported reasoning efforts: ${GROK_5_BETA_REASONING_EFFORTS.join(", ")}.`,
		});
	}
	const n = args.body?.n;
	if (typeof n === "number" && n > 1) {
		issues.push({
			param: "n",
			value: n,
			message: "Grok 5 beta supports only one choice; n must be 1.",
		});
	}
	const tools = Array.isArray(args.body?.tools) ? args.body.tools : [];
	for (let index = 0; index < tools.length; index += 1) {
		const toolType = unsupportedGrok5BetaServerToolType(tools[index]);
		if (!toolType) continue;
		issues.push({
			param: `tools[${index}].type`,
			path: ["tools", String(index), "type"],
			value: toolType,
			message: `Grok 5 beta does not support server-side tool "${toolType}" in this initial release. Use function tools or Phaseo gateway tools instead.`,
		});
	}
	const webSearchOptions = args.body?.web_search_options ?? args.body?.webSearchOptions;
	if (webSearchOptions != null) {
		issues.push({
			param: "web_search_options",
			value: webSearchOptions,
			message: "Grok 5 beta does not support provider-native web_search_options in this initial release. Use a Phaseo gateway search tool or function tools instead.",
		});
	}
	if (issues.length === 0) return { ok: true, providers: args.providers };

	const compatible = args.providers.filter((provider) => !grok5Providers.includes(provider));
	if (compatible.length > 0) return { ok: true, providers: compatible };
	return {
		ok: false,
		response: err("validation_error", {
			description: issues[0].message,
			details: issues.map((issue) => ({
				path: issue.path ?? issue.param.split("."),
				message: issue.message,
				keyword: "unsupported_model_option",
				params: {
					provider: grok5Providers[0].providerId,
					param: issue.param,
					value: issue.value,
				},
			})),
			request_id: args.requestId,
			workspace_id: args.workspaceId,
		}),
	};
}

function excludeAlwaysReasoningProviders(args: {
	endpoint: Endpoint;
	body: any;
	requestId: string;
	workspaceId: string;
	providers: ProviderCandidate[];
}): { ok: true; providers: ProviderCandidate[] } | { ok: false; response: Response } {
	if (!["messages", "responses", "chat.completions"].includes(args.endpoint)) return { ok: true, providers: args.providers };
	if (!args.providers.some(provider => provider.providerId in ALWAYS_REASONING_PROVIDERS)) return { ok: true, providers: args.providers };
	const protocol = args.endpoint === "messages" ? "anthropic.messages" : args.endpoint === "responses" ? "openai.responses" : "openai.chat.completions";
	const ir = decodeProtocol(protocol, args.body);
	if (ir.reasoning?.enabled !== false && ir.reasoning?.effort !== "none") return { ok: true, providers: args.providers };
	const providers = args.providers.filter(provider => !(provider.providerId in ALWAYS_REASONING_PROVIDERS));
	if (providers.length) return { ok: true, providers };
	const excluded = args.providers.map(provider => provider.providerId);
	const message = ALWAYS_REASONING_PROVIDERS[excluded[0]];
	return { ok: false, response: err("validation_error", {
		description: message,
		details: excluded.map(provider => ({ path: ["reasoning"], message: ALWAYS_REASONING_PROVIDERS[provider], keyword: "unsupported_model_option", params: { provider } })),
		request_id: args.requestId, workspace_id: args.workspaceId,
	}) };
}

/** `allowed_tools` entries that name no tool in the request's `tools`. */
function unmatchedAllowedTools(endpoint: Endpoint, body: any): string[] {
	if (endpoint !== "chat.completions" && endpoint !== "responses") return [];
	if (body?.tool_choice?.type !== "allowed_tools") return [];
	const ir = decodeProtocol(endpoint === "responses" ? "openai.responses" : "openai.chat.completions", body);
	return resolveAllowedTools(body.tool_choice, ir.tools)?.unmatched ?? [];
}
