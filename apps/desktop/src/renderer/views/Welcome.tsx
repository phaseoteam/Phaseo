import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { Check, CircleAlert, Info, RotateCw } from "lucide-react";
import type { AgentInstallProgress, AgentSetupState, SetupHarness } from "../../shared/workspace";
import { errorText, usablePhaseoAccounts, useWorkspace } from "../app/workspace";
import { ScrollArea } from "../components/ui/scroll-area";
import { Alert, AlertDescription } from "../components/ui/alert";
import { HarnessLogo } from "../components/HarnessLogo";
import { PhaseoSignInForm } from "../components/PhaseoSignInForm";
import { cn } from "../lib/utils";

const names: Record<SetupHarness, string> = { claude: "Claude Code", codex: "Codex", antigravity: "Antigravity" };
const order: SetupHarness[] = ["claude", "codex", "antigravity"];
const megabytes = (bytes: number) => `${(bytes / 1_048_576).toFixed(1)} MB`;

/** What a running install is doing, in a few words. */
export function installText(progress: AgentInstallProgress | undefined, harness: SetupHarness) {
	if (!progress || progress.harness !== harness) return "Starting…";
	switch (progress.phase) {
		case "installing": return `Running the ${names[harness]} installer…`;
		case "downloading": return progress.downloadedBytes ? `Downloading ${megabytes(progress.downloadedBytes)}${progress.totalBytes ? ` of ${megabytes(progress.totalBytes)}` : ""}…` : "Downloading…";
		case "extracting": return "Unpacking…";
		case "verifying": return "Checking the installation…";
		default: return "Finishing…";
	}
}

/** The line under an agent's name: whether it is installed and signed in, its version, and which Antigravity copy runs. */
export function agentStateText(state: AgentSetupState | undefined) {
	if (!state) return "Checking…";
	if (state.checkFailed) return "Installed, couldn't check its version";
	if (!state.installed) return "Not installed";
	const version = state.version ? ` ${state.version}` : "";
	const copy = state.source === "managed" ? ", Phaseo's copy" : "";
	return state.signedIn ? `Signed in, version${version || " unknown"}${copy}` : `Installed${version}${copy}, not signed in`;
}

const button = (variant: "primary" | "outline" | "ghost") => cn("inline-flex h-8 shrink-0 items-center gap-1.5 rounded-md px-3 text-[13px] font-medium transition-colors disabled:pointer-events-none disabled:opacity-50 [&_svg]:size-3.5",
	variant === "primary" ? "bg-primary text-primary-foreground hover:bg-primary/85" : variant === "ghost" ? "text-muted-foreground hover:bg-muted hover:text-foreground" : "border border-border bg-background/40 hover:bg-muted");

function Row({ icon, name, status, action, children }: { icon: ReactNode; name: string; status: ReactNode; action?: ReactNode; children?: ReactNode }) {
	return <li className="flex flex-col gap-3 py-3.5" data-welcome-agent={name}>
		<div className="flex items-center gap-3">
			<span className="grid size-8 shrink-0 place-items-center rounded-md bg-muted [&_img]:size-4.5 [&_.harness-logo]:size-4.5">{icon}</span>
			<div className="min-w-0 flex-1">
				<div className="text-[13px] font-semibold">{name}</div>
				<div className="mt-0.5 text-xs text-muted-foreground">{status}</div>
			</div>
			{action && <div className="flex shrink-0 items-center gap-2">{action}</div>}
		</div>
		{children}
	</li>;
}

function Notice({ tone, children, inset = true }: { tone: "error" | "info"; children: ReactNode; inset?: boolean }) {
	return <Alert variant={tone === "error" ? "destructive" : "default"} className={cn("w-auto rounded-md px-3 py-2 text-xs", inset && "ml-11")}>
		{tone === "error" ? <CircleAlert /> : <Info />}
		<AlertDescription className={cn("text-xs", tone === "error" ? "text-destructive" : "text-muted-foreground")}>{children}</AlertDescription>
	</Alert>;
}

/**
 * The Welcome page: Claude Code, Codex and Antigravity, each with the one thing to do next (install, sign in or, for
 * Phaseo's Antigravity copy, update), and Phaseo's own sign-in. Shown while no agent is signed in, and from the app menu
 * and Settings → Accounts. Sign-in reuses the Accounts flows; every check and install runs in the main process.
 */
