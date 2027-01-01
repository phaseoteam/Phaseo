export { normalizeAllowedSite, siteAllowed, defaultYourBrowserPreferences, validateYourBrowserPreferences, type YourBrowserPreferences } from "./yourBrowser";
import { browserAgentDefaults, browserAgentKeys, browserAgentModifiers, browserAgentSelector, browserAgentUrl } from "./browserAgent";

/**
 * "Your browser": agents in the person's own Chrome, Edge or Brave through Phaseo's extension, with the person's logins.
 * Agents see only the tabs they opened and the tabs the person lends them from the extension's toolbar button, never the
 * rest of the person's browsing. Tabs open in the background in a tab group of the chat's own; logins, phone codes and payments
 * go back to the person (a code a site emails them, the agent may read from their inbox) with user_browser_handoff, and only a real click on Continue (in the page or the toolbar) ends it.
 */

/** A tab an agent may use: one it opened (owned by its chat) or one the person lent (unclaimed until a chat uses it). */
export type UserBrowserTab = { tabId: string; browser: string; url: string; title: string; lent: boolean; active: boolean };
export type UserBrowserDialog = { type: string; message: string; defaultPrompt?: string };
/** opened: tabs the page opened since the agent last heard from this tab (a popup, a link to a new tab), to carry on in. */
export type UserBrowserPage = { tabId: string; browser: string; url: string; title: string; dialog?: UserBrowserDialog; handoff?: string; opened?: { tabId: string; url: string; title: string }[] };
/**
 * One element from a snapshot, as one line: its ref (how later calls name it), role, name, then its value and
 * "disabled" when it has them, like `e12 textbox "Email" = "ada@example.com"`. An element keeps its ref while it stays
 * on the page.
 */
export type UserBrowserElement = string;
/** What changed on a page since the last snapshot the agent saw of it: text lines added and removed, elements new or changed, and refs gone. */
export type UserBrowserChanges = { added?: string[]; removed?: string[]; elements?: string[]; gone?: string[] };
/** moreElements: how many elements were left out to keep within maxCharacters (the site's header and footer go first). */
/** With find: only what contains that text, and how many lines do (matches). */
export type UserBrowserSnapshot = UserBrowserPage & { text: string; truncated: boolean; elements: UserBrowserElement[]; moreElements?: number; find?: string; matches?: number };
export type UserBrowserScreenshot = UserBrowserPage & { image: { mimeType: "image/png" | "image/jpeg"; data: string } };
export type UserBrowserConsoleEntry = { level: string; text: string; at: number };
export type UserBrowserRequest = { method: string; url: string; type?: string; status?: number; failed?: string; at: number };

/** An element, by a ref from user_browser_snapshot (preferred) or a CSS selector that matches only it. */
export type UserBrowserTarget = { tabId?: string; ref?: string; selector?: string; timeoutMs: number };
export type UserBrowserOpen = { url: string; tabId?: string; newTab?: boolean; browser?: string; timeoutMs: number };
/** clicks 2 double-clicks; button "right" right-clicks (the page's context menu). */
export type UserBrowserClick = UserBrowserTarget & { clicks?: 2; button?: "right" };
export type UserBrowserType = UserBrowserTarget & { text: string; clear: boolean; submit: boolean };
export const userBrowserActions = ["hover", "select", "press", "scroll", "drag", "dialog"] as const;
/** drag moves the element (ref or selector) onto the target (targetRef or targetSelector). */
export type UserBrowserAct = { tabId?: string; action: typeof userBrowserActions[number]; ref?: string; selector?: string; targetRef?: string; targetSelector?: string; values?: string[]; key?: string; modifiers?: typeof browserAgentModifiers[number][]; deltaX?: number; deltaY?: number; accept?: boolean; promptText?: string; timeoutMs: number };
export type UserBrowserWait = { tabId?: string; ref?: string; selector?: string; state: "visible" | "hidden"; text?: string; url?: string; timeoutMs: number };
export type UserBrowserEvaluate = { tabId?: string; expression: string; timeoutMs: number };
export type UserBrowserHandoff = { tabId?: string; reason: string };
/** Files from this computer into an <input type=file>, by absolute path. */
export type UserBrowserUpload = UserBrowserTarget & { paths: string[] };
/** A file an agent tab downloaded; path is where the browser saved it, once known. */
export type UserBrowserDownload = { tabId: string; url: string; filename: string; path?: string; state: "in_progress" | "completed" | "canceled"; receivedBytes?: number; totalBytes?: number; at: number };
/**
 * One step of user_browser_run. Steps name elements by ref or selector, or by name (and optionally role) as a snapshot
 * would list them, so a whole form can be filled from one snapshot, or from none.
 */
