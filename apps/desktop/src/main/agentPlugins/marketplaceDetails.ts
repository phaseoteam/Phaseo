/**
 * What a marketplace entry doesn't say about itself: its logo and author. Catalogues rarely carry either, but the plugin's own
 * manifest usually does (Codex `interface.logo` and `developerName`, Cursor `logo`, Agent Plugins `assets/icon.*`), so this
 * reads that manifest straight from GitHub, without cloning, for the entries someone is looking at.
 */
import { compatibilityManifests, parseAgentPluginManifest, parseCompatibilityManifest, type PluginManifest } from "./manifest";
import { iconType } from "./loader";
import type { MarketplaceEntry, MarketplaceSource } from "./marketplaces";

export type EntryDetails = { logo?: string; author?: string; displayName?: string };
const maximumManifest = 256 * 1024, maximumSvg = 48 * 1024;

/** `owner` and `repo` of a github.com Git URL. */
export function githubParts(url: string) {
	const match = /^https:\/\/github\.com\/([A-Za-z0-9-]{1,39})\/([A-Za-z0-9._-]{1,100}?)(?:\.git)?\/?$/.exec(url);
	return match ? { owner: match[1], repo: match[2] } : undefined;
}
/** What identifies the files details came from, so a new pin or path is looked up again. */
export const detailsPin = (entry: MarketplaceEntry) => entry.pluginSource ? ["2", entry.pluginSource.url, entry.pluginSource.path ?? "", entry.pluginSource.sha ?? entry.pluginSource.ref ?? ""].join("|") : "";

/** A path inside the plugin folder, or undefined when it would leave it. */
function pluginPath(value: string) {
	const clean = value.replace(/^\.\/+/, "");
	return !clean || clean.startsWith("/") || /^[A-Za-z]:/.test(clean) || clean.split("/").some(part => part === ".." || !part) || /[\\\0?#]/.test(clean) ? undefined : clean;
}

export async function fetchEntryDetails(entry: MarketplaceEntry, marketplace: MarketplaceSource, fetcher: typeof fetch, signal: AbortSignal): Promise<EntryDetails> {
	const source = entry.pluginSource, repository = source && githubParts(source.url);
	if (!source || !repository) return {};
	const ref = source.sha ?? source.ref ?? "HEAD";
	const base = `https://raw.githubusercontent.com/${repository.owner}/${repository.repo}/${ref.split("/").map(encodeURIComponent).join("/")}/${source.path ? `${source.path.split("/").map(encodeURIComponent).join("/")}/` : ""}`;
	const get = async (file: string, limit: number) => {
		const response = await fetcher(`${base}${file.split("/").map(encodeURIComponent).join("/")}`, { signal: AbortSignal.any([signal, AbortSignal.timeout(15_000)]) });
		if (response.status === 404) return undefined;
		if (!response.ok) throw new Error(`GitHub answered ${response.status}.`);
		const text = await response.text();
		return text.length > limit ? undefined : text;
	};

	// The manifest this marketplace's own app reads first, then the open format, then the other apps'.
	const preferred = marketplace.manifest?.startsWith(".cursor-plugin/") ? ".cursor-plugin/plugin.json" : marketplace.manifest?.startsWith(".claude-plugin/") ? ".claude-plugin/plugin.json" : ".codex-plugin/plugin.json";
	const order = [preferred, "plugin.json", ...compatibilityManifests.map(value => value.path).filter(value => value !== preferred)];
	let manifest: PluginManifest | undefined;
	for (const file of order) {
		const text = await get(file, maximumManifest); if (text === undefined) continue;
		const compatibility = compatibilityManifests.find(value => value.path === file);
		const parsed = compatibility ? parseCompatibilityManifest(text, compatibility.format) : parseAgentPluginManifest(text);
		if ("value" in parsed) { manifest = parsed.value; break; }
	}

	const details: EntryDetails = { ...(manifest?.author ? { author: manifest.author.slice(0, 200) } : {}), ...(manifest && manifest.displayName !== manifest.name && manifest.displayName.length <= 200 ? { displayName: manifest.displayName } : {}) };
	const named = manifest?.format === "agent-plugins" ? "assets/icon.svg" : manifest?.logo;
	if (named && /^https:\/\//.test(named)) {
		try { const url = new URL(named); if (!url.username && !url.password && iconType(url.pathname.toLowerCase()) && !url.pathname.toLowerCase().endsWith(".svg")) details.logo = url.href; } catch { /* Not a URL. */ }
	} else if (named) {
		const file = pluginPath(named), type = file && iconType(file.toLowerCase());
		if (file && type === "image/svg+xml") {
			// raw.githubusercontent.com serves SVG as text, which an <img> won't show; a small one is inlined instead.
			const text = await get(file, maximumSvg);
			if (text && /^\s*(?:<\?xml[^>]*>\s*)?(?:<!--[\s\S]*?-->\s*)*<svg[\s>]/i.test(text)) details.logo = `data:image/svg+xml;base64,${Buffer.from(text).toString("base64")}`;
		} else if (file && type) details.logo = `${base}${file.split("/").map(encodeURIComponent).join("/")}`;
	}
	// Agent Plugins icons are PNG first; the SVG above is tried only because it can be checked without a second request.
	if (!details.logo && manifest?.format === "agent-plugins") details.logo = `${base}assets/icon.png`;
	// No logo of its own: a plugin from another organisation's repository shows that organisation's GitHub picture.
	const marketplaceOwner = marketplace.repository.split("/")[0].toLowerCase();
	if (!details.logo && repository.owner.toLowerCase() !== marketplaceOwner) details.logo = `https://github.com/${repository.owner}.png?size=96`;
	return details;
}
