// PROTOTYPE (PHA-615): "Try it" side chat on the model page. Chats with the model through the
// same /api/chat/text proxy Chat uses, shows the conversation as code, and hands the conversation
// to full Chat as a normal thread. On wide screens it docks beside the page and squeezes the
// content over; on phones it is a bottom sheet. English-only copy while we decide on the design.
import * as React from "react";
import { MessageSquare, ArrowUpRight, Code2, Loader2, Send, X } from "lucide-react";
import { formatLatency, formatUsdCost } from "@phaseo/app-kit/format";
import { Button } from "@/components/ui/button";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { Textarea } from "@/components/ui/textarea";
import { fetchChatWebApi } from "@/lib/web-api/client";
import { extractResponseText } from "@/components/(chat)/chatPayload";
import { extractChatPayloadMeta, resolveMetaProviderId } from "@/components/(chat)/chatPlayground/chatResponseReaders";
import { AssistantMessageFooter, UserMessageFooter } from "@/components/(chat)/ChatMessageFooters";
import { upsertChat, type ChatMessage, type ChatThread } from "@/lib/indexeddb/chats";
import { DEFAULT_SETTINGS, STORAGE_KEYS, buildDefaultSystemPrompt, nowIso } from "@/components/(chat)/playground/chat-playground-core";
import { chatLocalStorage, initializeChatStorage } from "@/lib/chat/userStorage";
import { createClient } from "@/utils/supabase/client";

/** The gateway's response meta (provider, timings), the same shape Chat stores on a message. */
type TurnMeta = Record<string, unknown>;
type Turn = { role: "user" | "assistant"; content: string; usage?: Record<string, unknown> | null; meta?: TurnMeta | null };
type SendError = { kind: "signed_out" | "no_credits" | "other"; message: string };
type SendResult = { error: SendError } | { usage: Record<string, unknown> | null; meta: TurnMeta };

// Chat's Markdown renderer, loaded only once someone opens the panel and gets a reply.
const AnswerMarkdown = React.lazy(() => import("@/components/(chat)/openui/ChatAnswerContent").then((module) => ({ default: module.ChatAnswerMarkdown })));

const id = () => (globalThis.crypto?.randomUUID?.() ?? `${Date.now()}-${Math.random()}`);
const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);