export const userBrowserStepActions = ["open", "click", "type", "select", "press", "hover", "scroll", "drag", "wait_for", "snapshot"] as const;
export type UserBrowserStep = { action: typeof userBrowserStepActions[number]; name?: string; role?: string; targetName?: string; [key: string]: unknown };
export type UserBrowserRun = { tabId?: string; steps: UserBrowserStep[]; snapshot: boolean; maxCharacters: number };
export type UserBrowserStepResult = { action: string; ok: true; url?: string; ref?: string; selected?: string[] } | { action: string; ok: false; error: string };
/**
 * After the steps: only what changed (changes) or unchanged when the agent last saw this page; on another page of the
 * site it last saw, the page without the header, footer and elements the two share (kept counts those elements);
 * otherwise the whole page.
 */
export type UserBrowserRunResult = UserBrowserPage & { completed: number; steps: UserBrowserStepResult[]; snapshot?: Omit<UserBrowserSnapshot, keyof UserBrowserPage> & { kept?: number }; changes?: UserBrowserChanges; unchanged?: true };

/** The tools of one chat in the person's browser. Every tab is checked against the chat's own and the lent ones. */
export type UserBrowserTools = {
	tabs: () => Promise<UserBrowserTab[]>;
	open: (request: UserBrowserOpen) => Promise<UserBrowserPage>;
	snapshot: (request: { tabId?: string; maxCharacters: number; find?: string }) => Promise<UserBrowserSnapshot>;
	click: (request: UserBrowserClick) => Promise<UserBrowserPage>;
	type: (request: UserBrowserType) => Promise<UserBrowserPage>;
	act: (request: UserBrowserAct) => Promise<UserBrowserPage & { selected?: string[] }>;
	waitFor: (request: UserBrowserWait) => Promise<UserBrowserPage>;
	evaluate: (request: UserBrowserEvaluate) => Promise<UserBrowserPage & { value: unknown; truncated?: true }>;
	screenshot: (request: { tabId?: string }) => Promise<UserBrowserScreenshot>;
	console: (request: { tabId?: string; clear: boolean }) => Promise<UserBrowserPage & { entries: UserBrowserConsoleEntry[] }>;
	network: (request: { tabId?: string; filter?: string; clear: boolean }) => Promise<UserBrowserPage & { requests: UserBrowserRequest[] }>;
	handoff: (request: UserBrowserHandoff, signal?: AbortSignal) => Promise<UserBrowserPage & { outcome: "continued" | "cancelled" | "waiting"; note?: string }>;
	close: (request: { tabId: string }) => Promise<{ tabId: string; closed: true } | { tabId: string; returned: true }>;
	run: (request: UserBrowserRun) => Promise<UserBrowserRunResult>;
	upload: (request: UserBrowserUpload) => Promise<UserBrowserPage & { files: string[] }>;
	downloads: (request: { tabId?: string }) => Promise<{ downloads: UserBrowserDownload[] }>;
	/** The sites (userBrowserSite) a call would act on, for "allow on this site"; empty when it cannot tell. */
	sites: (tool: string, args: unknown) => Promise<string[]>;
	/** Whether a call goes to a site the person doesn't allow, so it will be refused before doing anything. */
	blocked: (tool: string, args: unknown) => boolean;
};

export const userBrowserDefaults = { handoffTimeoutMs: 15 * 60_000, consoleEntries: 200, networkEntries: 300, returnedEntries: 100, reasonLength: 300, uploadBytes: 25 * 1024 * 1024, downloads: 50, trail: 20, snapshotElementsFound: 1000 } as const;

