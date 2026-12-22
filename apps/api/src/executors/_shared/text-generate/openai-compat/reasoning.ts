// Purpose: Shared OpenAI-compatible text adapter and transformations.
// Why: Consolidates OpenAI-style quirks across many providers.
// How: Maps IR to OpenAI formats and normalizes streaming events.

import type { IRChatRequest } from "@core/ir";
import { normalizeProviderId } from "@/lib/config/providerAliases";
import { isMandatoryThinkingGlm, mandatoryThinkingGlmEffort } from "./providers/z-ai/glm-reasoning";

/**
 * Configuration for provider-specific reasoning parameter mapping
 *
 * @property mode - How reasoning is configured: "effort" (OpenAI) or "enabled" (boolean-based)
 * @property field - The field name in the request (e.g., "reasoning", "thinking", "thinkingBudget")
 * @property format - How the value is formatted: "type", "enabled", or "tokens"
 * @property effortKey - Key for effort level (e.g., "effort" for OpenAI)
 * @property summaryKey - Key for summary configuration
 * @property maxTokensKey - Key for max tokens (e.g., "budget_tokens" for Anthropic, "tokens" for Google)
 */
type ReasoningConfig = {
	mode?: "effort" | "enabled";
	field?: string;
	format?: "type" | "enabled" | "tokens";
	effortKey?: string;
	summaryKey?: string;
	maxTokensKey?: string;
};

/**
 * Resolve provider-specific reasoning configuration
 *
 * Providers have different parameter formats for enabling reasoning/thinking:
 * - OpenAI: reasoning.effort (low/medium/high)
 * - Xiaomi: chat_template_kwargs.enable_thinking (handled via quirks)
 * - DeepSeek: thinking.type (enabled/disabled)
 *
 * Note: Google is no longer in this list as it uses native implementation
 */
function resolveReasoningConfig(providerId?: string): ReasoningConfig | null {
	if (providerId === "openai" || providerId === "openai-eu" || providerId === "ovhcloud") {
		return { mode: "effort", field: "reasoning" };
	}
	if (providerId === "io-net") {
		// io.net documents reasoning: { effort: "none" | "low" | "medium" | "high" }.
		// https://io.net/docs/guides/intelligence/reasoning-for-chat-completions
		return { mode: "effort", field: "reasoning" };
	}
	if (providerId === "morph") {
		// Morph's fast-model API documents reasoning: { effort: "low" | "medium" | "high" }.
		return { mode: "effort", field: "reasoning" };
	}
	// Xiaomi uses a special format: chat_template_kwargs.enable_thinking
	// This is handled entirely in the Xiaomi provider quirks (providers/xiaomi/quirks.ts)
	// Do not add a config here - the quirk has full control

	// Note: Google is no longer OpenAI-compatible - it uses native implementation
	// Thinking mode is handled in the Google executor via generationConfig.thinkingBudget

	if (providerId === "deepseek" || providerId === "wafer" || providerId === "atlascloud") {
		// DeepSeek uses thinking: {type: "enabled"} for thinking mode
		// https://api-docs.deepseek.com/guides/thinking_mode
		// Wafer's first-party model quick starts document the same shape.
		// Atlas Cloud's chat API takes a `thinking` object and unifies `thinking.type` with
		// its other reasoning flags (https://www.atlascloud.ai/docs/llm-protocols).
		return { mode: "enabled", field: "thinking", format: "type" };
	}

	return null;
}

/** SubQ Savant's effort for a request that keeps reasoning on: low, high or max. */
export function subquadraticReasoningEffort(reasoning: IRChatRequest["reasoning"]): "low" | "high" | "max" | undefined {
	switch (reasoning?.effort) {
		case "instant": case "minimal": case "low": return "low";
		case "medium": case "high": return "high";
		case "xhigh": case "max": return "max";
		default: return undefined;
	}
}

