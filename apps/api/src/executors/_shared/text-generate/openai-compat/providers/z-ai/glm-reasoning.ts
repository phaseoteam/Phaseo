// GLM-5.3 and every later GLM always reason: thinking cannot be disabled and
// reasoning_effort takes only low, high or max.
// https://docs.z.ai/api-reference/llm/chat-completion
// Matching by version rather than by model name keeps each new GLM release on
// this contract without a gateway change.

import type { IRChatRequest } from "@core/ir";

const GLM_VERSION = /(?:^|\/)glm-(\d+)\.(\d+)(?![\d.])/i;

export function isMandatoryThinkingGlm(model: string | null | undefined): boolean {
	const match = GLM_VERSION.exec(String(model ?? ""));
	if (!match) return false;
	const major = Number(match[1]);
	const minor = Number(match[2]);
	return major > 5 || (major === 5 && minor >= 3);
}

// Requests to turn thinking off run at the lowest level the model accepts.
export function mandatoryThinkingGlmEffort(reasoning: IRChatRequest["reasoning"]): "low" | "high" | "max" | undefined {
	const effort = reasoning?.effort;
	if (reasoning?.enabled === false || effort === "none" || effort === "minimal" || effort === "low") return "low";
	if (effort === "medium" || effort === "high") return "high";
	if (effort === "xhigh" || effort === "max") return "max";
	return undefined;
}
