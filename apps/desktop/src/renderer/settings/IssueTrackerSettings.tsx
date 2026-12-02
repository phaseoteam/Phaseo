import { useEffect, useState, type FormEvent } from "react";
import { Trash2 } from "lucide-react";
import type { IssueTrackerConnectRequest, IssueTrackerSettings as Settings } from "../../shared/issueTrackers";
import { showToast } from "../components/ui/toast";
import { errorText } from "../app/workspace";
import { SettingsButton, SettingsField, SettingsNote, SettingsPageLayout, SettingsRow, SettingsSection, settingsInput } from "./SettingsLayout";

/** Settings ▸ Issue trackers: Linear workspaces and Jira Cloud sites for the Issues page. GitHub issues come from each project's repository through GitHub CLI. */
export function IssueTrackerSettings() {
	const api = window.phaseoDesktop?.workspace;
	const [settings, setSettings] = useState<Settings>();
	const [error, setError] = useState<string>();
	useEffect(() => { if (api) void api.issueTrackers().then(setSettings, reason => setError(errorText(reason))); }, [api]);
	const connect = async (request: IssueTrackerConnectRequest) => {
		if (!api) return false;
		try { setSettings(await api.connectIssueTracker(request)); setError(undefined); showToast("success", "Connected"); return true; } catch (reason) { setError(errorText(reason)); return false; }
	};
	const disconnect = async (id: string) => {
		if (!api) return;
		try { setSettings(await api.disconnectIssueTracker(id)); setError(undefined); showToast("success", "Disconnected"); } catch (reason) { setError(errorText(reason)); }
	};
	const accounts = settings?.accounts ?? [];
	return <SettingsPageLayout title="Issue trackers" description="Where the Issues page reads issues. GitHub issues come from each project's repository through GitHub CLI; connect Linear workspaces and Jira Cloud sites here.">
		{error && <SettingsNote role="alert" tone="error" className="px-0.5 py-0">{error}</SettingsNote>}
		<SettingsSection title="Linear" description="Create a personal API key in Linear under Settings, Security and access. Each key connects one workspace; add one for each workspace you use.">
			{accounts.filter(account => account.kind === "linear").map(account => <SettingsRow key={account.id} title={account.name} description={`linear.app/${account.site}${account.user ? `, signed in as ${account.user}` : ""}. Connected ${new Date(account.savedAt).toLocaleDateString()}.`} control={<SettingsButton variant="danger" onClick={() => void disconnect(account.id)}><Trash2 />Disconnect</SettingsButton>} />)}
			<LinearForm onConnect={connect} />
		</SettingsSection>
		<SettingsSection title="Jira Cloud" description="Create an API token at id.atlassian.com under Security, then enter it with your site and the email you sign in with.">
			{accounts.filter(account => account.kind === "jira").map(account => <SettingsRow key={account.id} title={new URL(account.site).hostname} description={`${account.user ? `Signed in as ${account.user}. ` : ""}Connected ${new Date(account.savedAt).toLocaleDateString()}.`} control={<SettingsButton variant="danger" onClick={() => void disconnect(account.id)}><Trash2 />Disconnect</SettingsButton>} />)}
			<JiraForm onConnect={connect} />
		</SettingsSection>
	</SettingsPageLayout>;
}

function LinearForm({ onConnect }: { onConnect: (request: IssueTrackerConnectRequest) => Promise<boolean> }) {
	const [apiKey, setApiKey] = useState(""), [busy, setBusy] = useState(false);
	const submit = async (event: FormEvent) => {
		event.preventDefault();
		if (busy || !apiKey.trim()) return;
		setBusy(true);
		if (await onConnect({ kind: "linear", apiKey })) setApiKey("");
		setBusy(false);
	};
	return <form onSubmit={event => void submit(event)} className="flex items-end gap-3 px-4 py-3.5">
		<div className="min-w-0 flex-1"><SettingsField label="API key"><input type="password" value={apiKey} onChange={event => setApiKey(event.target.value)} placeholder="lin_api_…" spellCheck={false} autoComplete="off" className={settingsInput} /></SettingsField></div>
		<SettingsButton type="submit" variant="primary" disabled={busy || !apiKey.trim()}>{busy ? "Connecting…" : "Connect"}</SettingsButton>
	</form>;
}

function JiraForm({ onConnect }: { onConnect: (request: IssueTrackerConnectRequest) => Promise<boolean> }) {
	const [site, setSite] = useState(""), [email, setEmail] = useState(""), [token, setToken] = useState(""), [busy, setBusy] = useState(false);
	const ready = site.trim() && email.trim() && token.trim();
	const submit = async (event: FormEvent) => {
		event.preventDefault();
		if (busy || !ready) return;
		setBusy(true);
		if (await onConnect({ kind: "jira", site, email, token })) { setSite(""); setEmail(""); setToken(""); }
		setBusy(false);
	};
	return <form onSubmit={event => void submit(event)} className="flex flex-col gap-3 px-4 py-3.5">
		<div className="grid gap-3 sm:grid-cols-3">
			<SettingsField label="Site"><input value={site} onChange={event => setSite(event.target.value)} placeholder="yourteam.atlassian.net" spellCheck={false} autoComplete="off" className={settingsInput} /></SettingsField>
			<SettingsField label="Atlassian email"><input type="email" value={email} onChange={event => setEmail(event.target.value)} autoComplete="off" className={settingsInput} /></SettingsField>
			<SettingsField label="API token"><input type="password" value={token} onChange={event => setToken(event.target.value)} spellCheck={false} autoComplete="off" className={settingsInput} /></SettingsField>
		</div>
		<div className="flex justify-end"><SettingsButton type="submit" variant="primary" disabled={busy || !ready}>{busy ? "Connecting…" : "Connect"}</SettingsButton></div>
	</form>;
}