/** The extension's state for Settings: whether Phaseo listens, the paired browsers, and a pairing code while one is shown. */
export type UserBrowserStatus = {
	available: boolean; listening: boolean; port?: number; error?: string;
	browsers: { keyId: string; name: string; connected: boolean; pairedAt: number; version?: string }[];
	pairing?: { code: string; expiresAt: number };
	extensionFolder?: string;
	/** The version of the extension this app ships; a connected browser on an older one should update. */
	extensionVersion?: string;
	/** Other apps' MCP server (when Settings allows it): its address, and the apps allowed to use it (named once one has). */
	otherApps?: { url: string; apps: { id: string; createdAt: number; name?: string; version?: string; lastUsed?: number }[] };
	/** Only in the answer to connect-app: that app's token, to copy into its settings once. */
	newApp?: { id: string; token: string };
};

function object(value: unknown): Record<string, unknown> {
	if (value === undefined) return {};
	if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("Expected browser tool arguments.");
	return value as Record<string, unknown>;
}
const hasControl = (value: string) => [...value].some(character => { const code = character.charCodeAt(0); return code < 32 || code === 127; });
function timeout(value: unknown) {
	if (value === undefined) return browserAgentDefaults.timeoutMs;
	if (typeof value !== "number" || !Number.isInteger(value) || value < 0 || value > browserAgentDefaults.maxTimeoutMs) throw new Error(`Invalid timeoutMs; use 0 to ${browserAgentDefaults.maxTimeoutMs} milliseconds.`);
	return value;
}
function tabId(value: unknown) {
	if (value === undefined) return undefined;
	if (typeof value !== "string" || !/^[a-z0-9-]{1,40}:\d{1,12}$/.test(value)) throw new Error("Invalid tabId; pass one from user_browser_tabs.");
	return value;
}
function flag(input: Record<string, unknown>, key: string) { if (input[key] !== undefined && typeof input[key] !== "boolean") throw new Error(`Invalid ${key}.`); return input[key] === true; }
const refPattern = /^e\d{1,5}$/;
/** ref or selector, never both; required unless optional. */
function element(input: Record<string, unknown>, optional = false): { ref?: string; selector?: string } {
	if (input.ref !== undefined && input.selector !== undefined) throw new Error("Pass ref or selector, not both.");
	if (input.ref !== undefined) { if (typeof input.ref !== "string" || !refPattern.test(input.ref)) throw new Error("Invalid ref; use one from user_browser_snapshot, like e12."); return { ref: input.ref }; }
	if (input.selector !== undefined) return { selector: browserAgentSelector(input.selector) };
	if (optional) return {};
	throw new Error("Pass ref (from user_browser_snapshot) or selector.");
}
const withTab = (id: string | undefined) => id ? { tabId: id } : {};

