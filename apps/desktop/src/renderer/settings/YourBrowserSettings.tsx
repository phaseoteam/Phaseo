import { useEffect, useState, type ReactNode } from "react";
import { Globe, Plug, Plus } from "lucide-react";
import { formatAgoShort } from "@phaseo/app-kit/format";
import type { BrowserPreferences } from "../../shared/browserPreferences";
import type { UserBrowserStatus } from "../../shared/userBrowser";
import { normalizeAllowedSite, yourBrowserIdleChoices, yourBrowserLimits, yourBrowserOtherApps, type YourBrowserOtherApps, type YourBrowserPreferences } from "../../shared/yourBrowser";
import { errorText } from "../app/workspace";
import { Select } from "../components/Select";
import { Switch } from "../components/ui/switch";
import { cn } from "../lib/utils";
import { HarnessLogo } from "../components/HarnessLogo";
import { SettingsButton, SettingsNote, SettingsRow, SettingsSection, settingsInput } from "./SettingsLayout";

/** The extension's status from the app, kept current while Settings is open. */
function useUserBrowserStatus() {
	const [status, setStatus] = useState<UserBrowserStatus>();
	const [error, setError] = useState("");
	useEffect(() => {
		const api = window.phaseoDesktop;
		if (!api) return;
		let live = true;
		api.userBrowser({ type: "status" }).then(value => { if (live) setStatus(value); }, reason => { if (live) setError(errorText(reason)); });
		const stop = api.onUserBrowserStatus(value => { if (live) setStatus(value); });
		return () => { live = false; stop(); };
	}, []);
	const run = async (command: Parameters<NonNullable<typeof window.phaseoDesktop>["userBrowser"]>[0]) => {
		const api = window.phaseoDesktop;
		if (!api) { setError("Open the desktop app to use your browser."); return; }
		setError("");
		try { const next = await api.userBrowser(command); setStatus(next); return next; } catch (reason) { setError(errorText(reason)); return undefined; }
	};
	return { status, error, run };
}

/** Minutes and seconds left on a pairing code. */
function useCountdown(until?: number) {
	const [now, setNow] = useState(() => Date.now());
	useEffect(() => { if (!until) return; const timer = setInterval(() => setNow(Date.now()), 1000); return () => clearInterval(timer); }, [until]);
	if (!until) return "";
	const left = Math.max(0, Math.round((until - now) / 1000));
	return `${Math.floor(left / 60)}:${String(left % 60).padStart(2, "0")}`;
}

const otherAppsLabels: Record<YourBrowserOtherApps, string> = { off: "Off", read: "Read pages", act: "Read and act" };
/** Whether a dotted version is older than another (0.2.0 < 0.3.0). */
const older = (version: string, than: string) => { const a = version.split(".").map(Number), b = than.split(".").map(Number); for (let index = 0; index < Math.max(a.length, b.length); index++) { const difference = (a[index] ?? 0) - (b[index] ?? 0); if (difference) return difference < 0; } return false; };
/** The MCP entry other apps need (Claude Code, Cursor and most clients read this shape). */
const otherAppsConfig = (url: string, token: string) => JSON.stringify({ mcpServers: { "phaseo-browser": { type: "http", url, headers: { Authorization: `Bearer ${token}` } } } }, null, 2);

/** The app's own logo where Phaseo has one. */
function AppMark({ name }: { name?: string }) {
	const harness = name === "Claude Code" ? "claude" : name === "Codex" ? "codex" : name === "Cursor" ? "cursor" : name === "OpenCode" ? "opencode" : undefined;
	return harness ? <HarnessLogo harness={harness} /> : <Plug aria-hidden className="size-4.5 text-muted-foreground" />;
}

/** One browser or app in a list: mark, name over a muted line, time on the right, and its action on hover or focus. */
function ConnectionRow({ mark, title, meta, time, action }: { mark: ReactNode; title: ReactNode; meta: ReactNode; time?: string; action: ReactNode }) {
	return <li className="group/connection flex min-h-12 items-center gap-3 rounded-md px-3 py-2 hover:bg-accent/60">
		<span className="grid size-5 shrink-0 place-items-center">{mark}</span>
		<span className="min-w-0 flex-1">
			<span className="block truncate text-sm">{title}</span>
			<span className="block truncate text-2xs text-muted-foreground">{meta}</span>
		</span>
		{time && <span className="shrink-0 text-2xs whitespace-nowrap text-muted-foreground tabular-nums group-focus-within/connection:hidden group-hover/connection:hidden">{time}</span>}
		<span className="hidden shrink-0 group-focus-within/connection:block group-hover/connection:block">{action}</span>
	</li>;
}

