import { describe, expect, it } from "vitest";
import { agentBrowsers, defaultBrowserPreferences, validateBrowserPreferences } from "./browserPreferences";
import { redactUrl, validateUserBrowserClick, validateUserBrowserRun, validateUserBrowserUpload, validateUserBrowserAct, validateUserBrowserHandoff, validateUserBrowserOpen, validateUserBrowserTarget, validateUserBrowserWait } from "./userBrowser";
import { normalizeAllowedSite, siteAllowed, validateYourBrowserPreferences } from "./yourBrowser";

describe("allowed sites", () => {
	it("normalises hostnames, wildcards and pasted addresses", () => {
		expect(normalizeAllowedSite(" GitHub.com ")).toBe("github.com");
		expect(normalizeAllowedSite("*.linear.app")).toBe("linear.app");
		expect(normalizeAllowedSite("https://app.example.com/path?q=1")).toBe("app.example.com");
		expect(normalizeAllowedSite("localhost:3000")).toBe("localhost:3000");
		expect(normalizeAllowedSite("not a site")).toBeUndefined();
		expect(normalizeAllowedSite("")).toBeUndefined();
	});
	it("allows subdomains and exact ports, and only web addresses", () => {
		const sites = ["github.com", "localhost:3000"];
		expect(siteAllowed("https://github.com/x", sites)).toBe(true);
		expect(siteAllowed("https://gist.github.com/x", sites)).toBe(true);
		expect(siteAllowed("https://evilgithub.com/", sites)).toBe(false);
		expect(siteAllowed("http://localhost:3000/a", sites)).toBe(true);
		expect(siteAllowed("http://localhost:4000/a", sites)).toBe(false);
		expect(siteAllowed("file:///etc/passwd", [])).toBe(false);
		expect(siteAllowed("https://anything.test/", [])).toBe(true);
		expect(siteAllowed("about:blank", sites)).toBe(true);
	});
});

describe("user_browser_run arguments", () => {
	it("checks every step before any runs", () => {
		expect(validateUserBrowserRun({ steps: [{ action: "type", name: "Email", text: "a" }, { action: "click", ref: "e3" }] })).toEqual({ steps: [{ action: "type", name: "Email", text: "a", clear: false, submit: false, timeoutMs: 15000 }, { action: "click", ref: "e3", timeoutMs: 15000 }], snapshot: true, maxCharacters: 8000 });
		expect(validateUserBrowserRun({ steps: [{ action: "drag", name: "Card", targetName: "Done" }], snapshot: false }).steps[0]).toEqual({ action: "drag", name: "Card", targetName: "Done", timeoutMs: 15000 });
		expect(() => validateUserBrowserRun({ steps: [] })).toThrow("at least one");
		expect(validateUserBrowserRun({ steps: Array.from({ length: 200 }, () => ({ action: "press", key: "a" })) }).steps).toHaveLength(200);
		expect(() => validateUserBrowserRun({ steps: [{ action: "click", name: "Send" }, { action: "evaluate", expression: "1" }] })).toThrow("Step 2: Invalid action");
		expect(() => validateUserBrowserRun({ steps: [{ action: "click", name: "Send", ref: "e1" }] })).toThrow("Step 1: Pass one of name, ref or selector");
		expect(() => validateUserBrowserRun({ steps: [{ action: "click", tabId: "chrome:1", ref: "e1" }] })).toThrow("pass tabId on the run");
		expect(() => validateUserBrowserRun({ steps: [{ action: "open", url: "file:///etc/passwd" }] })).toThrow("Step 1:");
		expect(() => validateUserBrowserRun({ steps: [{ action: "type", name: "Email" }] })).toThrow("Step 1: Invalid text");
	});
	it("checks uploads and drags", () => {
		expect(validateUserBrowserUpload({ ref: "e2", paths: ["C:/a.pdf"] })).toEqual({ ref: "e2", paths: ["C:/a.pdf"], timeoutMs: 15000 });
		expect(() => validateUserBrowserUpload({ ref: "e2", paths: [] })).toThrow("upload needs paths");
		expect(validateUserBrowserAct({ action: "drag", ref: "e1", targetSelector: "#bin" })).toMatchObject({ ref: "e1", targetSelector: "#bin" });
		expect(() => validateUserBrowserAct({ action: "drag", ref: "e1" })).toThrow("drag needs targetRef or targetSelector");
	});
});

