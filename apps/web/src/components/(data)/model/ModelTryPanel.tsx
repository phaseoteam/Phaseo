import { localizeHref } from "@/i18n/navigation";
import { useLocale, useTranslations } from "@/i18n/react";
// Model playground (PHA-615). Text keeps its conversation and Chat handoff. Other
// capabilities load their form or realtime session on demand in the same dock or sheet.
import * as React from "react";
import { MessageSquare, ArrowLeft, ArrowUpRight, Code2, Loader2, Send, Square, WrapText, X } from "lucide-react";
import { formatLatency, formatUsdCost } from "@phaseo/app-kit/format";
import { Button } from "@/components/ui/button";
import { Dialog } from "@base-ui/react/dialog";
import { Textarea } from "@/components/ui/textarea";
import { captureProductEvent, rememberModelTryAttribution } from "@/lib/productAnalytics";
import { writeClipboardText } from "@/lib/clipboard";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { modelTryRequest } from "./modelTryRequest";
import { modelTryCode, modelTryExamples } from "./modelTryCode";
import { streamReply, type SendError } from "./modelTryStream";
import { resolveMetaProviderId } from "@/components/(chat)/chatPlayground/chatResponseReaders";
import { AssistantMessageFooter, UserMessageFooter } from "@/components/(chat)/ChatMessageFooters";
import { upsertChat, type ChatMessage, type ChatThread } from "@/lib/indexeddb/chats";
import { DEFAULT_SETTINGS, buildDefaultSystemPrompt, nowIso } from "@/components/(chat)/playground/chat-playground-core";
import { saveModelTryDraft, takeModelTryDraft } from "@/lib/chat/modelTryDraft";
import { initializeChatStorage } from "@/lib/chat/userStorage";
import { createClient } from "@/utils/supabase/client";

import { modes, type TryOption } from "./modelTryModes";
const TryForm = React.lazy(() => import("./ModelTryForm"));
const TryRealtime = React.lazy(() => import("./ModelTryRealtime"));

/** The gateway's response meta (provider, timings), the same shape Chat stores on a message. */
type TurnMeta = Record<string, unknown>;
type Turn = { role: "user" | "assistant"; content: string; usage?: Record<string, unknown> | null; meta?: TurnMeta | null };
// Chat's Markdown renderer, loaded only once someone opens the panel and gets a reply.
const AnswerMarkdown = React.memo(React.lazy(() => import("@/components/(chat)/openui/ChatAnswerContent").then((module) => ({ default: module.ChatAnswerMarkdown }))));

const id = () => (globalThis.crypto?.randomUUID?.() ?? `${Date.now()}-${Math.random()}`);
const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);