export function Welcome({ onClose }: { onClose: () => void }) {
	const { api, overview, setOverview, openSettings, openWelcome } = useWorkspace();
	const [states, setStates] = useState<AgentSetupState[]>();
	const [checking, setChecking] = useState(false);
	const [installing, setInstalling] = useState<SetupHarness>();
	const [progress, setProgress] = useState<AgentInstallProgress>();
	const [signingIn, setSigningIn] = useState<{ harness: SetupHarness; id: string }>();
	const [code, setCode] = useState("");
	const [errors, setErrors] = useState<Partial<Record<SetupHarness | "page", string>>>({});
	const [phaseoOpen, setPhaseoOpen] = useState(false);
	// Set on every mount, so React's development double mount leaves it true. Navigating away clears a request to see
	// this page in workspace.tsx (setSettings), not here.
	const mounted = useRef(false);
	useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
	const fail = (key: SetupHarness | "page", reason?: unknown) => setErrors(current => ({ ...current, [key]: reason === undefined ? undefined : errorText(reason) }));

	const check = useCallback(async () => {
		if (!api) return;
		setChecking(true); setErrors(current => ({ ...current, page: undefined }));
		try { const next = await api.agentSetup(); if (mounted.current) setStates(next); }
		catch (reason) { if (mounted.current) fail("page", reason); }
		finally { if (mounted.current) setChecking(false); }
	}, [api]);
	useEffect(() => {
		let active = true;
		void check();
		// An install started before this page opened (it was closed and opened again) keeps showing its progress.
		void api?.agentInstallStatus().then(status => { if (active && status && status.phase !== "done" && status.phase !== "failed") { setInstalling(status.harness); setProgress(status); } }, () => {});
		return () => { active = false; };
	}, [api, check]);
	useEffect(() => {
		if (!api || !installing) return;
		let active = true;
		const timer = setInterval(() => void api.agentInstallStatus().then(status => {
			if (!active || !status || status.harness !== installing) return;
			setProgress(status);
			if (status.phase === "done" || status.phase === "failed") { setInstalling(undefined); if (status.error) fail(status.harness, status.error); void check(); }
		}, () => {}), 500);
		return () => { active = false; clearInterval(timer); };
	}, [api, installing, check]);

	// Starting an install or sign-in here (openWelcome) keeps the page open once the first agent is ready, until it is closed.
	async function install(harness: SetupHarness, action: "install" | "update") {
		if (!api || installing) return;
		openWelcome(); fail(harness); setInstalling(harness); setProgress(undefined);
		try { await api.installAgent(harness, action); }
		catch (reason) { if (mounted.current) fail(harness, reason); }
		finally { if (mounted.current) { setInstalling(undefined); setProgress(undefined); void check(); } }
	}

	async function signIn(harness: SetupHarness) {
		if (!api || signingIn) return;
		openWelcome(); fail(harness);
		try {
			// An account waiting for its sign-in is used again; otherwise one is added, named for the agent.
			const waiting = (list: typeof overview.accounts) => list.filter(account => account.harness === harness && account.kind === "native" && !account.archived && !account.configured).at(-1);
			let account = waiting(overview.accounts);
			if (!account) { const next = await api.command({ type: "add-account", name: names[harness], harness, kind: "native" }); setOverview(next); account = waiting(next.accounts); }
			if (!account) throw new Error("Could not add the account. Try again in Settings → Accounts.");
			setSigningIn({ harness, id: account.id }); setCode("");
			setOverview(await api.signIn(account.id));
		} catch (reason) { if (mounted.current) fail(harness, reason); }
		finally { if (mounted.current) { setSigningIn(undefined); setCode(""); void check(); } }
	}
	async function submitCode() {
		if (!api || !signingIn || !code.trim()) return;
		try { await api.submitSignInCode(signingIn.id, code.trim()); setCode(""); } catch (reason) { fail(signingIn.harness, reason); }
	}

	const phaseoSignedIn = usablePhaseoAccounts(overview).length > 0;
	const anyReady = phaseoSignedIn || !!states?.some(state => state.installed && state.signedIn);
	const busy = !!installing || !!signingIn;

	function action(state: AgentSetupState | undefined, harness: SetupHarness) {
		if (installing === harness) return <><span className="text-xs text-muted-foreground" role="status">{installText(progress, harness)}</span><button type="button" className={button("outline")} onClick={() => void api?.cancelAgentInstall()}>Cancel</button></>;
		if (signingIn?.harness === harness) return <><span className="text-xs text-muted-foreground" role="status">Finish signing in in your browser…</span><button type="button" className={button("outline")} onClick={() => void api?.cancelSignIn(signingIn.id)}>Cancel</button></>;
		if (!state) return undefined;
		if (state.checkFailed) return <button type="button" className={button("outline")} disabled={checking || busy} onClick={() => void check()}>Check again</button>;
		if (!state.installed) return <button type="button" className={button("primary")} disabled={busy} onClick={() => void install(harness, "install")}>Install</button>;
		if (state.update?.required) return <button type="button" className={button("primary")} disabled={busy} onClick={() => void install(harness, "update")}>Update</button>;
		// An agy on PATH that can't report its version keeps Sign in; Phaseo's copy is the way out if that fails.
		const update = state.update && <button type="button" className={button("outline")} disabled={busy} onClick={() => void install(harness, "update")}>{state.source === "path" ? "Install Phaseo's copy" : "Update"}</button>;
		if (!state.signedIn) return <>{update}<button type="button" className={button("primary")} disabled={busy} onClick={() => void signIn(harness)}>Sign in</button></>;
		return <>{update}<span className="flex items-center gap-1 text-xs font-medium text-success"><Check className="size-3.5" />Ready</span></>;
	}

	return <ScrollArea className="h-full">
		<div className="welcome-page mx-auto flex w-full max-w-[640px] flex-col gap-8 px-8 pt-14 pb-16">
			<header className="flex items-end gap-4">
				<div className="min-w-0 flex-1">
					<h1 className="text-[26px] font-bold tracking-tight">Welcome to Phaseo</h1>
					<p className="mt-1.5 text-[13px] text-muted-foreground">Set up the agents your chats run on. Install one, sign in, and you're ready. You can change this later in Settings → Accounts.</p>
				</div>
				<button type="button" className={button("ghost")} disabled={checking || busy} onClick={() => void check()}><RotateCw className={checking ? "animate-spin" : undefined} />{checking ? "Checking…" : "Check again"}</button>
			</header>
			{errors.page && <Notice tone="error" inset={false}>{errors.page}</Notice>}
			<section aria-label="Coding agents" className="flex flex-col">
				<h2 className="text-[13.5px] font-bold">Coding agents</h2>
				<p className="mt-0.5 text-xs text-muted-foreground">Each uses your own subscription. Installs are for your user account only and never ask for administrator rights.</p>
				<ul className="mt-2 flex flex-col divide-y divide-border border-y border-border">
					{order.map(harness => {
						const state = states?.find(value => value.harness === harness);
						return <Row key={harness} icon={<HarnessLogo harness={harness} />} name={names[harness]} status={agentStateText(state)} action={action(state, harness)}>
							{harness === "antigravity" && signingIn?.harness === "antigravity" && <form className="ml-11 flex max-w-md items-end gap-2" aria-label="Antigravity sign-in code" onSubmit={event => { event.preventDefault(); void submitCode(); }}>
								<label className="flex flex-1 flex-col gap-1.5 text-xs font-medium text-muted-foreground">Code from the Google sign-in page
									<input value={code} onChange={event => setCode(event.target.value)} autoComplete="off" spellCheck={false} placeholder="Paste the code after signing in" className="h-8 w-full rounded-md border border-input bg-background/40 px-2.5 text-[13px] text-foreground outline-none placeholder:text-muted-foreground/70 focus:border-ring focus:ring-2 focus:ring-ring/20" />
								</label>
								<button type="submit" className={button("primary")} disabled={!code.trim()}>Continue</button>
							</form>}
							{state?.update?.required && !errors[harness] && <Notice tone="info">Antigravity {state.version} is older than Phaseo needs. Update installs {state.update.version ? `version ${state.update.version}` : "the latest version"} for Phaseo; it doesn't change other apps.</Notice>}
							{state?.notice && !state.update?.required && !errors[harness] && <Notice tone="info">{state.notice}</Notice>}
							{state?.checkFailed && state.error && !errors[harness] && <Notice tone="error">{state.error}</Notice>}
							{errors[harness] && <Notice tone="error">{errors[harness]}</Notice>}
						</Row>;
					})}
				</ul>
			</section>
			<section aria-label="Phaseo" className="flex flex-col">
				<h2 className="text-[13.5px] font-bold">Phaseo models</h2>
				<p className="mt-0.5 text-xs text-muted-foreground">Chat with hundreds of models from every major lab, billed to your Phaseo credits.</p>
				<ul className="mt-2 flex flex-col divide-y divide-border border-y border-border">
					<Row icon={<HarnessLogo harness="phaseo" />} name="Phaseo API" status={phaseoSignedIn ? "Signed in" : "Not signed in"}
						action={phaseoSignedIn ? <span className="flex items-center gap-1 text-xs font-medium text-success"><Check className="size-3.5" />Ready</span> : !phaseoOpen ? <button type="button" className={button("primary")} onClick={() => { openWelcome(); setPhaseoOpen(true); }}>Sign in</button> : undefined}>
						{phaseoOpen && !phaseoSignedIn && <div className="ml-11 max-w-sm"><PhaseoSignInForm onCancel={() => setPhaseoOpen(false)} onConnected={next => { setPhaseoOpen(false); setOverview(next); }} /></div>}
					</Row>
				</ul>
			</section>
			<footer className="flex items-center gap-3">
				<button type="button" className={button(anyReady ? "primary" : "outline")} onClick={onClose}>{anyReady ? "Start chatting" : "Skip for now"}</button>
				<button type="button" className={button("ghost")} onClick={() => openSettings("accounts")}>Open Accounts</button>
			</footer>
		</div>
	</ScrollArea>;
}