const idleLabel = (minutes: number) => minutes === 0 ? "Never" : minutes === 60 ? "After 1 hour" : `After ${minutes} minutes`;

/**
 * Settings → Browser → Your browser: agents in the person's own Chrome, Edge or Brave through Phaseo's extension. Set up
 * copies the extension out to load unpacked; pairing shows a code to type into the extension's toolbar popup.
 */
export function YourBrowserSettings({ browser, disabled, set }: { browser: BrowserPreferences; disabled: boolean; set: (next: Partial<BrowserPreferences>) => Promise<void> }) {
	const { status, error, run } = useUserBrowserStatus();
	const countdown = useCountdown(status?.pairing?.expiresAt);
	const yours = browser.yourBrowser;
	const setYours = (next: Partial<YourBrowserPreferences>) => set({ yourBrowser: { ...yours, ...next } });
	const [sitesDraft, setSitesDraft] = useState<string>();
	const sitesText = sitesDraft ?? yours.allowedSites.join("\n");
	const sitesLines = sitesText.split(/[\n,]/).map(line => line.trim()).filter(Boolean);
	const badSite = sitesLines.find(line => !normalizeAllowedSite(line));
	const tooMany = sitesLines.length > yourBrowserLimits.sites;
	const commitSites = () => {
		if (sitesDraft === undefined || badSite || tooMany) return;
		const sites = [...new Set(sitesLines.map(line => normalizeAllowedSite(line)!))];
		setSitesDraft(undefined);
		if (sites.join("\n") !== yours.allowedSites.join("\n")) void setYours({ allowedSites: sites });
	};
	const outdated = status?.extensionVersion ? status.browsers.filter(item => item.connected && item.version && older(item.version, status.extensionVersion!)) : [];
	const [copied, setCopied] = useState("");
	const connectApp = async () => {
		const next = await run({ type: "connect-app" });
		if (!next?.newApp || !next.otherApps) return;
		try { await navigator.clipboard.writeText(otherAppsConfig(next.otherApps.url, next.newApp.token)); setCopied(next.newApp.id); }
		catch { setCopied(""); }
	};
	return <SettingsSection title="Your browser" label="Your browser" description="Agents use your own Chrome, Edge or Brave, signed in as you. They only see tabs they open (in the background, in a tab group per chat) and tabs you lend with the Phaseo toolbar button. Sign-ins, codes sent to your phone and payment details they weren't given are handed back to you. A code a site emails you, they can read from your inbox.">
		{status && !status.available && <SettingsNote tone="muted">Your browser is still starting.</SettingsNote>}
		{status?.error && <SettingsNote tone="error" role="alert">{status.error}</SettingsNote>}
		<SettingsRow title="Extension" description={status?.extensionFolder
			? <>Copies the Phaseo extension to a folder and opens it. In your browser go to <code className="font-mono text-[11px]">chrome://extensions</code> (or <code className="font-mono text-[11px]">edge://extensions</code>), turn on Developer mode, choose Load unpacked and pick that folder.</>
			: "Copies the Phaseo extension to a folder you can load in your browser."}
			control={<SettingsButton disabled={disabled || !status?.available} onClick={() => void run({ type: "setup" })}>Set up extension</SettingsButton>} />
		<SettingsRow title="Browsers" description={status?.pairing
			? <>Click the Phaseo button in your browser's toolbar and enter <span className="font-mono text-sm font-semibold tracking-wider text-foreground">{status.pairing.code}</span>. The code works once and expires in {countdown}.</>
			: status?.browsers.length ? "Paired browsers connect whenever they're open." : "Pair each browser once with a one-time code, so only your browsers can connect to Phaseo."}
			control={status?.pairing
				? <SettingsButton variant="ghost" onClick={() => void run({ type: "cancel-pairing" })}>Cancel</SettingsButton>
				: <SettingsButton disabled={disabled || !status?.available} onClick={() => void run({ type: "pair" })}>Pair a browser</SettingsButton>}>
			{status && status.browsers.length > 0 && <ul aria-label="Paired browsers" className="-mx-3 -mb-1.5 grid">
				{status.browsers.map(item => <ConnectionRow key={item.keyId}
					mark={<Globe aria-hidden className={cn("size-4.5", item.connected ? "text-emerald-500" : "text-muted-foreground")} />}
					title={item.name[0]!.toUpperCase() + item.name.slice(1)}
					meta={item.connected ? `Connected${item.version ? `, extension ${item.version}` : ""}` : "Not connected. Open it and check the Phaseo extension is on."}
					time={`Paired ${formatAgoShort(item.pairedAt)}`}
					action={<SettingsButton variant="danger" disabled={disabled} onClick={() => void run({ type: "forget", keyId: item.keyId })}>Unpair</SettingsButton>} />)}
			</ul>}
		</SettingsRow>
		{outdated.length > 0 && <SettingsNote tone="muted">{outdated.map(item => item.name[0]!.toUpperCase() + item.name.slice(1)).join(", ")} {outdated.length === 1 ? "has" : "have"} an older Phaseo extension ({outdated[0]!.version}; this app ships {status!.extensionVersion}). Choose Set up extension, then select Reload on the Phaseo extension in your browser's extensions page.</SettingsNote>}
		<SettingsRow title="Allowed sites" description={badSite ? <span className="text-destructive">{JSON.stringify(badSite.slice(0, 60))} isn't a site. Enter hostnames like github.com, one per line.</span> : tooMany ? <span className="text-destructive">List up to {yourBrowserLimits.sites} sites.</span> : "One hostname per line (github.com also allows its subdomains). Agent tabs that go anywhere else are sent back. Leave empty to allow any site. Lent tabs aren't limited."}
			control={<textarea aria-label="Allowed sites" aria-invalid={Boolean(badSite || tooMany)} disabled={disabled} rows={3} spellCheck={false} placeholder={"github.com\nlinear.app"} value={sitesText}
				className={cn(settingsInput, "h-auto w-64 resize-y py-1.5 font-mono text-xs", (badSite || tooMany) && "border-destructive")}
				onChange={event => setSitesDraft(event.target.value)} onBlur={commitSites} />} />
		<SettingsRow title="Collapse agent tab groups" description="Agent tabs open in a collapsed group, out of your way. Turn off to see them as they work."
			control={<Switch aria-label="Collapse agent tab groups" disabled={disabled} checked={yours.collapseGroups} onCheckedChange={value => void setYours({ collapseGroups: value })} />} />
		<SettingsRow title="Close idle agent tabs" description="Tabs an agent opened close after this long unused. Lent tabs stay open."
			control={<Select label="Close idle agent tabs" disabled={disabled} value={String(yours.idleCloseMinutes)} onValueChange={value => { const minutes = Number(value); if ((yourBrowserIdleChoices as readonly number[]).includes(minutes)) void setYours({ idleCloseMinutes: minutes }); }}
				options={yourBrowserIdleChoices.map(minutes => ({ value: String(minutes), label: idleLabel(minutes) }))} />} />
		<SettingsRow title="Agent app chats" description="Chats with API models always get Your browser. Turn this on to give it to chats run by agent apps you've signed in to with a subscription too. They have browser tools of their own, so it's off by default."
			control={<Switch aria-label="Agent app chats" disabled={disabled} checked={yours.nativeAgents} onCheckedChange={value => void setYours({ nativeAgents: value })} />} />
		<SettingsRow title="Other apps" description="Lets agents outside Phaseo, such as coding agents in your terminal or editor, use Your browser. Read pages lets them read tabs. Read and act also lets them open, click and type. They never run scripts or upload files. Their tabs open in a group named Phaseo: Other apps."
			control={<Select label="Other apps" disabled={disabled} value={yours.otherApps} onValueChange={value => { if ((yourBrowserOtherApps as readonly string[]).includes(value)) void setYours({ otherApps: value as YourBrowserOtherApps }).then(() => run({ type: "status" })); }}
				options={yourBrowserOtherApps.map(value => ({ value, label: otherAppsLabels[value] }))} />}>
			{yours.otherApps !== "off" && status?.otherApps && <ul aria-label="Connected apps" className="-mx-3 -mb-1.5 grid">
				{status.otherApps.apps.map(item => <ConnectionRow key={item.id} mark={<AppMark name={item.name} />}
					title={item.name ?? "Waiting for an app"}
					meta={item.name ? (item.version ? `Version ${item.version}` : "Connected") : copied === item.id ? "Copied. Paste it into the app's MCP settings." : "Paste the copied setup into the app's MCP settings."}
					time={item.lastUsed ? `Used ${formatAgoShort(item.lastUsed)}` : `Copied ${formatAgoShort(item.createdAt)}`}
					action={<SettingsButton variant="danger" disabled={disabled} onClick={() => void run({ type: "forget-app", id: item.id })}>Remove</SettingsButton>} />)}
				<li><button type="button" disabled={disabled} onClick={() => void connectApp()} className="flex w-full items-center gap-3 rounded-md px-3 py-2 text-left text-sm text-muted-foreground hover:bg-accent/60 hover:text-foreground disabled:opacity-50">
					<span className="grid size-5 shrink-0 place-items-center"><Plus aria-hidden className="size-4" /></span>Connect an app
				</button></li>
			</ul>}
		</SettingsRow>
		{error && <SettingsNote tone="error" role="alert">{error}</SettingsNote>}
	</SettingsSection>;
}
