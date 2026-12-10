// PROTOTYPE (PHA-615): "Try it" side chat on the model page. Chats with the model through the
// same /api/chat/text proxy Chat uses, shows the conversation as code, and hands the conversation
// to full Chat as a normal thread. On wide screens it docks beside the page and squeezes the
// content over; on phones it is a bottom sheet. English-only copy while we decide on the design.
import * as React from "react";
import { MessageSquare, ArrowUpRight, Code2, Loader2, Send, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Textarea } from "@/components/ui/textarea";
import { fetchChatWebApi } from "@/lib/web-api/client";
import { extractResponseText } from "@/components/(chat)/chatPayload";
import { upsertChat, type ChatMessage, type ChatThread } from "@/lib/indexeddb/chats";
import { DEFAULT_SETTINGS, STORAGE_KEYS, buildDefaultSystemPrompt, nowIso } from "@/components/(chat)/playground/chat-playground-core";
import { chatLocalStorage, initializeChatStorage } from "@/lib/chat/userStorage";
import { createClient } from "@/utils/supabase/client";

type Turn = { role: "user" | "assistant"; content: string };
type SendError = { kind: "signed_out" | "no_credits" | "other"; message: string };

const id = () => (globalThis.crypto?.randomUUID?.() ?? `${Date.now()}-${Math.random()}`);

/** Streams one Responses call with the whole conversation as input. */
async function streamReply(model: string, turns: Turn[], onDelta: (delta: string) => void): Promise<SendError | null> {
	const response = await fetchChatWebApi("/api/chat/text", {
		method: "POST",
		headers: { "Content-Type": "application/json" },
		body: JSON.stringify({ requestBody: { model, input: turns.map((turn) => ({ role: turn.role, content: turn.content })), stream: true } }),
	}).catch(() => null);
	if (!response) return { kind: "other", message: "Couldn't reach Phaseo. Try again." };
	if (!response.ok) {
		const payload = (await response.json().catch(() => null)) as { message?: string; error?: string; code?: string } | null;
		const message = payload?.message || payload?.error || `Request failed (${response.status}).`;
		if (response.status === 401) return { kind: "signed_out", message };
		if (response.status === 402 || /credit|balance|insufficient/i.test(message)) return { kind: "no_credits", message };
		return { kind: "other", message };
	}
	if (!response.body) {
		const text = extractResponseText(await response.json().catch(() => null));
		if (text) onDelta(text);
		return null;
	}
	const reader = response.body.getReader();
	const decoder = new TextDecoder();
	let buffer = "";
	let text = "";
	const consume = (frame: string) => {
		const data = frame.split(/\r?\n/).filter((line) => line.startsWith("data:")).map((line) => line.slice(5).trimStart()).join("").trim();
		if (!data || data === "[DONE]") return;
		try {
			const parsed = JSON.parse(data);
			if (parsed?.type === "response.output_text.delta" && typeof parsed.delta === "string") {
				text += parsed.delta;
				onDelta(parsed.delta);
			} else if (parsed?.type === "response.completed") {
				const done = extractResponseText(parsed.response ?? parsed);
				if (done.length > text.length) { onDelta(done.slice(text.length)); text = done; }
			}
		} catch { /* ignore partial frames */ }
	};
	for (;;) {
		const { done, value } = await reader.read();
		if (done) break;
		buffer += decoder.decode(value, { stream: true });
		const frames = buffer.split(/\r?\n\r?\n/);
		buffer = frames.pop() ?? "";
		for (const frame of frames) consume(frame);
	}
	if (buffer) consume(buffer);
	return null;
}