/** Writes the conversation as a normal Chat thread, makes it the active one, and opens Chat. */
async function openInChat(model: string, modelName: string, turns: Turn[], locale: string) {
	// Chat's storage is scoped to the signed-in account; open the same scope Chat will use.
	const { data } = await createClient().auth.getSession();
	if (!initializeChatStorage(data.session?.user.id ?? null)) {
		throw new Error("Chat storage unavailable");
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
	window.location.assign(localizeHref(`/chat?thread=${encodeURIComponent(thread.id)}`, locale));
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

const integrationGroups = [...new Set(modelTryExamples.map((item) => item.group))];
const DOCK_TOP = "calc(var(--site-notice-height, 0px) + var(--site-header-height, 3.75rem))";
const MIN_WIDTH = 320;
const DEFAULT_WIDTH = MIN_WIDTH;
const MAX_WIDTH = 720;
// Start existing users at the new compact default once, then remember future resizes.
const WIDTH_KEY = "phaseo:model-try-width-v2";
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

// The keyboard can pan and shrink the visual viewport without changing 100dvh.
// Let Dialog handle scroll locking so the model page keeps its position.
function MobileTryScreen({ children }: { children: React.ReactNode }) {
	const ref = React.useRef<HTMLDivElement>(null);
	React.useLayoutEffect(() => {
		const viewport = window.visualViewport;
		if (!viewport) return;
		const sync = () => {
			if (!ref.current) return;
			ref.current.style.height = viewport.height + "px";
			ref.current.style.top = viewport.offsetTop + "px";
		};
		sync();
		viewport.addEventListener("resize", sync);
		viewport.addEventListener("scroll", sync);
		return () => {
			viewport.removeEventListener("resize", sync);
			viewport.removeEventListener("scroll", sync);
		};
	}, []);
	return <Dialog.Popup
		data-model-try-screen=""
		ref={ref}
		className="fixed inset-x-0 top-0 z-50 flex h-dvh min-w-0 flex-col overflow-hidden bg-background pt-[env(safe-area-inset-top)] pb-[env(safe-area-inset-bottom)] outline-none transition-transform duration-300 ease-out data-starting-style:translate-x-full data-ending-style:translate-x-full rtl:data-starting-style:-translate-x-full rtl:data-ending-style:-translate-x-full motion-reduce:transition-none"
	>
		{children}
	</Dialog.Popup>;
}

/**
 * Wraps the model page. When the side chat is open on a wide screen, the page content shrinks to
 * make room for it instead of being covered.
 */
export function ModelTryLayout({ model, modelName, enabled, options, children }: { model: string; modelName: string; enabled: boolean; options: TryOption[]; children: React.ReactNode }) {
	const t = useTranslations("Catalogue.modelTry");
	const locale = useLocale();
	const [selected, select] = React.useState(options[0]?.mode);
	const option = options.find(item => item.mode === selected) ?? options[0];
	const [open, updateOpen] = React.useState(false);
	const [mounted, setMounted] = React.useState(false);
	const [shown, setShown] = React.useState(false);
	const setOpen = React.useCallback((next: boolean) => {
		if (next) setMounted(true);
		else setShown(false);
		updateOpen(next);
	}, []);
	const [session] = React.useState(() => {
		let snapshot: TrySession = { draft: "", turns: [] };
		return {
			read: () => snapshot,
			save: (next: TrySession) => { snapshot = next; },
		};
	});
	React.useEffect(() => {
		if (!enabled) return;
		let cancelled = false;
		void createClient().auth.getSession().then(({ data }) => {
			if (cancelled) return;
			window.sessionStorage.removeItem("phaseo:model-try-draft:" + model);
			const owner = data.session?.user.id;
			if (!owner || !initializeChatStorage(owner)) return;
			const url = new URL(window.location.href);
			const token = url.searchParams.get("tryReturn");
			const saved = takeModelTryDraft(model, token);
			if (!saved) return;
			if (token) {
				url.searchParams.delete("tryReturn");
				window.history.replaceState(window.history.state, "", url);
			}
			session.save({ draft: saved, turns: [] });
			setOpen(true);
		}).catch(() => { /* Storage unavailable or identity changed. */ });
		return () => { cancelled = true; };
	}, [enabled, model, setOpen, session]);
	React.useEffect(() => {
		if (open) captureProductEvent("model_try_opened", { model_id: model });
	}, [open, model]);
	const docked = useMediaQuery("(min-width: 1024px)");
	const back = useTranslations("Catalogue.common")("back");
	const reducedMotion = useMediaQuery("(prefers-reduced-motion: reduce)");
	const [width, setWidth] = React.useState(DEFAULT_WIDTH);
	const [resizing, setResizing] = React.useState(false);
	React.useEffect(() => {
		const resize = () => setWidth(clampWidth(readSavedWidth()));
		resize();
		window.addEventListener("resize", resize);
		return () => window.removeEventListener("resize", resize);
	}, []);

	React.useEffect(() => {
		if (!open || reducedMotion) return;
		let second = 0;
		const first = requestAnimationFrame(() => { second = requestAnimationFrame(() => setShown(true)); });
		return () => { cancelAnimationFrame(first); cancelAnimationFrame(second); };
	}, [open, reducedMotion]);

	const close = React.useCallback(() => setOpen(false), [setOpen]);
	const visible = open && (shown || reducedMotion);
	const dockWidth = enabled && docked && visible ? width : 0;
	const still = reducedMotion || resizing;

	// Passed down rather than set as a CSS variable on <html>: changing a variable there restyles
	// the whole page (~150 ms on a model page). The sticky header follows the dock's edge with the
	// same timing.
	const value = React.useMemo<TryState>(() => ({
		model, modelName, open, setOpen, toggle: () => setOpen(!open),
		dock: { width: dockWidth, transition: still ? "right 0s" : `right ${SLIDE_MS}ms ${SLIDE_EASE}` },
	}), [model, modelName, open, dockWidth, still, setOpen]);

	React.useEffect(() => {
		if (!open || !docked) return;
		const onKey = (event: KeyboardEvent) => { if (event.key === "Escape" && !event.defaultPrevented && !document.querySelector('[role="listbox"]')) setOpen(false); };
		window.addEventListener("keydown", onKey);
		return () => window.removeEventListener("keydown", onKey);
	}, [open, docked, setOpen]);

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
			if (!frame) frame = requestAnimationFrame(() => { frame = 0; setWidth(latest); });
		};
		const onUp = () => {
			cancelAnimationFrame(frame);
			saveWidth(latest);
			setResizing(false);
			window.removeEventListener("pointermove", onMove);
			window.removeEventListener("pointerup", onUp);
			window.removeEventListener("pointercancel", onUp);
		};
		window.addEventListener("pointermove", onMove);
		window.addEventListener("pointerup", onUp);
			window.addEventListener("pointercancel", onUp);
	};

	if (!enabled || !option) return <>{children}</>;
	const { mode, model: target } = option;
	const [labelKey, , , room] = modes[mode];
	const label = t(labelKey);
	const openRoom = mode !== "text.generate" && room ? <Button asChild size="icon-sm" variant="ghost"><a href={localizeHref(`/chat/${room}?model=${encodeURIComponent(target)}`, locale)} target="_blank" rel="noopener noreferrer" aria-label={t("openChat")} title={t("openChat")}><ArrowUpRight /></a></Button> : null;
	const picker = options.length > 1 ? (
		<Select value={mode} onValueChange={select}>
			<SelectTrigger aria-label={t("capability")} size={docked ? "sm" : "default"}
				className={docked ? "min-w-0 flex-1" : "min-w-0 max-w-[42%] data-[size=default]:h-10!"}>
				<SelectValue className="min-w-0"><span className="truncate">{label}</span></SelectValue>
			</SelectTrigger>
			{/* Keep mobile popup sizing independent of the trigger and the selected item's width. */}
			<SelectContent align={docked ? "center" : "end"} alignItemWithTrigger={docked}
				className={docked ? undefined : "w-52 min-w-0 max-w-[calc(100dvw-2rem)]"}>
				{options.map(item => (
					<SelectItem key={item.mode} value={item.mode} className={docked ? undefined : "min-h-11!"}>
						<span className="whitespace-normal [overflow-wrap:anywhere]">{t(modes[item.mode][0])}</span>
					</SelectItem>
				))}
			</SelectContent>
		</Select>
	) : null;
	const panel = <div className="ph-mask flex min-h-0 min-w-0 flex-1 flex-col">
		{!docked ? <header className="flex shrink-0 items-center gap-2 border-b px-2 py-2">
			<Button type="button" variant="ghost" size="icon" aria-label={back} onClick={close}>
				<ArrowLeft className="size-5 rtl:rotate-180" />
			</Button>
			<Dialog.Title className="min-w-0 flex-1 truncate text-base font-semibold" title={modelName}>{modelName}</Dialog.Title>
			{picker}
			{openRoom}
		</header> : options.length > 1 || mode !== "text.generate" ? <div className="flex items-center gap-1 border-b px-2 py-1.5">
			{picker ?? <span className="min-w-0 flex-1 truncate px-1 text-sm font-medium">{label}</span>}
			{openRoom}
			{mode !== "text.generate" ? <Button size="icon-sm" variant="ghost" aria-label={t("close")} onClick={close}><X /></Button> : null}
		</div> : null}
		<React.Suspense fallback={<p role="status" className="p-4 text-sm">{t("loading", { label })}</p>}>
			{mode === "text.generate" ? <TryPanel key={target} session={session} model={target} modelName={modelName} onClose={docked ? close : undefined} />
				: mode === "audio.realtime" ? (open ? <TryRealtime model={target} /> : null)
				: <TryForm key={mode + target} mode={mode} model={target} batchMode={options.find(item => item.mode !== "batch")?.mode} />}
		</React.Suspense>
	</div>;

	return <TryContext.Provider value={value}>
		<div className="flex items-start overflow-x-clip">
			{/* A layer over everything while dragging gives the resize cursor and stops text selection,
			    without restyling the page (a class on this wrapper restyles every element in it). */}
			{resizing ? <div aria-hidden className="fixed inset-0 z-50 cursor-col-resize" /> : null}
			<div
				className="min-w-0 flex-1 [&_section]:[content-visibility:auto] [&_section]:[contain-intrinsic-size:auto_700px]"
			>
				{children}
			</div>
			{docked ? <aside
				data-model-try-open={open || undefined}
				aria-label={t("tryModel", { model: modelName })}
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
						visibility: visible ? "visible" : "hidden",
						transition: visible || still ? "none" : `visibility 0s linear ${SLIDE_MS}ms`,
					}}
				>
					<div
						role="separator"
						aria-orientation="vertical"
						aria-label={t("resize")}
						aria-valuemin={MIN_WIDTH}
						aria-valuemax={MAX_WIDTH}
						aria-valuenow={width}
						tabIndex={0}
						title={t("drag")}
						onPointerDown={startResize}
						onDoubleClick={() => saveWidth(DEFAULT_WIDTH)}
						onKeyDown={(event) => {
							if (event.key === "ArrowLeft") { event.preventDefault(); saveWidth(width + 32); }
							if (event.key === "ArrowRight") { event.preventDefault(); saveWidth(width - 32); }
						}}
						className="group absolute inset-y-0 left-0 z-10 w-2 touch-none cursor-col-resize focus-visible:outline-none"
					>
						<span className={`absolute inset-y-0 left-0 w-0.5 transition-colors group-hover:bg-primary group-focus-visible:bg-primary ${resizing ? "bg-primary" : "bg-transparent"}`} />
					</div>
					{panel}
				</div> : null}
			</aside> : <Dialog.Root open={open} onOpenChange={setOpen}>
				<Dialog.Portal>
					<MobileTryScreen>
						<Dialog.Description className="sr-only">{t("tryModel", { model: modelName })}</Dialog.Description>
						{panel}
					</MobileTryScreen>
				</Dialog.Portal>
			</Dialog.Root>}
		</div>
	</TryContext.Provider>;
}