export function applyReasoningParams(args: {
	ir: IRChatRequest;
	request: any;
	providerId?: string;
	providerModelSlug?: string | null;
}): void {
	const reasoning = args.ir.reasoning;
	if (!reasoning) return;
	if (args.providerId === "wafer" || args.providerId === "wafer-zdr" || args.providerId === "wafer-us") {
		// Chat Completions accepts none, low, medium, high, xhigh or max; anything else,
		// minimal included, is a 400 (https://docs.wafer.ai/serverless/models).
		const requested = typeof reasoning.effort === "string" ? reasoning.effort : undefined;
		const effort = requested === "minimal" || requested === "instant" ? "low" : requested;
		if (effort && effort !== "none") {
			args.request.reasoning_effort = effort;
		} else if (reasoning.enabled !== undefined || effort === "none") {
			args.request.thinking = {
				type: reasoning.enabled === false || effort === "none" ? "disabled" : "enabled",
			};
		}
		return;
	}
	if (String(args.providerId ?? "").startsWith("nebius-token-factory")) {
		const effort = typeof reasoning.effort === "string"
			? reasoning.effort
			: reasoning.enabled === false
				? "none"
				: reasoning.enabled === true
					? "medium"
					: undefined;
		if (effort !== undefined) {
			if ("input" in args.request) args.request.reasoning = { effort };
			else args.request.reasoning_effort = effort;
		}
		return;
	}

	if (args.providerId === "mistral" || args.providerId === "mistral-eu" || args.providerId === "mistral-zdr") {
		const effort = typeof reasoning.effort === "string"
			? reasoning.effort
			: reasoning.enabled === false
				? "none"
				: reasoning.enabled === true
					? "medium"
					: undefined;
		if (effort !== undefined) args.request.reasoning_effort = effort;
		return;
	}
	if (args.providerId === "doubleword") {
		const effort = typeof reasoning.effort === "string"
			? reasoning.effort
			: reasoning.enabled === false
				? "none"
				: reasoning.enabled === true
					? "medium"
					: undefined;
		if (effort !== undefined) {
			if ("input" in args.request) args.request.reasoning = { effort };
			else args.request.reasoning_effort = effort;
		}
		return;
	}
	if (args.providerId === "particle-ai") {
		// Particle takes reasoning_effort none, minimal, low, medium, high, xhigh, max
		// (and ultra); omitting it means high (https://docs.particle.ai/reasoning).
		// An explicit enabled: false wins over any effort, so a disable request never bills reasoning.
		const effort = reasoning.enabled === false
			? "none"
			: typeof reasoning.effort === "string"
				? reasoning.effort
				: reasoning.enabled === true ? "high" : undefined;
		if (effort !== undefined) args.request.reasoning_effort = effort;
		return;
	}
	if (args.providerId === "tencent-cloud" && /^(?:tencent\/)?hy\d/i.test(String(args.providerModelSlug ?? args.ir.model ?? ""))) {
		// TokenHub's Hy models (hy3, hy4, hy4-preview) take reasoning_effort low or high
		// (default high) and thinking: { type: "disabled" } to turn thinking off.
		// https://intl.cloud.tencent.com/document/product/1300/80695
		const rawEffort = typeof reasoning.effort === "string" ? reasoning.effort : undefined;
		if (reasoning.enabled === false || rawEffort === "none") {
			args.request.thinking = { type: "disabled" };
			return;
		}
		const effort = rawEffort === "minimal" || rawEffort === "low"
			? "low"
			: rawEffort !== undefined || reasoning.enabled === true
				? "high"
				: undefined;
		if (effort !== undefined) args.request.reasoning_effort = effort;
		return;
	}
	if (args.providerId === "thinking-machines") {
		const effort = typeof reasoning.effort === "string"
			? reasoning.effort
			: reasoning.enabled === false ? "none" : reasoning.enabled === true ? "high" : undefined;
		if (effort !== undefined) args.request.reasoning_effort = effort;
		return;
	}
	if (args.providerId === "lg") {
		// K-EXAONE always thinks (enable_thinking is forced on) and takes reasoning_effort
		// low, high or max, defaulting to max (https://docs.exaone.ai/en/docs/k-exaone-2.5).
		// Requests that turn reasoning off never reach here: providerDocsValidation skips
		// this provider for them. Budgets have no upstream field.
		if (reasoning.enabled === false || reasoning.effort === "none") return;
		const rawEffort = typeof reasoning.effort === "string" ? reasoning.effort : undefined;
		const effort = rawEffort === "instant" || rawEffort === "minimal" || rawEffort === "low"
			? "low"
			: rawEffort === "medium" || rawEffort === "high"
				? "high"
				: rawEffort === "xhigh" || rawEffort === "max"
					? "max"
					: undefined;
		if (effort !== undefined) args.request.reasoning_effort = effort;
		return;
	}
	if (args.providerId === "subquadratic") {
		// SubQ Savant always reasons and takes reasoning_effort low, high (the default) or max;
		// none is a 400 upstream (https://docs.subq.ai/endpoints/chat-completions-api/).
		// The executor rejects a request that turns reasoning off before it gets here.
		const effort = subquadraticReasoningEffort(reasoning);
		if (effort !== undefined) args.request.reasoning_effort = effort;
		return;
	}
	if (args.providerId === "upstage") {
		const effort = typeof reasoning.effort === "string" ? reasoning.effort : undefined;
		if (effort && effort !== "none") args.request.reasoning_effort = effort;
		return;
	}
	if (args.providerId === "stepfun") {
		const effort = typeof reasoning.effort === "string"
			? reasoning.effort
			: reasoning.enabled === true
				? "medium"
				: undefined;
		if (effort !== undefined && effort !== "none") {
			if ("input" in args.request) args.request.reasoning = { effort };
			else args.request.reasoning_effort = effort;
		}
		return;
	}

	if (normalizeProviderId(args.providerId) === "meta") {
		const rawEffort =
			typeof reasoning.effort === "string"
				? reasoning.effort
				: reasoning.enabled === false
					? "minimal"
					: reasoning.enabled === true
						? "medium"
						: undefined;
		const effort = rawEffort === "none"
			? "minimal"
			: rawEffort === "max"
				? "xhigh"
				: rawEffort;
		if (effort !== undefined && args.request.reasoning_effort == null) {
			args.request.reasoning_effort = effort;
		}
		return;
	}
	if (args.providerId === "akashml") {
		const rawEffort = typeof reasoning.effort === "string" ? reasoning.effort : undefined;
		if (rawEffort) {
			const model = String(args.ir.model ?? "").toLowerCase();
			const isGptOss = model.includes("gpt-oss");
			const effort = isGptOss
				? rawEffort === "minimal" ? "low" : rawEffort === "xhigh" || rawEffort === "max" ? "high" : rawEffort
				: rawEffort;
			if (effort !== "none") args.request.reasoning_effort = effort;
		}
		return;
	}
	if (args.providerId === "nvidia" && String(args.ir.model ?? "").toLowerCase().includes("gpt-oss")) {
		const rawEffort = typeof reasoning.effort === "string" ? reasoning.effort : undefined;
		if (rawEffort && rawEffort !== "none") {
			args.request.reasoning_effort = rawEffort === "minimal"
				? "low"
				: rawEffort === "xhigh" || rawEffort === "max"
					? "high"
					: rawEffort;
		}
		return;
	}
	if (args.providerId === "nvidia" && String(args.ir.model ?? "").toLowerCase().includes("nemotron-3-nano-omni")) {
		if (typeof reasoning.maxTokens === "number") args.request.reasoning_budget = reasoning.maxTokens;
		return;
	}
	if (args.providerId === "cloudflare") {
		const effort = typeof reasoning.effort === "string"
			? reasoning.effort
			: reasoning.enabled === false
				? "none"
				: undefined;
		if (effort !== undefined) args.request.reasoning_effort = effort;
		return;
	}
	if (args.providerId === "friendli") {
		const effort = typeof reasoning.effort === "string" ? reasoning.effort : undefined;
		if (effort && effort !== "none") args.request.reasoning_effort = effort;
		if (typeof reasoning.maxTokens === "number") {
			args.request.reasoning_budget = reasoning.maxTokens;
		}
		return;
	}
	if (args.providerId === "alibaba-cloud") {
		// Preserved thinking: with preserve_thinking the model reads earlier turns'
		// reasoning_content (sent back since #3715). Off by default except on Qwen 3.8
		// Max/Flash, so only an explicit context choice is passed on.
		// https://www.alibabacloud.com/help/en/model-studio/deep-thinking
		if (!("input" in args.request) && (reasoning.context === "all_turns" || reasoning.context === "current_turn")) {
			args.request.preserve_thinking = reasoning.context === "all_turns";
		}
		const rawEffort = typeof reasoning.effort === "string" ? reasoning.effort : undefined;
		const upstreamModel = String(args.providerModelSlug ?? args.ir.model ?? "").toLowerCase();
		// GLM-5.3 and later always think here too: enable_thinking false fails the request.
		// https://www.alibabacloud.com/help/en/model-studio/qwen-api-via-openai-chat-completions
		if (isMandatoryThinkingGlm(upstreamModel)) {
			const glmEffort = mandatoryThinkingGlmEffort(reasoning);
			if ("input" in args.request) {
				if (glmEffort !== undefined) args.request.reasoning = { effort: glmEffort };
				return;
			}
			if (typeof reasoning.maxTokens === "number") {
				args.request.thinking_budget = reasoning.maxTokens;
			} else if (glmEffort !== undefined) {
				args.request.reasoning_effort = glmEffort;
			}
			return;
		}
		// Qwen 4 takes low, high (its default) and xhigh. Qwen 3.8 has no high
		// level, so high maps up to xhigh there.
		// https://docs.qwencloud.com/developer-guides/text-generation/thinking
		const isQwen4 = /(^|\/)qwen4[.-]/.test(upstreamModel);
		const effort = rawEffort === "minimal" || rawEffort === "low"
			? "low"
			: rawEffort === "medium"
				? isQwen4 ? "high" : "medium"
				: rawEffort === "high"
					? isQwen4 ? "high" : "xhigh"
					: rawEffort === "xhigh" || rawEffort === "max"
						? "xhigh"
						: undefined;
		const disabled = reasoning.enabled === false || rawEffort === "none";

		if (disabled) {
			args.request.enable_thinking = false;
			return;
		}
		if (reasoning.enabled === true) args.request.enable_thinking = true;
		if ("input" in args.request) {
			if (effort !== undefined) args.request.reasoning = { effort };
			return;
		}
		if (typeof reasoning.maxTokens === "number") {
			args.request.thinking_budget = reasoning.maxTokens;
		} else if (effort !== undefined) {
			args.request.reasoning_effort = effort;
		}
		return;
	}

	const config = resolveReasoningConfig(args.providerId);
	if (!config) return;

	const hasAny =
		reasoning.enabled !== undefined ||
		reasoning.effort !== undefined ||
		reasoning.mode !== undefined ||
		reasoning.summary !== undefined ||
		reasoning.context !== undefined ||
		reasoning.maxTokens !== undefined;
	if (!hasAny) return;

	const enabled =
		reasoning.enabled ??
		(typeof reasoning.effort === "string" ? reasoning.effort !== "none" : undefined);

	if (config.mode === "enabled") {
		const field = config.field ?? "thinking";
		const deepseekModel = args.providerModelSlug ?? args.ir.model;
		if (
			args.providerId === "deepseek" &&
			(
				deepseekModel === "deepseek-v4-pro" ||
				deepseekModel === "deepseek-v4-flash" ||
				deepseekModel === "deepseek-v4.1-flash-expires-on-0910"
			) &&
			typeof reasoning.effort === "string" &&
			reasoning.effort !== "none" &&
			args.request.reasoning_effort == null
		) {
			const deepseekEffort =
				reasoning.effort === "minimal"
					? "low"
					: reasoning.effort === "low" || reasoning.effort === "max"
						? reasoning.effort
					: "high";
			// DeepSeek's Responses API reads reasoning.effort and silently ignores unknown
			// fields (https://api-docs.deepseek.com/guides/responses_api/).
			if ("input" in args.request) args.request.reasoning = { effort: deepseekEffort };
			else args.request.reasoning_effort = deepseekEffort;
		}
		if (args.request[field] == null) {
			const format = config.format ?? "type";
			const resolvedEnabled = enabled ?? true;

			// Handle different formats for enabling reasoning
			if (format === "tokens") {
				// Google Gemini format: thinkingBudget = number (direct token count)
				// Only set if maxTokens is provided
				if (typeof reasoning.maxTokens === "number" && resolvedEnabled) {
					args.request[field] = reasoning.maxTokens;
				}
			} else {
				// Object-based formats (Anthropic, DeepSeek, Z.AI)
				const entry: Record<string, any> = {};
				if (format === "enabled") {
					entry.enabled = resolvedEnabled;
				} else {
					entry.type = resolvedEnabled ? "enabled" : "disabled";
				}
				const maxKey = config.maxTokensKey;
				if (typeof reasoning.maxTokens === "number" && maxKey) {
					entry[maxKey] = reasoning.maxTokens;
				}
				args.request[field] = entry;
			}
		}
		return;
}
	const field = config.field ?? "reasoning";
	if (args.request[field] == null || typeof args.request[field] !== "object") {
		args.request[field] = {};
	}
	const target = args.request[field] as Record<string, any>;
	const effortKey = config.effortKey ?? "effort";
	const summaryKey = config.summaryKey ?? "summary";
	const maxKey = config.maxTokensKey;
	const isOpenAI = ["openai", "openai-eu"].includes(String(args.providerId ?? "").toLowerCase());

	if (typeof reasoning.effort === "string") {
		target[effortKey] = reasoning.effort;
	} else if (enabled === false) {
		target[effortKey] = "none";
	} else if (enabled === true) {
		target[effortKey] = "medium";
	}

	if (typeof reasoning.mode === "string") {
		target.mode = reasoning.mode;
	}
	if (typeof reasoning.context === "string") {
		target.context = reasoning.context;
	}

	// OpenAI: default summary mode to "auto" only when caller did not provide one.
	if (reasoning.summary !== undefined) {
		target[summaryKey] = reasoning.summary;
	} else if (isOpenAI) {
		target[summaryKey] = "auto";
	}

	if (typeof reasoning.maxTokens === "number" && maxKey) {
		target[maxKey] = reasoning.maxTokens;
	}
}