export function validateUserBrowserOpen(value: unknown): UserBrowserOpen {
	const input = object(value), id = tabId(input.tabId), newTab = flag(input, "newTab");
	if (id && newTab) throw new Error("Pass tabId or newTab, not both.");
	if (input.browser !== undefined && (typeof input.browser !== "string" || !/^[a-z0-9-]{1,40}$/.test(input.browser))) throw new Error("Invalid browser; use a name from user_browser_tabs.");
	return { url: browserAgentUrl(input.url), timeoutMs: timeout(input.timeoutMs), ...withTab(id), ...(newTab ? { newTab } : {}), ...(input.browser ? { browser: input.browser as string } : {}) };
}
export function validateUserBrowserSnapshot(value: unknown) {
	const input = object(value), max = input.maxCharacters;
	if (max !== undefined && (typeof max !== "number" || !Number.isInteger(max) || max < 100 || max > browserAgentDefaults.maxSnapshotCharacters)) throw new Error(`Invalid maxCharacters; use 100 to ${browserAgentDefaults.maxSnapshotCharacters}.`);
	const find = label(input.find, "find");
	return { maxCharacters: (max as number | undefined) ?? browserAgentDefaults.snapshotCharacters, ...withTab(tabId(input.tabId)), ...(find ? { find } : {}) };
}
export function validateUserBrowserTarget(value: unknown): UserBrowserTarget {
	const input = object(value);
	return { ...element(input), timeoutMs: timeout(input.timeoutMs), ...withTab(tabId(input.tabId)) };
}
export function validateUserBrowserClick(value: unknown): UserBrowserClick {
	const input = object(value);
	if (input.clicks !== undefined && input.clicks !== 1 && input.clicks !== 2) throw new Error("Invalid clicks; use 1, or 2 to double-click.");
	if (input.button !== undefined && input.button !== "left" && input.button !== "right") throw new Error("Invalid button; use left or right.");
	if (input.clicks === 2 && input.button === "right") throw new Error("Pass clicks 2 or button right, not both.");
	return { ...validateUserBrowserTarget(input), ...(input.clicks === 2 ? { clicks: 2 as const } : {}), ...(input.button === "right" ? { button: "right" as const } : {}) };
}
export function validateUserBrowserType(value: unknown): UserBrowserType {
	const input = object(value);
	if (typeof input.text !== "string" || input.text.length > browserAgentDefaults.textLength) throw new Error(`Invalid text; send up to ${browserAgentDefaults.textLength} characters.`);
	return { ...validateUserBrowserTarget(input), text: input.text, clear: flag(input, "clear"), submit: flag(input, "submit") };
}
export function validateUserBrowserAct(value: unknown): UserBrowserAct {
	const input = object(value), action = input.action as UserBrowserAct["action"];
	if (!userBrowserActions.includes(action)) throw new Error(`Invalid action; use ${userBrowserActions.join(", ")}.`);
	const base = { action, timeoutMs: timeout(input.timeoutMs), ...withTab(tabId(input.tabId)) };
	switch (action) {
		case "hover": return { ...base, ...element(input) };
		case "select": {
			const values = input.values;
			if (!Array.isArray(values) || !values.length || values.length > 100 || values.some(item => typeof item !== "string" || item.length > 1000)) throw new Error("select needs values, the option values or labels to choose.");
			return { ...base, ...element(input), values: values as string[] };
		}
		case "scroll": {
			const delta = (raw: unknown, key: string) => { if (raw === undefined) return 0; if (typeof raw !== "number" || !Number.isFinite(raw) || Math.abs(raw) > browserAgentDefaults.scrollDelta) throw new Error(`Invalid ${key}.`); return Math.round(raw); };
			const deltaX = delta(input.deltaX, "deltaX"), deltaY = delta(input.deltaY, "deltaY");
			if (!deltaX && !deltaY) throw new Error("scroll needs deltaX or deltaY.");
			return { ...base, ...element(input, true), deltaX, deltaY };
		}
		case "press": {
			const key = input.key;
			if (typeof key !== "string" || !(([...browserAgentKeys] as string[]).includes(key) || [...key].length === 1) || hasControl(key)) throw new Error(`Invalid key; use one character or one of ${browserAgentKeys.slice(0, 15).join(", ")}, F1 to F12.`);
			const modifiers = input.modifiers === undefined ? [] : input.modifiers;
			if (!Array.isArray(modifiers) || modifiers.some(modifier => !(browserAgentModifiers as readonly unknown[]).includes(modifier))) throw new Error(`Invalid modifiers; use ${browserAgentModifiers.join(", ")}.`);
			return { ...base, ...element(input, true), key, ...(modifiers.length ? { modifiers: modifiers as UserBrowserAct["modifiers"] } : {}) };
		}
		case "drag": {
			const target = element({ ref: input.targetRef, selector: input.targetSelector }, true);
			if (!target.ref && !target.selector) throw new Error("drag needs targetRef or targetSelector, where to drop it.");
			return { ...base, ...element(input), ...(target.ref ? { targetRef: target.ref } : { targetSelector: target.selector }) };
		}
		case "dialog": {
			if (typeof input.accept !== "boolean") throw new Error("dialog needs accept: true to accept, false to dismiss.");
			if (input.promptText !== undefined && (typeof input.promptText !== "string" || input.promptText.length > 10_000)) throw new Error("Invalid promptText.");
			return { ...base, accept: input.accept, ...(input.promptText !== undefined ? { promptText: input.promptText as string } : {}) };
		}
	}
}
export function validateUserBrowserWait(value: unknown): UserBrowserWait {
	const input = object(value), target = element(input, true);
	if (input.state !== undefined && input.state !== "visible" && input.state !== "hidden") throw new Error("Invalid state; use visible or hidden.");
	const text = typeof input.text === "string" && input.text && input.text.length <= 1000 ? input.text : undefined, url = typeof input.url === "string" && input.url && input.url.length <= 2048 ? input.url : undefined;
	if ((input.text !== undefined && !text) || (input.url !== undefined && !url)) throw new Error("Invalid text or url.");
	if (!target.ref && !target.selector && !text && !url) throw new Error("Pass ref, selector, text or url to wait for.");
	return { state: input.state === "hidden" ? "hidden" : "visible", timeoutMs: timeout(input.timeoutMs), ...withTab(tabId(input.tabId)), ...target, ...(text ? { text } : {}), ...(url ? { url } : {}) };
}
export function validateUserBrowserEvaluate(value: unknown): UserBrowserEvaluate {
	const input = object(value);
	if (typeof input.expression !== "string" || !input.expression.trim() || input.expression.length > browserAgentDefaults.expressionLength) throw new Error(`Invalid expression; send up to ${browserAgentDefaults.expressionLength} characters.`);
	return { expression: input.expression, timeoutMs: timeout(input.timeoutMs), ...withTab(tabId(input.tabId)) };
}
export function validateUserBrowserTab(value: unknown): { tabId?: string } { return withTab(tabId(object(value).tabId)); }
export function validateUserBrowserClose(value: unknown): { tabId: string } {
	const id = tabId(object(value).tabId);
	if (!id) throw new Error("Pass the tabId to close.");
	return { tabId: id };
}
export function validateUserBrowserLog(value: unknown): { tabId?: string; clear: boolean; filter?: string } {
	const input = object(value);
	if (input.filter !== undefined && (typeof input.filter !== "string" || input.filter.length > 500)) throw new Error("Invalid filter.");
	return { clear: flag(input, "clear"), ...withTab(tabId(input.tabId)), ...(input.filter ? { filter: input.filter as string } : {}) };
}
export function validateUserBrowserUpload(value: unknown): UserBrowserUpload {
	const input = object(value), paths = input.paths;
	if (!Array.isArray(paths) || !paths.length || paths.length > browserAgentDefaults.uploadFiles || paths.some(item => typeof item !== "string" || !item || item.length > 4096 || hasControl(item))) throw new Error(`upload needs paths: 1 to ${browserAgentDefaults.uploadFiles} absolute file paths.`);
	return { ...validateUserBrowserTarget(input), paths: paths as string[] };
}
const label = (value: unknown, key: string) => { if (value === undefined) return undefined; if (typeof value !== "string" || !value.trim() || value.length > 200 || hasControl(value)) throw new Error(`Invalid ${key}.`); return value.trim(); };
/** Each step is checked as its own tool's arguments would be, so a run fails before it starts rather than halfway. */
export function validateUserBrowserRun(value: unknown): UserBrowserRun {
	const input = object(value), steps = input.steps;
	// No cap on how many: the run stops at the first failure and only acts on the sites it was approved for.
	if (!Array.isArray(steps) || !steps.length) throw new Error("Pass steps: at least one action.");
	const checked = steps.map((raw, index) => {
		try {
			const step = object(raw), action = step.action as UserBrowserStep["action"];
			if (!userBrowserStepActions.includes(action)) throw new Error(`Invalid action; use ${userBrowserStepActions.join(", ")}.`);
			if (step.tabId !== undefined) throw new Error("Steps act on the run's tab; pass tabId on the run.");
			const name = label(step.name, "name"), role = label(step.role, "role"), targetName = label(step.targetName, "targetName");
			if (name && (step.ref !== undefined || step.selector !== undefined)) throw new Error("Pass one of name, ref or selector.");
			if (targetName && (step.targetRef !== undefined || step.targetSelector !== undefined)) throw new Error("Pass one of targetName, targetRef or targetSelector.");
			// A name stands in for a ref while the step is checked; it is looked up when the step runs.
			const shape: Record<string, unknown> = { ...step, ...(name ? { ref: "e1" } : {}), ...(targetName ? { targetRef: "e1" } : {}) };
			delete shape.name; delete shape.role; delete shape.targetName;
			const named = { ...(name ? { name } : {}), ...(role ? { role } : {}), ...(targetName ? { targetName } : {}) };
			const unnamed = (checkedStep: object) => { const copy = { ...checkedStep } as Record<string, unknown>; if (name) delete copy.ref; if (targetName) delete copy.targetRef; return copy; };
			switch (action) {
				case "open": { const open = validateUserBrowserOpen(shape); if (open.browser || open.tabId || open.newTab) throw new Error("open steps navigate the run's tab."); return { action, ...open }; }
				case "click": return { action, ...unnamed(validateUserBrowserClick(shape)), ...named };
				case "type": return { action, ...unnamed(validateUserBrowserType(shape)), ...named };
				case "wait_for": { if (name || role) throw new Error("wait_for takes ref, selector, text or url."); return { action, ...validateUserBrowserWait(shape) }; }
				case "snapshot": return { action, ...validateUserBrowserSnapshot(shape) };
				default: return { ...unnamed(validateUserBrowserAct(shape)), action, ...named };
			}
		} catch (error) { throw new Error(`Step ${index + 1}: ${error instanceof Error ? error.message : "invalid."}`, { cause: error }); }
	});
	const max = input.maxCharacters;
	if (max !== undefined && (typeof max !== "number" || !Number.isInteger(max) || max < 100 || max > browserAgentDefaults.maxSnapshotCharacters)) throw new Error(`Invalid maxCharacters; use 100 to ${browserAgentDefaults.maxSnapshotCharacters}.`);
	return { steps: checked as UserBrowserStep[], snapshot: input.snapshot === undefined ? true : flag(input, "snapshot"), maxCharacters: (max as number | undefined) ?? 8000, ...withTab(tabId(input.tabId)) };
}
export function validateUserBrowserHandoff(value: unknown): UserBrowserHandoff {
	const input = object(value);
	if (typeof input.reason !== "string" || !input.reason.trim() || input.reason.length > userBrowserDefaults.reasonLength || hasControl(input.reason)) throw new Error(`Say what the person should do in reason (up to ${userBrowserDefaults.reasonLength} characters, one line).`);
	return { reason: input.reason.trim(), ...withTab(tabId(input.tabId)) };
}

