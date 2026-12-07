import { lstatSync } from "node:fs";
import path from "node:path";
import type { StopReason } from "@agentclientprotocol/sdk";
import type * as SqliteModule from "node:sqlite";

/**
 * How an Antigravity turn really ended. agy reports an upstream failure (quota, account verification, an API error) as a
 * chat message and `end_turn`; its session log ends the turn with an error step, which this reads, read-only. Ported
 * from T3 Code's AntigravityTurnOutcome.
 */

// CORTEX_STEP_TYPE_ERROR_MESSAGE and CORTEX_STEP_TYPE_PLANNER_RESPONSE in agy's trajectory.
const errorStep = 17, plannerStep = 15;
// The error text leads the payload; a Go stack trace follows it.
const maxPayloadBytes = 16_384;
const apiErrorPattern = /Error (\d{3}), Message: ((?:(?!, Status: |Error \d{3}, Message: ).)+), Status: ([A-Z_]+|\d{3}[^,\n]*)/s;
// agy 1.5 with a Google account writes "STATUS (code NNN): message".
const statusErrorPattern = /(?<![A-Z_])([A-Z_]+) \(code (\d{3})\): (\P{Cc}+)/u;
// Details arrive as a Go map (`reason:QUOTA_EXHAUSTED`) or as the HTTP JSON body (`"reason": "QUOTA_EXHAUSTED"`).
const quotaPattern = /\breason"?\s*:\s*"?QUOTA_EXHAUSTED\b/;
const goDuration = "((?:\\d+(?:\\.\\d+)?(?:ns|us|µs|μs|ms|h|m|s))+)";
const field = (name: string) => `\\b${name}"?\\s*:\\s*"?`;
const resetTimestamp = new RegExp(`${field("quotaResetTimeStamp")}([^\\s\\]",}]+)`);
const resetDelays = [new RegExp(`${field("quotaResetDelay")}${goDuration}(?=[\\s\\]",}]|$)`), new RegExp(`${field("retryDelay")}${goDuration}(?=[\\s\\]",}]|$)`), new RegExp(`\\bResets in ${goDuration}(?!\\w|\\.\\d)`)];
const unitMs: Record<string, number> = { ns: 1e-6, us: 1e-3, µs: 1e-3, μs: 1e-3, ms: 1, s: 1000, m: 60_000, h: 3_600_000 };
const sessionIdPattern = /^[\w-]+$/;

export type AntigravityFailure = { message: string; resetsAt?: number; verificationUrl?: string };

/** A Go duration ("4m42s", "1h0m0.5s") in milliseconds. */
export function goDurationMs(value: string) {
	return [...value.matchAll(/(\d+(?:\.\d+)?)(ns|us|µs|μs|ms|h|m|s)/g)].reduce((sum, [, amount, unit]) => sum + Number(amount) * (unitMs[unit] ?? 0), 0);
}

function resetAt(text: string, now: number): number | undefined {
	const stamp = resetTimestamp.exec(text)?.[1], parsed = stamp ? Date.parse(stamp) : NaN;
	if (Number.isFinite(parsed)) return parsed;
	for (const pattern of resetDelays) { const delay = pattern.exec(text)?.[1]; if (delay) { const ms = goDurationMs(delay); if (ms > 0) return now + ms; } }
	return undefined;
}

/** "4 minutes 42 seconds", the form the app's usage-limit recovery reads back. */
function waitText(ms: number) {
	const seconds = Math.max(1, Math.ceil(ms / 1000)), hours = Math.floor(seconds / 3600), minutes = Math.floor(seconds % 3600 / 60), rest = seconds % 60;
	return [hours && `${hours} hour${hours === 1 ? "" : "s"}`, minutes && `${minutes} minute${minutes === 1 ? "" : "s"}`, rest && `${rest} second${rest === 1 ? "" : "s"}`].filter(Boolean).join(" ");
}

/** The validation link of a 403 VALIDATION_REQUIRED error body, when the payload carries one. Only Google https links. */
function verificationUrl(text: string): string | undefined {
	if (!/"reason"\s*:\s*"VALIDATION_REQUIRED"/.test(text)) return undefined;
	const value = /"validation_url"\s*:\s*"((?:[^"\\]|\\.)*)"/.exec(text)?.[1];
	if (!value) return undefined;
	try { const url = new URL(JSON.parse(`"${value}"`) as string); return url.protocol === "https:" && /(^|\.)google\.com$/.test(url.hostname) && !url.username && !url.password ? url.href : undefined; }
	catch { return undefined; }
}