/** Streams one Responses call with the whole conversation as input. */
async function streamReply(model: string, turns: Turn[], onDelta: (delta: string) => void): Promise<SendResult> {
	const startedAt = performance.now();
	const response = await fetchChatWebApi("/api/chat/text", {
		method: "POST",
		headers: { "Content-Type": "application/json" },
		body: JSON.stringify({ requestBody: { model, input: turns.map((turn) => ({ role: turn.role, content: turn.content })), stream: true, meta: true } }),
	}).catch(() => null);
	if (!response) return { error: { kind: "other", message: "Couldn't reach Phaseo. Try again." } };
	if (!response.ok) {
		const payload = (await response.json().catch(() => null)) as { message?: string; error?: string; code?: string } | null;
		const message = payload?.message || payload?.error || `Request failed (${response.status}).`;
		if (response.status === 401) return { error: { kind: "signed_out", message } };
		if (response.status === 402 || /credit|balance|insufficient/i.test(message)) return { error: { kind: "no_credits", message } };
		return { error: { kind: "other", message } };
	}
	let meta: TurnMeta = { request_id: response.headers.get("x-request-id") ?? undefined };
	let usage: Record<string, unknown> | null = null;
	let firstTokenAt: number | null = null;
	const noteFirstToken = () => { if (firstTokenAt === null) firstTokenAt = performance.now(); };
	if (!response.body) {
		const payload = await response.json().catch(() => null);
		const text = extractResponseText(payload);
		if (text) { noteFirstToken(); onDelta(text); }
		usage = isRecord(payload) && isRecord(payload.usage) ? payload.usage : null;
	} else {
		const reader = response.body.getReader();
		const decoder = new TextDecoder();
		let buffer = "";
		let text = "";
		const consume = (frame: string) => {
			const data = frame.split(/\r?\n/).filter((line) => line.startsWith("data:")).map((line) => line.slice(5).trimStart()).join("").trim();
			if (!data || data === "[DONE]") return;
			try {
				const parsed = JSON.parse(data);
				if (parsed?.type === "response.reasoning_text.delta") noteFirstToken();
				if (parsed?.type === "response.output_text.delta" && typeof parsed.delta === "string") {
					noteFirstToken();
					text += parsed.delta;
					onDelta(parsed.delta);
				} else if (parsed?.type === "response.completed") {
					const completed = parsed.response ?? parsed;
					const done = extractResponseText(completed);
					if (done.length > text.length) { onDelta(done.slice(text.length)); text = done; }
					if (isRecord(completed?.usage)) usage = completed.usage;
					if (typeof completed?.id === "string") meta.request_id = completed.id;
					// Asked for with `meta: true`, as Chat does: provider, routing and gateway timings.
					const gatewayMeta = extractChatPayloadMeta(parsed, "responses");
					if (gatewayMeta) meta = { ...meta, ...gatewayMeta };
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
	}
	// Browser-measured timings only fill in what the gateway didn't send.
	const finishedAt = performance.now();
	meta.end_to_end_ms ??= Math.round(finishedAt - startedAt);
	if (firstTokenAt !== null) {
		meta.latency_ms ??= Math.round(firstTokenAt - startedAt);
		meta.generation_ms ??= Math.round(finishedAt - firstTokenAt);
	}
	return { usage, meta };
}

function curlFor(model: string, turns: Turn[]): string {
	const messages = turns.length ? turns.map(({ role, content }) => ({ role, content })) : [{ role: "user" as const, content: "Hello!" }];
	const body = JSON.stringify({ model, messages }, null, 2).replace(/'/g, "'\\''");
	return `curl https://api.phaseo.app/v1/chat/completions \\\n  -H "Authorization: Bearer $PHASEO_API_KEY" \\\n  -H "Content-Type: application/json" \\\n  -d '${body}'`;
}

function typescriptFor(model: string, turns: Turn[]): string {
	const messages = turns.length ? turns.map(({ role, content }) => ({ role, content })) : [{ role: "user", content: "Hello!" }];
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
	const messages: ChatMessage[] = turns.map((turn) => ({
		id: id(),
		role: turn.role,
		content: turn.content,
		createdAt,
		modelId: turn.role === "assistant" ? model : undefined,
		usage: turn.usage ?? undefined,
		meta: turn.meta ?? undefined,
	}));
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
	/** Space the dock takes from the page right now, and how a fixed bar should follow its edge. */
	dock: { width: number; transition: string };
};

const TryContext = React.createContext<TryState | null>(null);

/** Null outside a model page that offers the side chat, so callers can fall back to a Chat link. */
export function useModelTry() {
	return React.useContext(TryContext);
}

const DOCK_TOP = "calc(var(--site-notice-height, 0px) + var(--site-header-height, 3.75rem))";
const DEFAULT_WIDTH = 416;
const MIN_WIDTH = 320;
const MAX_WIDTH = 720;
const WIDTH_KEY = "phaseo:model-try-width";
// The dock's width animates and the page narrows with it frame by frame, so the page edge and the
// panel edge move as one. That only stays smooth because nothing on the model page re-renders when
// its width changes (see ModelPricingClient's scrollbar). Strong ease-out: quick to respond, gentle
// to settle.
const SLIDE_MS = 300;
const SLIDE_EASE = "cubic-bezier(0.32, 0.72, 0, 1)";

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

/** Keeps at least 760px for the page itself, so its header and tables stay readable. */
function clampWidth(width: number) {
	const roomForPage = typeof window === "undefined" ? MAX_WIDTH : window.innerWidth - 760;
	return Math.round(Math.max(MIN_WIDTH, Math.min(width, MAX_WIDTH, roomForPage)));
}

function readSavedWidth() {
	try {
		const saved = Number(window.localStorage.getItem(WIDTH_KEY));
		return Number.isFinite(saved) && saved > 0 ? saved : DEFAULT_WIDTH;
	} catch {
		return DEFAULT_WIDTH;
	}
}

/**
 * Wraps the model page. When the side chat is open on a wide screen, the page content shrinks to
 * make room for it instead of being covered.
 */
export function ModelTryLayout({ model, modelName, enabled, children }: { model: string; modelName: string; enabled: boolean; children: React.ReactNode }) {
	const [open, setOpen] = React.useState(false);
	const docked = useMediaQuery("(min-width: 1024px)");
	const reducedMotion = useMediaQuery("(prefers-reduced-motion: reduce)");
	const [width, setWidth] = React.useState(DEFAULT_WIDTH);
	// `mounted` renders the panel (and keeps it, hidden, after the first open so reopening doesn't
	// rebuild the conversation mid-slide); `shown` is the dock's target width. Opening mounts at zero
	// width and grows on the next frame.
	const [mounted, setMounted] = React.useState(false);
	const [shown, setShown] = React.useState(false);
	const [resizing, setResizing] = React.useState(false);
	React.useEffect(() => { setWidth(clampWidth(readSavedWidth())); }, []);

	React.useEffect(() => {
		if (!open) { setShown(false); return; }
		setMounted(true);
		if (reducedMotion) { setShown(true); return; }
		let second = 0;
		const first = requestAnimationFrame(() => { second = requestAnimationFrame(() => setShown(true)); });
		return () => { cancelAnimationFrame(first); cancelAnimationFrame(second); };
	}, [open, reducedMotion]);

	// While the dock is moving, sections scrolled out of view skip layout and paint, so each frame
	// only re-lays out what is on screen. Only during motion, so jump links to sections stay exact.
	const [sliding, setSliding] = React.useState(false);
	React.useEffect(() => {
		if (!mounted || reducedMotion) return;
		setSliding(true);
		const timer = window.setTimeout(() => setSliding(false), SLIDE_MS + 60);
		return () => window.clearTimeout(timer);
	}, [shown, mounted, reducedMotion]);

	const close = React.useCallback(() => setOpen(false), []);
	const dockWidth = enabled && docked && shown ? width : 0;
	const still = reducedMotion || resizing;

	// Passed down rather than set as a CSS variable on <html>: changing a variable there restyles
	// the whole page (~150 ms on a model page). The sticky header follows the dock's edge with the
	// same timing.
	const value = React.useMemo<TryState>(() => ({
		model, modelName, open, setOpen, toggle: () => setOpen((current) => !current),
		dock: { width: dockWidth, transition: still ? "right 0s" : `right ${SLIDE_MS}ms ${SLIDE_EASE}` },
	}), [model, modelName, open, dockWidth, still]);

	React.useEffect(() => {
		if (!open || !docked) return;
		const onKey = (event: KeyboardEvent) => { if (event.key === "Escape") setOpen(false); };
		window.addEventListener("keydown", onKey);
		return () => window.removeEventListener("keydown", onKey);
	}, [open, docked]);

	const saveWidth = (next: number) => {
		const clamped = clampWidth(next);
		setWidth(clamped);
		try { window.localStorage.setItem(WIDTH_KEY, String(clamped)); } catch { /* per-browser convenience only */ }
	};

	const startResize = (event: React.PointerEvent<HTMLDivElement>) => {
		event.preventDefault();
		const startX = event.clientX;
		const startWidth = width;
		let frame = 0;
		let latest = startWidth;
		setResizing(true);
		const onMove = (move: PointerEvent) => {
			latest = clampWidth(startWidth + (startX - move.clientX));
			cancelAnimationFrame(frame);
			frame = requestAnimationFrame(() => setWidth(latest));
		};
		const onUp = () => {
			cancelAnimationFrame(frame);
			saveWidth(latest);
			setResizing(false);
			window.removeEventListener("pointermove", onMove);
			window.removeEventListener("pointerup", onUp);
		};
		window.addEventListener("pointermove", onMove);
		window.addEventListener("pointerup", onUp);
	};

	if (!enabled) return <>{children}</>;

	return <TryContext.Provider value={value}>
		<div className="flex items-start overflow-x-clip">
			{/* A layer over everything while dragging gives the resize cursor and stops text selection,
			    without restyling the page (a class on this wrapper restyles every element in it). */}
			{resizing ? <div aria-hidden className="fixed inset-0 z-50 cursor-col-resize" /> : null}
			<div
				data-try-sliding={sliding || resizing ? "" : undefined}
				className="min-w-0 flex-1 [&[data-try-sliding]_section]:[content-visibility:auto] [&[data-try-sliding]_section]:[contain-intrinsic-size:auto_700px]"
			>
				{children}
			</div>
			{docked ? <aside
				aria-label={`Try ${modelName}`}
				aria-hidden={!open}
				inert={!open}
				className="sticky z-40 shrink-0 overflow-hidden"
				style={{
					top: DOCK_TOP,
					height: `calc(100dvh - ${DOCK_TOP})`,
					width: dockWidth,
					transition: still ? "none" : `width ${SLIDE_MS}ms ${SLIDE_EASE}`,
				}}
			>
				{/* Pinned to the dock's left edge at full width, so it is revealed as the dock grows:
				    the panel slides in exactly as fast as the page makes room. Hidden once fully shut. */}
				{mounted ? <div
					className="absolute inset-y-0 left-0 flex flex-col border-l bg-background"
					style={{
						width,
						visibility: shown ? "visible" : "hidden",
						transition: shown || still ? "none" : `visibility 0s linear ${SLIDE_MS}ms`,
					}}
				>
					<div
						role="separator"
						aria-orientation="vertical"
						aria-label="Resize panel"
						aria-valuemin={MIN_WIDTH}
						aria-valuemax={MAX_WIDTH}
						aria-valuenow={width}
						tabIndex={0}
						title="Drag to resize. Double-click to reset."
						onPointerDown={startResize}
						onDoubleClick={() => saveWidth(DEFAULT_WIDTH)}
						onKeyDown={(event) => {
							if (event.key === "ArrowLeft") { event.preventDefault(); saveWidth(width + 32); }
							if (event.key === "ArrowRight") { event.preventDefault(); saveWidth(width - 32); }
						}}
						className="group absolute inset-y-0 left-0 z-10 w-2 cursor-col-resize focus-visible:outline-none"
					>
						<span className={`absolute inset-y-0 left-0 w-0.5 transition-colors group-hover:bg-primary group-focus-visible:bg-primary ${resizing ? "bg-primary" : "bg-transparent"}`} />
					</div>
					<TryPanel model={model} modelName={modelName} onClose={close} />
				</div> : null}
			</aside> : <Sheet open={open} onOpenChange={setOpen}>
				<SheetContent side="bottom" className="z-[70] flex h-[80dvh] flex-col gap-0 rounded-t-md p-0">
					<SheetHeader className="sr-only">
						<SheetTitle>Try {modelName}</SheetTitle>
						<SheetDescription>Chat with {modelName}.</SheetDescription>
					</SheetHeader>
					<TryPanel model={model} modelName={modelName} />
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

// Short, cheap prompts that show different strengths. Clicking one sends it straight away.
const STARTER_PROMPTS = [
	"Explain how a transformer works in three sentences.",
	"Write a TypeScript function that retries a fetch with backoff.",
	"Rewrite this to sound friendlier: \"Your request has been denied.\"",
	"Give me five names for a weekend side project about plants.",
];

// Conversations live at module level per model, so closing the panel or switching between the
// docked panel and the bottom sheet keeps them.
const conversations = new Map<string, Turn[]>();

/** Same display rule as Chat: capitalise each part of the provider id. */
function providerLabel(providerId: string | null) {
	if (!providerId) return null;
	if (providerId.toLowerCase() === "openai") return "OpenAI";
	return providerId.split(/[-_\s]+/).filter(Boolean).map((part) => part.charAt(0).toUpperCase() + part.slice(1)).join(" ");
}

function costLabelFor(usage: Record<string, unknown> | null | undefined) {
	const pricing = isRecord(usage?.pricing_breakdown) ? usage.pricing_breakdown : null;
	const total = typeof pricing?.total_usd_str === "string" ? pricing.total_usd_str
		: typeof pricing?.total_nanos === "number" ? (pricing.total_nanos / 1e9).toFixed(9) : null;
	return formatUsdCost(total);
}

// Memoised so the slide, the dock width and resizing don't re-render the conversation (formatted
// replies are the most expensive thing on screen).
const TryPanel = React.memo(function TryPanel({ model, modelName, onClose }: { model: string; modelName: string; onClose?: () => void }) {
	const [turns, setTurnsState] = React.useState<Turn[]>(() => conversations.get(model) ?? []);
	const setTurns = React.useCallback((update: Turn[] | ((current: Turn[]) => Turn[])) => setTurnsState((current) => {
		const next = typeof update === "function" ? update(current) : update;
		conversations.set(model, next);
		return next;
	}), [model]);
	const [draft, setDraft] = React.useState("");
	const [sending, setSending] = React.useState(false);
	const [error, setError] = React.useState<SendError | null>(null);
	const [showCode, setShowCode] = React.useState(false);
	const [lang, setLang] = React.useState<"curl" | "ts">("curl");
	const [copiedIndex, setCopiedIndex] = React.useState<number | null>(null);
	const [metadataIndex, setMetadataIndex] = React.useState<number | null>(null);
	const endRef = React.useRef<HTMLDivElement>(null);
	const inputRef = React.useRef<HTMLTextAreaElement>(null);

	React.useEffect(() => { endRef.current?.scrollIntoView({ block: "nearest" }); }, [turns]);

	/** Sends `history` (ending in the user's message) and streams the reply after it. */
	const run = async (history: Turn[]) => {
		if (sending) return;
		const last = history[history.length - 1];
		setTurns([...history, { role: "assistant", content: "" }]);
		setError(null);
		setSending(true);
		const result = await streamReply(model, history, (delta) => setTurns((current) => {
			const next = current.slice();
			const tail = next[next.length - 1];
			next[next.length - 1] = { ...tail, content: tail.content + delta };
			return next;
		}));
		setSending(false);
		if ("error" in result) {
			setError(result.error);
			setTurns(history.slice(0, -1));
			setDraft(last.content);
			return;
		}
		setTurns((current) => {
			const next = current.slice();
			next[next.length - 1] = { ...next[next.length - 1], usage: result.usage, meta: result.meta };
			return next;
		});
	};

	const send = (input?: string) => {
		const text = (input ?? draft).trim();
		if (!text || sending) return;
		setDraft("");
		void run([...turns, { role: "user", content: text }]);
	};

	const copy = async (index: number) => {
		try {
			await navigator.clipboard.writeText(turns[index].content);
			setCopiedIndex(index);
			window.setTimeout(() => setCopiedIndex((current) => (current === index ? null : current)), 1500);
		} catch { /* clipboard blocked; nothing to show */ }
	};

	const openChat = (upTo: Turn[]) => void openInChat(model, modelName, upTo).catch((cause) => setError({ kind: "other", message: `Couldn't open Chat: ${cause instanceof Error ? cause.message : String(cause)}` }));
	const sent = turns.filter((turn) => turn.content);

	return <>
		<div className="flex items-center justify-end gap-1 border-b px-2 py-1.5">
			<Button type="button" variant={showCode ? "secondary" : "ghost"} size="sm" className="h-8 px-2" aria-pressed={showCode} onClick={() => setShowCode((current) => !current)}>
				<Code2 className="h-4 w-4" />Code
			</Button>
			<Button type="button" variant="ghost" size="sm" className="h-8 px-2" disabled={turns.length === 0 || sending} onClick={() => openChat(turns)}>
				<ArrowUpRight className="h-4 w-4" />Open in Chat
			</Button>
			{onClose ? <Button type="button" variant="ghost" size="icon-sm" aria-label="Close" onClick={onClose}><X className="h-4 w-4" /></Button> : null}
		</div>
		{showCode ? <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto px-4 py-3">
			<p className="text-xs text-muted-foreground">{sent.length ? "This conversation as an API request." : "A starter request. Send a message and it updates to match."}</p>
			<div className="flex gap-1">
				<Button type="button" size="sm" variant={lang === "curl" ? "secondary" : "ghost"} onClick={() => setLang("curl")}>curl</Button>
				<Button type="button" size="sm" variant={lang === "ts" ? "secondary" : "ghost"} onClick={() => setLang("ts")}>TypeScript</Button>
			</div>
			<pre className="overflow-x-auto rounded-md bg-muted p-3 font-mono text-xs leading-relaxed">{lang === "curl" ? curlFor(model, sent) : typescriptFor(model, sent)}</pre>
			<Button asChild size="sm" className="self-start"><a href="/settings/keys">Create an API key</a></Button>
		</div> : <>
			<div className="min-h-0 flex-1 space-y-4 overflow-y-auto px-4 py-3 text-sm">
				{turns.length === 0 ? <div className="flex flex-col gap-2 pt-2">
					<p className="text-xs text-muted-foreground">Try a prompt</p>
					{STARTER_PROMPTS.map((prompt) => <button key={prompt} type="button" disabled={sending} onClick={() => send(prompt)}
						className="rounded-md border px-3 py-2 text-left text-sm transition-colors hover:bg-muted active:scale-[0.99] disabled:opacity-50">
						{prompt}
					</button>)}
				</div> : null}
				{turns.map((turn, index) => {
					const pending = sending && index === turns.length - 1;
					if (turn.role === "user") return <div key={index} className="group/message flex flex-col items-end gap-1">
						<div className="max-w-[85%] rounded-md bg-secondary px-3 py-2 whitespace-pre-wrap">{turn.content}</div>
						{sending ? null : <UserMessageFooter copied={copiedIndex === index} sentAtLabel={null} onCopy={() => void copy(index)}
							onEdit={() => { setTurns(turns.slice(0, index)); setDraft(turn.content); requestAnimationFrame(() => inputRef.current?.focus()); }} />}
					</div>;
					const usage = turn.usage ?? null;
					const meta = turn.meta ?? null;
					const providerId = resolveMetaProviderId(meta);
					const num = (value: unknown) => (typeof value === "number" && Number.isFinite(value) ? value : null);
					return <div key={index} className="group/message flex min-w-0 flex-col gap-1">
						<div className="min-w-0 leading-relaxed [&_pre]:overflow-x-auto">{turn.content
							? <React.Suspense fallback={<div className="whitespace-pre-wrap">{turn.content}</div>}><AnswerMarkdown content={turn.content} /></React.Suspense>
							: pending ? <Loader2 className="h-4 w-4 animate-spin text-muted-foreground" /> : null}</div>
						<AssistantMessageFooter
							activeVariantIndex={0}
							variantCount={1}
							onSelectVariant={() => {}}
							isPendingAssistant={pending || !turn.content}
							assistantCopied={copiedIndex === index}
							onCopy={() => void copy(index)}
							onRetry={() => void run(turns.slice(0, index))}
							onBranch={() => openChat(turns.slice(0, index + 1))}
							metadataOpen={metadataIndex === index}
							onMetadataOpenChange={(next) => setMetadataIndex(next ? index : null)}
							metadataProviderId={providerId}
							metadataProviderLabel={providerLabel(providerId)}
							metadataRequestId={typeof meta?.request_id === "string" ? meta.request_id : null}
							metadataServiceTier={typeof meta?.service_tier === "string" ? meta.service_tier : null}
							costLabel={costLabelFor(usage)}
							inputTokens={typeof usage?.input_tokens === "number" ? usage.input_tokens : null}
							outputTokens={typeof usage?.output_tokens === "number" ? usage.output_tokens : null}
							totalTokens={typeof usage?.total_tokens === "number" ? usage.total_tokens : null}
							latencyMs={num(meta?.latency_ms)}
							generationMs={num(meta?.generation_ms)}
							endToEndMs={num(meta?.end_to_end_ms)}
							endToEndDisplay={num(meta?.end_to_end_ms) === null ? null : formatLatency(num(meta?.end_to_end_ms)!)}
							throughputTps={num(meta?.throughput_tps)}
							outputSpeedTps={num(meta?.output_speed_tps)}
							sentAtLabel={null}
						/>
					</div>;
				})}
				<div ref={endRef} />
			</div>
			{error ? <div role="alert" className="mx-4 mb-2 rounded-md border border-l-4 px-3 py-2 text-xs">
				{error.kind === "signed_out" ? <>Sign in to try this model. <a className="underline" href={`/sign-in?next=${encodeURIComponent(window.location.pathname)}`}>Sign in</a></>
					: error.kind === "no_credits" ? <>This model needs credits. <a className="underline" href="/settings/credits">Add $5 of credits</a>, and your free-model allowance rises to 1,500 a day too.</>
					: error.message}
			</div> : null}
			<form className="mx-3 mb-3 flex items-end gap-2 rounded-md border p-2" onSubmit={(event) => { event.preventDefault(); send(); }}>
				<Textarea ref={inputRef} value={draft} onChange={(event) => setDraft(event.target.value)} rows={2} placeholder={turns.length ? "Ask a follow-up" : `Message ${modelName}`}
					className="min-h-0 flex-1 resize-none border-0 p-1 shadow-none focus-visible:ring-0"
					onKeyDown={(event) => { if (event.key === "Enter" && !event.shiftKey) { event.preventDefault(); send(); } }} />
				<Button type="submit" size="icon-sm" aria-label="Send" disabled={sending || !draft.trim()}>{sending ? <Loader2 className="h-4 w-4 animate-spin" /> : <Send className="h-4 w-4" />}</Button>
			</form>
		</>}
	</>;
});