/**
 * "Allow on this site for this chat": approving a browser action can cover the rest of the chat's actions on that site, so
 * a task on one site asks once rather than at every click. It covers acting on pages only; evaluate (any script) and
 * upload (the person's files) ask every time.
 */
export const userBrowserSiteTools: ReadonlySet<string> = new Set(["user_browser_open", "user_browser_click", "user_browser_type", "user_browser_act", "user_browser_run"]);
export const userBrowserSiteRule = (site: string) => `user_browser_site:${site}`;
/** A page's site for approvals: its host (and a port other than the default), without www. */
export function userBrowserSite(url: string): string | undefined {
	try {
		const parsed = new URL(url);
		if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return undefined;
		return parsed.host.toLowerCase().replace(/^www\./, "");
	} catch { return undefined; }
}
/**
 * Whether a call is already allowed by an earlier "allow on this site", and otherwise the lasting choice to offer with
 * its approval (only when the call touches one site). granted says whether the chat holds a rule.
 */
export async function userBrowserApproval(tools: Pick<UserBrowserTools, "sites" | "blocked"> | undefined, name: string, args: unknown, granted: (rule: string) => boolean): Promise<{ approve?: true; always?: { label: string; rule: string } }> {
	if (!tools || !userBrowserSiteTools.has(name)) return {};
	// A call to a site the person doesn't allow is refused before it does anything; asking about it first would be noise.
	if (tools.blocked(name, args)) return { approve: true };
	const sites = await tools.sites(name, args).catch(() => [] as string[]);
	if (sites.length && sites.every(site => granted(userBrowserSiteRule(site)))) return { approve: true };
	return sites.length === 1 ? { always: { label: `Allow actions on ${sites[0]} in your browser for the rest of this chat`, rule: userBrowserSiteRule(sites[0]) } } : {};
}

/** Query parameters whose values look like secrets are masked in captured addresses. */
const secretParameter = /(^|[_-])(token|key|secret|password|passwd|pwd|auth|code|session|sig|signature|credential|otp)s?($|[_-])/i;
export function redactUrl(url: string): string {
	try {
		const parsed = new URL(url);
		if (parsed.username || parsed.password) { parsed.username = parsed.username ? "redacted" : ""; parsed.password = parsed.password ? "redacted" : ""; }
		for (const key of [...parsed.searchParams.keys()]) if (secretParameter.test(key) || key.toLowerCase() === "access_token") parsed.searchParams.set(key, "redacted");
		return parsed.toString().slice(0, 2000);
	} catch { return url.slice(0, 2000); }
}