describe("preferences", () => {
	it("defaults to both browsers and fills Your browser's settings for older saves", () => {
		const saved = validateBrowserPreferences({ openLinksIn: "phaseo", agentTools: true });
		expect(saved.agentBrowser).toBe("both");
		expect(saved.yourBrowser).toEqual({ allowedSites: [], idleCloseMinutes: 10, collapseGroups: true, otherApps: "off", nativeAgents: false });
		expect(validateBrowserPreferences(undefined)).toEqual({ ...defaultBrowserPreferences, yourBrowser: { allowedSites: [], idleCloseMinutes: 10, collapseGroups: true, otherApps: "off", nativeAgents: false }, profiles: [] });
	});
	it("rejects unknown choices and bad sites", () => {
		expect(() => validateBrowserPreferences({ agentBrowser: "firefox" })).toThrow("Choose which browser");
		expect(() => validateYourBrowserPreferences({ allowedSites: ["nope nope"] })).toThrow("is not a site");
		expect(() => validateYourBrowserPreferences({ idleCloseMinutes: 7 })).toThrow("idle");
		expect(validateYourBrowserPreferences({ allowedSites: ["GitHub.com", "github.com", "*.linear.app"] }).allowedSites).toEqual(["github.com", "linear.app"]);
	});
	it("offers built-in, yours or both, and nothing when browser tools are off", () => {
		expect(agentBrowsers({ agentTools: true, agentBrowser: "builtin" })).toEqual({ builtin: true, yours: false });
		expect(agentBrowsers({ agentTools: true, agentBrowser: "yours" })).toEqual({ builtin: false, yours: true });
		expect(agentBrowsers({ agentTools: true, agentBrowser: "both" })).toEqual({ builtin: true, yours: true });
		expect(agentBrowsers({ agentTools: true, agentBrowser: "both" }, { agentBrowserTools: false })).toEqual({ builtin: false, yours: false });
		expect(agentBrowsers({ agentTools: false, agentBrowser: "both" }, { agentBrowserTools: true })).toEqual({ builtin: true, yours: true });
	});
	it("gives Your browser to Phaseo's own agent, and to Claude, Codex and other agent apps only when allowed", () => {
		const both = { agentTools: true, agentBrowser: "both" as const, yourBrowser: { nativeAgents: false } };
		expect(agentBrowsers(both, undefined, "phaseo")).toEqual({ builtin: true, yours: true });
		expect(agentBrowsers(both, undefined, "claude")).toEqual({ builtin: true, yours: false });
		expect(agentBrowsers(both, undefined, "codex")).toEqual({ builtin: true, yours: false });
		expect(agentBrowsers({ ...both, agentBrowser: "yours" }, undefined, "codex")).toEqual({ builtin: false, yours: false });
		expect(agentBrowsers({ ...both, yourBrowser: { nativeAgents: true } }, undefined, "claude")).toEqual({ builtin: true, yours: true });
		expect(() => validateYourBrowserPreferences({ nativeAgents: "yes" })).toThrow("Claude and ChatGPT");
	});
});

describe("tool arguments", () => {
	it("takes a ref or a selector, never both", () => {
		expect(validateUserBrowserTarget({ ref: "e12" })).toEqual({ ref: "e12", timeoutMs: 15_000 });
		expect(validateUserBrowserTarget({ selector: "#go", tabId: "edge:42" })).toEqual({ selector: "#go", tabId: "edge:42", timeoutMs: 15_000 });
		expect(() => validateUserBrowserTarget({ ref: "e1", selector: "#a" })).toThrow("not both");
		expect(() => validateUserBrowserTarget({ ref: "12" })).toThrow("Invalid ref");
		expect(() => validateUserBrowserTarget({})).toThrow("Pass ref");
		expect(() => validateUserBrowserTarget({ ref: "e1", tabId: "../1" })).toThrow("Invalid tabId");
		expect(validateUserBrowserClick({ ref: "e2", clicks: 2 })).toEqual({ ref: "e2", clicks: 2, timeoutMs: 15_000 });
		expect(validateUserBrowserClick({ ref: "e2", button: "right" })).toEqual({ ref: "e2", button: "right", timeoutMs: 15_000 });
		expect(validateUserBrowserClick({ ref: "e2", clicks: 1, button: "left" })).toEqual({ ref: "e2", timeoutMs: 15_000 });
		expect(() => validateUserBrowserClick({ ref: "e2", clicks: 3 })).toThrow("Invalid clicks");
		expect(() => validateUserBrowserClick({ ref: "e2", button: "middle" })).toThrow("Invalid button");
		expect(() => validateUserBrowserClick({ ref: "e2", clicks: 2, button: "right" })).toThrow("not both");
		expect(validateUserBrowserRun({ steps: [{ action: "click", name: "Report.xlsx", clicks: 2 }] }).steps).toEqual([{ action: "click", name: "Report.xlsx", clicks: 2, timeoutMs: 15_000 }]);
	});
	it("opens only web addresses", () => {
		expect(validateUserBrowserOpen({ url: "https://example.com", browser: "chrome-2" })).toMatchObject({ url: "https://example.com/", browser: "chrome-2" });
		expect(() => validateUserBrowserOpen({ url: "file:///c:/x" })).toThrow();
		expect(() => validateUserBrowserOpen({ url: "https://a.test", tabId: "chrome:1", newTab: true })).toThrow("not both");
	});
	it("checks each action's own arguments", () => {
		expect(validateUserBrowserAct({ action: "dialog", accept: false })).toMatchObject({ action: "dialog", accept: false });
		expect(() => validateUserBrowserAct({ action: "dialog" })).toThrow("accept");
		expect(validateUserBrowserAct({ action: "press", key: "Enter", modifiers: ["Shift"] })).toMatchObject({ key: "Enter", modifiers: ["Shift"] });
		expect(() => validateUserBrowserAct({ action: "scroll" })).toThrow("deltaX or deltaY");
		expect(() => validateUserBrowserAct({ action: "fling" })).toThrow("Invalid action");
		expect(() => validateUserBrowserWait({})).toThrow("Pass ref, selector, text or url");
	});
	it("needs a one-line reason to hand a tab back", () => {
		expect(validateUserBrowserHandoff({ reason: " Sign in to GitHub " })).toEqual({ reason: "Sign in to GitHub" });
		expect(() => validateUserBrowserHandoff({ reason: "a\nb" })).toThrow("reason");
		expect(() => validateUserBrowserHandoff({})).toThrow("reason");
	});
});

describe("redactUrl", () => {
	it("masks secret-looking parameters and credentials", () => {
		expect(redactUrl("https://u:p@api.test/cb?code=abc&state=1&access_token=x&page=2")).toBe("https://redacted:redacted@api.test/cb?code=redacted&state=1&access_token=redacted&page=2");
		expect(redactUrl("https://api.test/x?api_key=1&keyword=hello")).toBe("https://api.test/x?api_key=redacted&keyword=hello");
	});
});
