// Your browser's settings and its allowed-sites rule, kept free of imports so browserPreferences.ts can use them.

/**
 * Settings → Browser → Your browser. allowedSites empty means any site; idleCloseMinutes 0 never closes idle agent tabs.
 * otherApps lets agents outside Phaseo (Claude Code, Cursor…) use Your browser as an MCP server: off, read (read pages and
 * hand steps to the person) or act (also open, click, type and run steps; never scripts or uploads).
 * nativeAgents gives Your browser to chats run by agents that bring their own tools (Claude, ChatGPT through Codex, and the
 * other agent apps), not just Phaseo's own agent, which runs every API model. Off by default: those agents have browser tools of their own.
 */
export type YourBrowserPreferences = { allowedSites: string[]; idleCloseMinutes: number; collapseGroups: boolean; otherApps: YourBrowserOtherApps; nativeAgents: boolean };
export const yourBrowserOtherApps = ["off", "read", "act"] as const;
export type YourBrowserOtherApps = typeof yourBrowserOtherApps[number];
export const defaultYourBrowserPreferences: YourBrowserPreferences = { allowedSites: [], idleCloseMinutes: 10, collapseGroups: true, otherApps: "off", nativeAgents: false };
export const yourBrowserIdleChoices = [0, 5, 10, 30, 60] as const;
export const yourBrowserLimits = { sites: 100, site: 253 };

/** A site the person allows: a hostname (github.com also allows its subdomains), optionally written *.github.com. */
export function normalizeAllowedSite(value: string): string | undefined {
	let site = value.trim().toLowerCase();
	if (!site) return undefined;
	if (/^[a-z][a-z0-9+.-]*:\/\//.test(site)) { try { site = new URL(site).hostname; } catch { return undefined; } }
	site = site.replace(/^\*\./, "").replace(/\/.*$/, "").replace(/\.$/, "");
	if (site.length > yourBrowserLimits.site || !/^(localhost|[a-z0-9-]+(\.[a-z0-9-]+)+|\[[0-9a-f:]+\]|\d{1,3}(\.\d{1,3}){3})(:\d{1,5})?$/.test(site)) return undefined;
	return site;
}
/** Whether an address is on an allowed site; with no sites listed every http and https address is. */
export function siteAllowed(url: string, sites: readonly string[]): boolean {
	let parsed: URL;
	try { parsed = new URL(url); } catch { return false; }
	if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return url === "about:blank";
	if (!sites.length) return true;
	const host = parsed.hostname.toLowerCase(), hostPort = parsed.port ? `${host}:${parsed.port}` : host;
	return sites.some(site => site.includes(":") && !site.startsWith("[") ? hostPort === site : host === site || host.endsWith(`.${site}`));
}

export function validateYourBrowserPreferences(value: unknown): YourBrowserPreferences {
	if (value === undefined) return { ...defaultYourBrowserPreferences, allowedSites: [] };
	if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("Invalid Your browser settings.");
	const input = value as Record<string, unknown>;
	const sites = input.allowedSites ?? [];
	if (!Array.isArray(sites) || sites.length > yourBrowserLimits.sites || sites.some(site => typeof site !== "string")) throw new Error(`List up to ${yourBrowserLimits.sites} allowed sites.`);
	const allowedSites: string[] = [];
	for (const site of sites as string[]) {
		const normalized = normalizeAllowedSite(site);
		if (!normalized) throw new Error(`${JSON.stringify(site.slice(0, 80))} is not a site; enter a hostname like github.com.`);
		if (!allowedSites.includes(normalized)) allowedSites.push(normalized);
	}
	const idle = input.idleCloseMinutes ?? defaultYourBrowserPreferences.idleCloseMinutes;
	if (!(yourBrowserIdleChoices as readonly unknown[]).includes(idle)) throw new Error("Choose when idle agent tabs close.");
	const collapse = input.collapseGroups ?? defaultYourBrowserPreferences.collapseGroups;
	if (typeof collapse !== "boolean") throw new Error("Invalid tab group setting.");
	const otherApps = input.otherApps ?? defaultYourBrowserPreferences.otherApps;
	if (!(yourBrowserOtherApps as readonly unknown[]).includes(otherApps)) throw new Error("Choose what other apps may do in your browser.");
	const nativeAgents = input.nativeAgents ?? defaultYourBrowserPreferences.nativeAgents;
	if (typeof nativeAgents !== "boolean") throw new Error("Invalid Claude and ChatGPT chats setting.");
	return { allowedSites, idleCloseMinutes: idle as number, collapseGroups: collapse, otherApps: otherApps as YourBrowserOtherApps, nativeAgents };
}