/** A turn's failure from its stop reason and, when the log has one, the turn's final error step; undefined when it succeeded. */
export function antigravityFailure(stopReason: StopReason, errorText: string | undefined, reachedModel: boolean, now = Date.now()): AntigravityFailure | undefined {
	// agy maps only the SDK's QUOTA_EXHAUSTED to `refusal`.
	if (errorText === undefined && stopReason !== "refusal") return undefined;
	const text = errorText ?? "";
	const api = apiErrorPattern.exec(text), status = api ? undefined : statusErrorPattern.exec(text);
	const [httpStatus, detail, code] = api ? [api[1], api[2], api[3]] : status ? [status[2], status[3], status[1]] : [];
	if (stopReason === "refusal" || quotaPattern.test(text) || httpStatus === "429" || code === "RESOURCE_EXHAUSTED") {
		const resetsAt = resetAt(text, now);
		return { message: `Antigravity usage limit reached.${resetsAt && resetsAt > now ? ` Try again in ${waitText(resetsAt - now)}.` : ""}`, ...resetsAt ? { resetsAt } : {} };
	}
	const link = verificationUrl(text);
	if (link) return { message: `Verify your Google account, then retry this turn: ${link}`, verificationUrl: link };
	if (!detail) return { message: "Antigravity stopped this turn because of an error." };
	// A 404 before the model answered is an unknown model or one the plan doesn't include; after, a passing edge error.
	if (httpStatus === "404" && !reachedModel) return { message: `Antigravity could not use this model (${detail.trim()}). Choose another model.` };
	return { message: `Antigravity: ${detail.trim()}${httpStatus === "404" || Number(httpStatus) >= 500 ? " Send the message again to retry." : ""}` };
}

/** This session's own log, at its literal path below the profile: a link could point at another session's database. */
function sessionLog(profile: string, sessionId: string): string | undefined {
	if (!sessionIdPattern.test(sessionId)) return undefined;
	let current = profile;
	const segments = ["antigravity-acp", "conversations", `${sessionId}.db`];
	for (const [index, segment] of segments.entries()) {
		current = path.join(current, segment);
		try { const info = lstatSync(current); if (info.isSymbolicLink() || (index === segments.length - 1 ? !info.isFile() : !info.isDirectory())) return undefined; }
		catch { return undefined; }
	}
	return current;
}

type Sqlite = typeof SqliteModule;
function readLog<T>(file: string, sqlite: Sqlite, read: (database: InstanceType<Sqlite["DatabaseSync"]>) => T): T | undefined {
	const database = new sqlite.DatabaseSync(file, { readOnly: true });
	try {
		database.exec("PRAGMA busy_timeout = 100");
		return database.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'steps'").get() ? read(database) : undefined;
	} finally { database.close(); }
}

/**
 * Notes where the session log stood before a prompt, and returns the check for after it: the turn's final error step
 * (if any) and whether the model answered within the turn. A missing or unreadable log gives nothing, never a failure.
 */
export async function watchAntigravityTurn(profile: string, sessionId: string): Promise<() => { errorText?: string; reachedModel: boolean }> {
	let sqlite: Sqlite | undefined;
	try { sqlite = await import("node:sqlite"); } catch { return () => ({ reachedModel: false }); }
	const before = sessionLog(profile, sessionId);
	let start = -1;
	try { if (before) start = readLog(before, sqlite, database => { const index = database.prepare("SELECT max(idx) AS idx FROM steps").get()?.idx; return typeof index === "number" ? index : -1; }) ?? -1; }
	catch { return () => ({ reachedModel: false }); }
	return () => {
		const file = sessionLog(profile, sessionId);
		if (!file || !sqlite) return { reachedModel: false };
		try {
			return readLog(file, sqlite, database => {
				const last = database.prepare("SELECT step_type AS type, substr(step_payload, 1, ?) AS payload FROM steps WHERE idx > ? ORDER BY idx DESC LIMIT 1").get(maxPayloadBytes, start);
				const reachedModel = Boolean(database.prepare("SELECT 1 FROM steps WHERE idx > ? AND step_type = ? LIMIT 1").get(start, plannerStep));
				const payload = last?.payload;
				return { reachedModel, ...last?.type === errorStep ? { errorText: payload instanceof Uint8Array ? new TextDecoder().decode(payload) : typeof payload === "string" ? payload : "" } : {} };
			}) ?? { reachedModel: false };
		} catch { return { reachedModel: false }; }
	};
}
