// "Confirm it's you" before sensitive actions: the actions a person can choose in Security
// settings, and how a refusal travels from the server to the browser. Shared by both sides.

export const STEP_UP_ACTIONS = ["purchases", "api_keys", "provider_keys", "payment_methods", "deletions", "members"] as const;
export type StepUpAction = (typeof STEP_UP_ACTIONS)[number];
/**
 * What a refusal can be for: a chosen action; Auto Top-Up (always asks for a fresh authenticator
 * code); or "settings", turning one of these protections off.
 */
export type StepUpRefusalAction = StepUpAction | "auto_top_up" | "settings";
export type StepUpMethod = "totp" | "email";

export type StepUpRequired = { action: StepUpRefusalAction; methods: StepUpMethod[] };

/** A newly added authenticator app can't confirm for a day: until then, email codes. */
export const NEW_AUTHENTICATOR_MS = 24 * 60 * 60 * 1000;

type FactorLike = { status?: string; factor_type?: string; created_at?: string | null };

/**
 * Can an authenticator app confirm it's you? Only once every one on the account is a day old:
 * someone with a stolen session could otherwise add their own and confirm with it.
 */
export function authenticatorConfirms(factors: readonly FactorLike[] | null | undefined, now = Date.now()): boolean {
	const verified = (factors ?? []).filter((factor) => (factor.factor_type ?? "totp") === "totp" && factor.status === "verified");
	return verified.length > 0 && verified.every((factor) => {
		const added = Date.parse(factor.created_at ?? "");
		return Number.isFinite(added) && now - added >= NEW_AUTHENTICATOR_MS;
	});
}

export function isStepUpAction(value: unknown): value is StepUpAction {
	return typeof value === "string" && (STEP_UP_ACTIONS as readonly string[]).includes(value);
}

/** Keeps the known actions, once each, in the usual order. */
export function normaliseStepUpActions(values: unknown): StepUpAction[] {
	if (!Array.isArray(values)) return [];
	return STEP_UP_ACTIONS.filter((action) => values.includes(action));
}

/** Reads a step_up_required response body (from the account API or a website route). */
export function parseStepUpRequired(body: unknown): StepUpRequired | null {
	if (!body || typeof body !== "object") return null;
	const value = body as { error?: unknown; action?: unknown; methods?: unknown };
	if (value.error !== "step_up_required") return null;
	const action: StepUpRefusalAction = isStepUpAction(value.action) || value.action === "auto_top_up" || value.action === "settings" ? value.action : "settings";
	const methods = Array.isArray(value.methods) && value.methods.includes("totp") ? (["totp"] as StepUpMethod[]) : (["email"] as StepUpMethod[]);
	return { action, methods };
}

// Server functions mask their errors, so a refusal crosses as an error whose message carries it.
const PREFIX = "phaseo:step_up_required:";

export function stepUpErrorMessage(required: StepUpRequired): string {
	return `${PREFIX}${required.action}:${required.methods.join(",")}`;
}

export function parseStepUpErrorMessage(message: unknown): StepUpRequired | null {
	if (typeof message !== "string" || !message.startsWith(PREFIX)) return null;
	const [action, methods = ""] = message.slice(PREFIX.length).split(":");
	return parseStepUpRequired({ error: "step_up_required", action, methods: methods.split(",") });
}

/** Thrown in the browser after the person confirmed, so a wrapped call knows to try again. */
export class StepUpConfirmedError extends Error {
	constructor() {
		super("Confirmed. Try that again.");
		this.name = "StepUpConfirmedError";
	}
}

/** Thrown in the browser when the person closed "Confirm it's you" without confirming. */
export class StepUpCancelledError extends Error {
	constructor() {
		super("Confirm it's you to continue.");
		this.name = "StepUpCancelledError";
	}
}
