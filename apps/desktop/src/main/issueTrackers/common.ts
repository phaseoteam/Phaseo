import type { IssueDirectoryQuery, TrackerIssue, TrackerIssueDetails } from "../../shared/issueTrackers";

/** What the Issues page needs from a tracker: one page of issues, one issue with its comments, and a new comment. */
export interface IssueTracker {
	list(query: Pick<IssueDirectoryQuery, "state" | "mine" | "limit">): Promise<{ issues: TrackerIssue[]; truncated: boolean }>;
	get(key: string): Promise<TrackerIssueDetails>;
	comment(key: string, body: string): Promise<void>;
}

export class IssueTrackerError extends Error {
	constructor(message: string, readonly status?: number) { super(message); }
}

export const requestTimeoutMs = 20_000;
/** Answers past this are refused rather than parsed: no page the Issues page asks for comes near it. */
const maximumResponseBytes = 8 * 1024 * 1024;
export const record = (value: unknown) => value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
export const text = (value: unknown, limit = 65536) => typeof value === "string" ? value.slice(0, limit) : "";
export const list = (value: unknown) => Array.isArray(value) ? value.map(record) : [];
/** Anything in a tracker's words that looks like a credential is hidden before it reaches a message. */
export const scrub = (value: string, secrets: string[] = []) => {
	let result = value;
	for (const secret of secrets) if (secret.length >= 4) result = result.split(secret).join("[hidden]");
	return result.replace(/\b(?:lin_api_|ATATT|ATCTT)[A-Za-z0-9_=-]+/g, "[hidden]").replace(/\b[A-Za-z0-9+/_=-]{32,}\b/g, "[hidden]").slice(0, 240);
};

/**
 * One JSON request to a tracker's API: https only, no redirects (the key would follow them), a 20-second deadline and a
 * bounded answer. Failures name the tracker and the HTTP status, with the tracker's own words scrubbed of the key.
 */
export async function trackerRequest(tracker: string, url: string, init: { method: "GET" | "POST"; headers: Record<string, string>; body?: unknown }, secrets: string[], fetcher: typeof fetch = fetch, timeoutMs = requestTimeoutMs): Promise<unknown> {
	if (!url.startsWith("https://")) throw new IssueTrackerError(`${tracker} requests must use https.`);
	let response: Response;
	try {
		response = await fetcher(url, { method: init.method, headers: { Accept: "application/json", ...init.headers, ...(init.body === undefined ? {} : { "Content-Type": "application/json" }) }, ...(init.body === undefined ? {} : { body: JSON.stringify(init.body) }), redirect: "error", signal: AbortSignal.timeout(timeoutMs) });
	} catch (reason) {
		const name = (reason as { name?: unknown })?.name;
		if (name === "TimeoutError" || name === "AbortError") throw new IssueTrackerError(`${tracker} did not answer within ${Math.round(timeoutMs / 1000)} seconds.`);
		throw new IssueTrackerError(`Could not reach ${tracker}. Check your connection.`);
	}
	const length = Number(response.headers.get("content-length"));
	if (Number.isFinite(length) && length > maximumResponseBytes) throw new IssueTrackerError(`${tracker} sent more than Phaseo reads at once.`);
	const body = await response.text().catch(() => "");
	if (body.length > maximumResponseBytes) throw new IssueTrackerError(`${tracker} sent more than Phaseo reads at once.`);
	if (!response.ok) {
		if (response.status === 401) throw new IssueTrackerError(`${tracker} rejected the saved key. Connect it again in Settings, Issue trackers.`, 401);
		if (response.status === 429) throw new IssueTrackerError(`${tracker}'s rate limit was reached. Try again in a minute.`, 429);
		const said = scrub(trackerMessage(body), secrets);
		throw new IssueTrackerError(`${tracker} returned HTTP ${response.status}${said ? `: ${said}` : "."}`, response.status);
	}
	if (!body.trim()) return null;
	try { return JSON.parse(body) as unknown; } catch { throw new IssueTrackerError(`${tracker} returned an unreadable answer.`); }
}
function trackerMessage(body: string) {
	try {
		const value = record(JSON.parse(body));
		const messages = [...list(value.errors).map(error => text(error.message, 500)), ...(Array.isArray(value.errorMessages) ? value.errorMessages.map(item => text(item, 500)) : []), ...Object.values(record(value.errors)).map(item => text(item, 500)), text(value.message, 500)];
		return messages.find(message => message.trim()) ?? "";
	} catch { return ""; }
}

/** Newest first by when each was last updated; equal times by key so the order is stable. */
export const byUpdated = (left: TrackerIssue, right: TrackerIssue) => right.updatedAt.localeCompare(left.updatedAt) || left.key.localeCompare(right.key);