export function ModelTryButton({ className, compact = false }: { className?: string; compact?: boolean }) {
	const t = useTranslations("Catalogue.modelTry");
	const state = useModelTry();
	if (!state) return null;
	return <Button type="button" variant={state.open ? "secondary" : "outline"} size={compact ? "icon-sm" : "sm"} className={className} aria-pressed={state.open} aria-label={compact ? t("tryModel", { model: state.modelName }) : undefined} onClick={state.toggle}>
		<MessageSquare className="h-4 w-4" />
		{compact ? null : t("tryIt")}
	</Button>;
}



// Survives panel dismissal and viewport changes, but ends when leaving the model.
type TrySession = { draft: string; turns: Turn[] };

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
const TryPanel = React.memo(function TryPanel({ model, modelName, onClose, session }: { session: { read: () => TrySession; save: (next: TrySession) => void }; model: string; modelName: string; onClose?: () => void }) {
	const t = useTranslations("Catalogue.modelTry");
	const locale = useLocale();
	const active = React.useRef<AbortController | null>(null);
	const [sending, setSending] = React.useState(false);
	const [turns, setTurns] = React.useState(() => session.read().turns);
	const [draft, setDraft] = React.useState(() => session.read().draft);
	React.useLayoutEffect(() => {
		if (!sending) session.save({ draft, turns });
	}, [draft, turns, sending, session]);
	const [signInToken] = React.useState(() => crypto.randomUUID());
	const anonymous = React.useRef(false);
	React.useEffect(() => {
		void createClient().auth.getSession().then(({ data, error }) => {
			anonymous.current = !error && !data.session;
		}).catch(() => { anonymous.current = false; });
	}, []);
	const signInReturn = () => {
		const url = new URL(window.location.href);
		url.searchParams.set("tryReturn", signInToken);
		return url.pathname + url.search;
	};

	const [error, setError] = React.useState<SendError | null>(null);
	const [showCode, setShowCode] = React.useState(false);
	const [wrap, setWrap] = React.useState(true);
	const [example, setExample] = React.useState(modelTryExamples[0]);
	const [copiedIndex, setCopiedIndex] = React.useState<number | null>(null);
	const [metadataIndex, setMetadataIndex] = React.useState<number | null>(null);
	const scrollRef = React.useRef<HTMLDivElement>(null);
	const follow = React.useRef(true);
	const inputRef = React.useRef<HTMLTextAreaElement>(null);

	React.useEffect(() => () => active.current?.abort(), []);
	React.useLayoutEffect(() => {
		const list = scrollRef.current;
		if (list && follow.current) list.scrollTop = list.scrollHeight;
	}, [turns, showCode]);

	const run = async (history: Turn[]) => {
		if (active.current) return;
		const controller = new AbortController();
		active.current = controller;
		follow.current = true;
		const last = history[history.length - 1];
		session.save({ draft: last.content, turns: history.slice(0, -1) });
		let content = "";
		let frame = 0;
		const publish = () => {
			frame = 0;
			if (controller.signal.aborted) return;
			setTurns([...history, { role: "assistant", content }]);
		};
		publish();
		setError(null);
		setSending(true);
		const fail = (failure: SendError) => {
			if (controller.signal.aborted) return;
			setError(failure);
			setTurns(history.slice(0, -1));
			setDraft(last.content);
		};
		try {
			const result = await streamReply(model, history, controller.signal, (delta) => {
				content += delta;
				if (!frame) frame = requestAnimationFrame(publish);
			}, t("error"));
			if (controller.signal.aborted) return;
			if ("error" in result) return fail(result.error);
			setTurns([...history, { role: "assistant", content, usage: result.usage, meta: result.meta }]);
			captureProductEvent("model_try_succeeded", { model_id: model });
		} catch {
			fail({ kind: "other", message: t("error") });
		} finally {
			cancelAnimationFrame(frame);
			controller.abort();
			active.current = null;
			setSending(false);
		}
	};

	const stop = () => {
		active.current?.abort();
		const previous = session.read();
		setTurns(previous.turns);
		setDraft(previous.draft);
	};

	const send = (input?: string) => {
		const text = (input ?? draft).trim();
		if (!text || sending) return;
		setDraft("");
		void run([...turns, { role: "user", content: text }]);
	};

	const copy = async (index: number) => {
		if (await writeClipboardText(turns[index].content)) {
			setCopiedIndex(index);
			window.setTimeout(() => setCopiedIndex((current) => (current === index ? null : current)), 1500);
		}
	};

	const openChat = (upTo: Turn[]) => void openInChat(model, modelName, upTo, locale).catch(() => setError({ kind: "other", message: t("error") }));
	const code = showCode ? modelTryCode(example, modelTryRequest(model, turns)) : "";
	const languages = modelTryExamples.filter((item) => item.group === example.group);
	const [copyResult, setCopyResult] = React.useState<{ code: string; ok: boolean } | null>(null);
	const copyStatus = copyResult?.code === code ? (copyResult.ok ? t("copied") : t("retryCopy")) : t("copy");
	const copyCode = async () => {
		const ok = await writeClipboardText(code);
		setCopyResult({ code, ok });
		if (ok) captureProductEvent("quickstart_code_copied", {
			model_id: model, language: example.id, endpoint: example.group === "Anthropic SDK" ? "messages" : "responses", code_kind: "request",
		});
	};

	return <>
		<div className="flex items-center justify-end gap-1 border-b px-2 py-1.5">
			<Button type="button" variant={showCode ? "secondary" : "ghost"} size="sm" className="h-8 px-2" aria-pressed={showCode} onClick={() => setShowCode((current) => !current)}>
				<Code2 className="h-4 w-4" />{t("code")}
			</Button>
			<Button type="button" variant="ghost" size="sm" className="h-8 px-2" disabled={turns.length === 0 || sending} onClick={() => openChat(turns)}>
				<ArrowUpRight className="h-4 w-4" />{t("openChat")}
			</Button>
			{onClose ? <Button type="button" variant="ghost" size="icon-sm" aria-label={t("close")} onClick={onClose}><X className="h-4 w-4" /></Button> : null}
		</div>
		{showCode ? <div className="flex min-h-0 flex-1 flex-col gap-3 p-3">
			<div className="flex gap-2">
				<Select value={example.group} onValueChange={(group) => {
					const options = modelTryExamples.filter((item) => item.group === group);
					setExample(options.find((item) => item.title === example.title) ?? options[0]);
				}}>
					<SelectTrigger size="sm" aria-label={t("integration")} className="min-w-0 flex-1 px-2"><SelectValue /></SelectTrigger>
					<SelectContent>{integrationGroups.map((group) => <SelectItem key={group} value={group}>{group}</SelectItem>)}</SelectContent>
				</Select>
				<Select value={example.title} onValueChange={(title) => setExample(languages.find((item) => item.title === title) ?? example)}>
					<SelectTrigger size="sm" aria-label={t("language")} className="w-28 px-2"><SelectValue /></SelectTrigger>
					<SelectContent>{languages.map(({ title }) => <SelectItem key={title} value={title}>{title}</SelectItem>)}</SelectContent>
				</Select>
			</div>
			{example.group === "Phaseo Agent SDK" ? <p className="text-xs text-muted-foreground">{t("agent")}</p> : null}
			<ScrollArea key={example.id} wrapContent scrollBarOrientation={wrap ? "vertical" : "both"} className="min-h-0 flex-1 rounded-md bg-muted" viewportClassName="overscroll-contain">
				<pre className={wrap ? "whitespace-pre-wrap [overflow-wrap:anywhere] p-3 font-mono text-xs leading-relaxed" : "w-max p-3 font-mono text-xs leading-relaxed"}>{code}</pre>
			</ScrollArea>
			<div className="flex items-center justify-between gap-2">
				<Button asChild size="sm" variant="outline"><a href={localizeHref("/settings/keys", locale)} onClick={() => {
					captureProductEvent("quickstart_api_key_clicked", { model_id: model });
					rememberModelTryAttribution(model);
				}}>{t("apiKey")}</a></Button>
				<Button type="button" size="icon-sm" className="ml-auto" aria-label={t("wrap")} title={t("wrap")} aria-pressed={wrap} variant={wrap ? "secondary" : "ghost"} onClick={() => setWrap(!wrap)}>
					<WrapText className="size-4" />
				</Button>
				<Button type="button" size="sm" onClick={copyCode} aria-live="polite">{copyStatus}</Button>
			</div>
		</div> : <>
			<ScrollArea wrapContent viewportRef={scrollRef} viewportProps={{ onScroll: ({ currentTarget: list }) => {
				follow.current = list.scrollHeight - list.scrollTop - list.clientHeight < 48;
			} }} className="min-h-0 flex-1" viewportClassName="overscroll-contain">
				<div className="space-y-4 px-4 py-3 text-sm [overflow-wrap:anywhere]">
				{turns.length === 0 ? <div className="flex flex-col gap-2 pt-2">
					<p className="text-xs text-muted-foreground">{t("tryPrompt")}</p>
					{[t("transformer"), t("typescript"), t("rewrite"), t("plants")].map((prompt) => <button key={prompt} type="button" disabled={sending} onClick={() => send(prompt)}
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
						<div className="min-w-0 leading-relaxed [&_pre]:overflow-visible! [&_pre]:whitespace-pre-wrap! [&_code]:break-words [&_table]:table-fixed [&_table]:w-full">{turn.content
							? pending ? <div className="whitespace-pre-wrap">{turn.content}</div> : <React.Suspense fallback={<div className="whitespace-pre-wrap">{turn.content}</div>}><AnswerMarkdown content={turn.content} /></React.Suspense>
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

				</div>
			</ScrollArea>
			{error ? <div role="alert" className="mx-4 mb-2 rounded-md border border-l-4 px-3 py-2 text-xs">
				{error.kind === "signed_out" ? <>{t("loginHint")} <a className="underline" onClick={() => { if (anonymous.current) saveModelTryDraft(model, draft, signInToken); }} href={localizeHref(`/sign-in?returnUrl=${encodeURIComponent(signInReturn())}`, locale)}>{t("login")}</a></>
					: error.kind === "no_credits" ? <>{t("creditsHint")} <a className="underline" onClick={() => saveModelTryDraft(model, draft)} href={localizeHref("/settings/credits", locale)}>{t("topUp")}</a> {t("allowance")}</>
					: error.message}
			</div> : null}
			<form className="mx-3 mb-3 flex shrink-0 items-end gap-2 rounded-md border p-2" onSubmit={(event) => { event.preventDefault(); send(); }}>
				<ScrollArea wrapContent className="min-w-0 flex-1" viewportClassName="max-h-[24dvh] overscroll-contain">
				<Textarea readOnly={sending} ref={inputRef} value={draft} onChange={(event) => setDraft(event.target.value)} rows={2} placeholder={turns.length ? t("follow") : t("placeholder", { model: modelName })}
					className="min-h-0 resize-none overflow-hidden [scrollbar-width:none] border-0 p-1 shadow-none focus-visible:ring-0"
					onKeyDown={(event) => { if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) { event.preventDefault(); send(); } }} />
				</ScrollArea>
				{sending
					? <Button type="button" size="icon-sm" aria-label={t("stop")} onClick={stop}><Square className="h-3 w-3 fill-current" /></Button>
					: <Button type="submit" size="icon-sm" aria-label={t("send")} disabled={!draft.trim()}><Send className="h-4 w-4" /></Button>}
			</form>
		</>}
	</>;
});
