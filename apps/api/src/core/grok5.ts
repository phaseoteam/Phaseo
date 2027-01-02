// Purpose: Model-specific contract for xAI's restricted-access Grok 5 beta.
// Why: Grok 5 beta runs on its own global API host and has a narrower reasoning surface than Grok 4.7.
// How: Shared constants for executor normalization and preflight validation.

export const GROK_5_BETA_MODEL_ID = "grok-5-beta";

// https://docs.grok.com/developers/grok-5-beta: low, medium (default), high and max.
export const GROK_5_BETA_REASONING_EFFORTS = ["low", "medium", "high", "max"] as const;

export type Grok5BetaReasoningEffort = (typeof GROK_5_BETA_REASONING_EFFORTS)[number];

export function normalizeModelName(model?: string | null): string {
	if (!model) return "";
	const value = model.trim();
	if (!value) return "";
	const parts = value.split("/");
	return parts[parts.length - 1] || value;
}

export function isGrok5BetaModel(model?: string | null): boolean {
	return normalizeModelName(model).toLowerCase() === GROK_5_BETA_MODEL_ID;
}

export function isGrok5BetaReasoningEffort(value: unknown): value is Grok5BetaReasoningEffort {
	return typeof value === "string"
		&& (GROK_5_BETA_REASONING_EFFORTS as readonly string[]).includes(value);
}