function curlFor(model: string, turns: Turn[]): string {
	const messages = turns.length ? turns : [{ role: "user" as const, content: "Hello!" }];
	const body = JSON.stringify({ model, messages }, null, 2).replace(/'/g, "'\\''");
	return `curl https://api.phaseo.app/v1/chat/completions \\\n  -H "Authorization: Bearer $PHASEO_API_KEY" \\\n  -H "Content-Type: application/json" \\\n  -d '${body}'`;
}

function typescriptFor(model: string, turns: Turn[]): string {
	const messages = turns.length ? turns : [{ role: "user", content: "Hello!" }];
	return `import OpenAI from "openai";\n\nconst client = new OpenAI({\n  baseURL: "https://api.phaseo.app/v1",\n  apiKey: process.env.PHASEO_API_KEY,\n});\n\nconst completion = await client.chat.completions.create({\n  model: ${JSON.stringify(model)},\n  messages: ${JSON.stringify(messages, null, 2).replace(/\n/g, "\n  ")},\n});\nconsole.log(completion.choices[0].message.content);`;
}

/** Writes the conversation as a normal Chat thread, makes it the active one, and opens Chat. */
async function openInChat(model: string, modelName: string, turns: Turn[]) {
	// Chat's storage is scoped to the signed-in account; open the same scope Chat will use.
	const { data } = await createClient().auth.getSession();
	if (!initializeChatStorage(data.session?.user.id ?? null)) {
		window.location.assign(`/chat?model=${encodeURIComponent(model)}`);
		return;
	}
	const createdAt = nowIso();
	const messages: ChatMessage[] = turns.map((turn) => ({ id: id(), role: turn.role, content: turn.content, createdAt, modelId: turn.role === "assistant" ? model : undefined }));
	const thread: ChatThread = {
		id: id(),
		title: turns[0]?.content.slice(0, 60) || `Chat with ${modelName}`,
		titleLocked: false,
		modelId: model,
		createdAt,
		updatedAt: createdAt,
		messages,
		settings: { ...DEFAULT_SETTINGS, systemPrompt: buildDefaultSystemPrompt(model) },
	};
	await upsertChat(thread, "text");
	chatLocalStorage.setItem(STORAGE_KEYS.activeChatId, thread.id);
	window.location.assign("/chat");
}

type TryState = {
	model: string;
	modelName: string;
	open: boolean;
	setOpen: (open: boolean) => void;
	toggle: () => void;
};

const TryContext = React.createContext<TryState | null>(null);

/** Null outside a model page that offers the side chat, so callers can fall back to a Chat link. */
export function useModelTry() {
	return React.useContext(TryContext);
}

const DOCK_WIDTH = "26rem";
const DOCK_TOP = "calc(var(--site-notice-height, 0px) + var(--site-header-height, 3.75rem))";

function useMediaQuery(query: string) {
	const [matches, setMatches] = React.useState(false);
	React.useEffect(() => {
		const list = window.matchMedia(query);
		const update = () => setMatches(list.matches);
		update();
		list.addEventListener("change", update);
		return () => list.removeEventListener("change", update);
	}, [query]);
	return matches;
}

/**
 * Wraps the model page. When the side chat is open on a wide screen, the page content shrinks to
 * make room for it instead of being covered.
 */
export function ModelTryLayout({ model, modelName, enabled, children }: { model: string; modelName: string; enabled: boolean; children: React.ReactNode }) {
	const [open, setOpen] = React.useState(false);
	const docked = useMediaQuery("(min-width: 1024px)");
	const value = React.useMemo<TryState>(() => ({ model, modelName, open, setOpen, toggle: () => setOpen((current) => !current) }), [model, modelName, open]);
	const showDock = enabled && open && docked;

	// The model page's fixed sticky header spans the viewport; keep it clear of the dock.
	React.useEffect(() => {
		const root = document.documentElement;
		if (showDock) root.style.setProperty("--model-try-dock", DOCK_WIDTH);
		else root.style.removeProperty("--model-try-dock");
		return () => root.style.removeProperty("--model-try-dock");
	}, [showDock]);

	React.useEffect(() => {
		if (!showDock) return;
		const onKey = (event: KeyboardEvent) => { if (event.key === "Escape") setOpen(false); };
		window.addEventListener("keydown", onKey);
		return () => window.removeEventListener("keydown", onKey);
	}, [showDock]);

	if (!enabled) return <>{children}</>;

	return <TryContext.Provider value={value}>
		<div className="flex items-start">
			<div className="min-w-0 flex-1">{children}</div>
			{docked ? <aside
				aria-label={`Try ${modelName}`}
				aria-hidden={!open}
				inert={!open}
				className="sticky shrink-0 overflow-hidden bg-background transition-[width] duration-200 ease-out motion-reduce:transition-none"
				style={{ top: DOCK_TOP, height: `calc(100dvh - ${DOCK_TOP})`, width: open ? DOCK_WIDTH : "0px", borderLeftWidth: open ? 1 : 0 }}
			>
				<div className="flex h-full flex-col" style={{ width: DOCK_WIDTH }}>
					<TryPanel onClose={() => setOpen(false)} />
				</div>
			</aside> : <Sheet open={open} onOpenChange={setOpen}>
				<SheetContent side="bottom" className="z-[70] flex h-[80dvh] flex-col gap-0 rounded-t-md p-0">
					<SheetHeader className="sr-only">
						<SheetTitle>Try {modelName}</SheetTitle>
						<SheetDescription>Chat with {modelName}.</SheetDescription>
					</SheetHeader>
					<TryPanel />
				</SheetContent>
			</Sheet>}
		</div>
	</TryContext.Provider>;
}

export function ModelTryButton({ className, compact = false }: { className?: string; compact?: boolean }) {
	const state = useModelTry();
	if (!state) return null;
	return <Button type="button" variant={state.open ? "secondary" : "outline"} size={compact ? "icon-sm" : "sm"} className={className} aria-pressed={state.open} aria-label={compact ? `Try ${state.modelName}` : undefined} onClick={state.toggle}>
		<MessageSquare className="h-4 w-4" />
		{compact ? null : "Try it"}
	</Button>;
}

// Conversations live at module level per model, so closing the panel or switching between the
// docked panel and the bottom sheet keeps them.
const conversations = new Map<string, Turn[]>();

function TryPanel({ onClose }: { onClose?: () => void }) {
	const { model, modelName } = useModelTry()!;
	const [turns, setTurnsState] = React.useState<Turn[]>(() => conversations.get(model) ?? []);
	const setTurns = React.useCallback((update: Turn[] | ((current: Turn[]) => Turn[])) => setTurnsState((current) => {
		const next = typeof update === "function" ? update(current) : update;
		conversations.set(model, next);
		return next;
	}), [model]);
	const [draft, setDraft] = React.useState("");
	const [sending, setSending] = React.useState(false);
	const [error, setError] = React.useState<SendError | null>(null);
	const [lang, setLang] = React.useState<"curl" | "ts">("curl");
	const endRef = React.useRef<HTMLDivElement>(null);

	React.useEffect(() => { endRef.current?.scrollIntoView({ block: "nearest" }); }, [turns]);

	const send = async () => {
		const text = draft.trim();
		if (!text || sending) return;
		const history: Turn[] = [...turns, { role: "user", content: text }];
		setTurns([...history, { role: "assistant", content: "" }]);
		setDraft("");
		setError(null);
		setSending(true);
		const failure = await streamReply(model, history, (delta) => setTurns((current) => {
			const next = current.slice();
			const last = next[next.length - 1];
			next[next.length - 1] = { ...last, content: last.content + delta };
			return next;
		}));
		setSending(false);
		if (failure) {
			setError(failure);
			setTurns(history.slice(0, -1));
			setDraft(text);
		}
	};

	return <>
		<div className="flex items-start justify-between gap-2 border-b px-4 py-3">
			<div className="min-w-0">
				<p className="truncate text-sm font-semibold">Try {modelName}</p>
				<p className="text-xs text-muted-foreground">Runs on your workspace at the listed price.</p>
			</div>
			<div className="flex shrink-0 items-center gap-1">
				<Button type="button" variant="ghost" size="sm" className="h-8 px-2" disabled={turns.length === 0 || sending} onClick={() => void openInChat(model, modelName, turns).catch((cause) => setError({ kind: "other", message: `Couldn't open Chat: ${cause instanceof Error ? cause.message : String(cause)}` }))}>
					<ArrowUpRight className="h-4 w-4" />Open in Chat
				</Button>
				{onClose ? <Button type="button" variant="ghost" size="icon-sm" aria-label="Close" onClick={onClose}><X className="h-4 w-4" /></Button> : null}
			</div>
		</div>
		<Tabs defaultValue="chat" className="flex min-h-0 flex-1 flex-col">
			<TabsList className="mx-4 mt-3 grid grid-cols-2">
				<TabsTrigger value="chat">Chat</TabsTrigger>
				<TabsTrigger value="code"><Code2 className="mr-1 h-3.5 w-3.5" />Code</TabsTrigger>
			</TabsList>
			<TabsContent value="chat" className="mt-0 flex min-h-0 flex-1 flex-col">
				<div className="min-h-0 flex-1 space-y-3 overflow-y-auto px-4 py-3 text-sm">
					{turns.length === 0 ? <p className="text-muted-foreground">Ask {modelName} anything while you read the page. Open it in Chat to keep going with history, files and tools.</p> : null}
					{turns.map((turn, index) => turn.role === "user"
						? <div key={index} className="ml-auto max-w-[85%] rounded-md bg-secondary px-3 py-2 whitespace-pre-wrap">{turn.content}</div>
						: <div key={index} className="whitespace-pre-wrap leading-relaxed">{turn.content || (sending && index === turns.length - 1 ? <Loader2 className="h-4 w-4 animate-spin text-muted-foreground" /> : null)}</div>)}
					<div ref={endRef} />
				</div>
				{error ? <div role="alert" className="mx-4 mb-2 rounded-md border border-l-4 px-3 py-2 text-xs">
					{error.kind === "signed_out" ? <>Sign in to try this model. <a className="underline" href={`/sign-in?next=${encodeURIComponent(window.location.pathname)}`}>Sign in</a></>
						: error.kind === "no_credits" ? <>This model needs credits. <a className="underline" href="/settings/credits">Add $5 of credits</a>, and your free-model allowance rises to 1,500 a day too.</>
						: error.message}
				</div> : null}
				<form className="mx-4 mb-4 rounded-md border p-2" onSubmit={(event) => { event.preventDefault(); void send(); }}>
					<Textarea value={draft} onChange={(event) => setDraft(event.target.value)} rows={2} placeholder={turns.length ? "Ask a follow-up" : `Message ${modelName}`}
						className="min-h-0 resize-none border-0 p-1 shadow-none focus-visible:ring-0"
						onKeyDown={(event) => { if (event.key === "Enter" && !event.shiftKey) { event.preventDefault(); void send(); } }} />
					<div className="mt-1 flex items-center justify-between">
						<span className="text-xs text-muted-foreground">Enter to send</span>
						<Button type="submit" size="sm" disabled={sending || !draft.trim()}>{sending ? <Loader2 className="h-4 w-4 animate-spin" /> : <Send className="h-4 w-4" />}Send</Button>
					</div>
				</form>
			</TabsContent>
			<TabsContent value="code" className="mt-0 flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto px-4 py-3">
				<p className="text-xs text-muted-foreground">{turns.length ? "This conversation as an API request." : "Send a message first and it shows here as a request."}</p>
				<div className="flex gap-2">
					<Button type="button" size="sm" variant={lang === "curl" ? "secondary" : "ghost"} onClick={() => setLang("curl")}>curl</Button>
					<Button type="button" size="sm" variant={lang === "ts" ? "secondary" : "ghost"} onClick={() => setLang("ts")}>TypeScript</Button>
				</div>
				<pre className="overflow-x-auto rounded-md bg-muted p-3 font-mono text-xs leading-relaxed">{lang === "curl" ? curlFor(model, turns.filter((turn) => turn.content)) : typescriptFor(model, turns.filter((turn) => turn.content))}</pre>
				<Button asChild size="sm" className="self-start"><a href="/settings/keys">Create an API key</a></Button>
			</TabsContent>
		</Tabs>
	</>;
}
