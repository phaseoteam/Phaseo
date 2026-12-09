import { useEffect, useRef } from "react";
import { Pause, Play, Square, Volume2 } from "lucide-react";
import { canReadAloud, readAloudPlayer, readAloudRates, useReadAloud, useReadingMessage } from "../lib/readAloud";
import { findSpoken } from "../lib/readAloudText";
import { Select } from "../components/Select";
import { cn } from "../lib/utils";

const buttonClass = "grid size-7 place-items-center rounded-md text-muted-foreground transition-colors hover:bg-muted hover:text-foreground [&_svg]:size-3.5";

/** Read aloud in a reply's actions row; Stop reading while that reply is being read. */
export function ReadAloudButton({ taskId, messageId, text }: { taskId: string; messageId: string; text: string }) {
	const reading = useReadingMessage(messageId);
	if (!canReadAloud() || !text.trim()) return null;
	const label = reading ? "Stop reading" : "Read aloud";
	return <button type="button" aria-label={label} title={label} aria-pressed={reading} onClick={() => reading ? readAloudPlayer().stop() : readAloudPlayer().play({ taskId, messageId, markdown: text })} className={cn(buttonClass, reading && "text-foreground")}>{reading ? <Square /> : <Volume2 />}</button>;
}

const rateLabel = (rate: number) => `${rate}×`;

/** The mini player above the message box while a reply in this chat is read: pause or resume, stop, and speed. */
export function ReadAloudBar({ taskId }: { taskId: string }) {
	const state = useReadAloud();
	// Switching chats, or leaving the chat, stops reading.
	useEffect(() => () => { if (canReadAloud()) readAloudPlayer().stopUnless(undefined); }, [taskId]);
	useReadAloudHighlight();
	if (state.error && state.status === "idle") return <div className="mx-auto w-full max-w-[760px] px-6 pb-2">
		<div role="alert" className="flex items-center gap-2 rounded-md border border-border px-3 py-1.5 text-[13px] text-destructive">
			<span className="min-w-0 flex-1">{state.error}</span>
			<button type="button" onClick={() => readAloudPlayer().stop()} className="rounded-md px-1.5 text-xs font-medium text-foreground hover:bg-muted">Dismiss</button>
		</div>
	</div>;
	if (state.status === "idle" || state.taskId !== taskId) return null;
	const playing = state.status === "playing";
	return <div className="mx-auto w-full max-w-[760px] px-6 pb-2">
		<div role="region" aria-label="Read aloud" className="flex items-center gap-1 rounded-md border border-border bg-background py-1 pr-1 pl-3 text-[13px] shadow-xs">
			<Volume2 aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
			<span className="ml-1 min-w-0 flex-1 truncate"><span aria-live="polite">{playing ? "Reading aloud" : "Paused"}</span><span className="ml-2 text-xs text-muted-foreground">Sentence {state.index + 1} of {state.chunks.length}</span></span>
			<button type="button" aria-label={playing ? "Pause" : "Resume"} title={playing ? "Pause" : "Resume"} onClick={() => playing ? readAloudPlayer().pause() : readAloudPlayer().resume()} className={buttonClass}>{playing ? <Pause /> : <Play />}</button>
			<button type="button" aria-label="Stop reading" title="Stop reading" onClick={() => readAloudPlayer().stop()} className={buttonClass}><Square /></button>
			<div className="w-24"><Select label="Reading speed" value={String(state.rate)} onValueChange={value => readAloudPlayer().setRate(Number(value))} options={readAloudRates.map(rate => ({ value: String(rate), label: rateLabel(rate) }))} /></div>
		</div>
	</div>;
}

type Highlights = { set: (name: string, value: unknown) => void; delete: (name: string) => void };
const registry = () => (globalThis.CSS as unknown as { highlights?: Highlights } | undefined)?.highlights;
const HighlightClass = (globalThis as unknown as { Highlight?: new (...ranges: Range[]) => unknown }).Highlight;
/** Text Read aloud skips on the page: action labels, hidden headings and code blocks' buttons. */
const ignored = ".message-code-actions, [data-find-ignore], .sr-only, .message-table-copy";

/**
 * Marks the sentence being read, and the word when the voice reports words, with the CSS Custom Highlight API,
 * so the reply's DOM is never changed. A sentence that is not on the page as written (a code block's mention) is skipped.
 */
function useReadAloudHighlight() {
	const state = useReadAloud();
	const place = useRef<{ messageId?: string; index: number; from: number; word: number }>({ index: -1, from: 0, word: 0 });
	useEffect(() => {
		const highlights = registry();
		const clear = () => { highlights?.delete("read-aloud-sentence"); highlights?.delete("read-aloud-word"); };
		if (!highlights || !HighlightClass || state.status === "idle" || !state.messageId) { clear(); place.current = { index: -1, from: 0, word: 0 }; return; }
		const host = document.querySelector(`[data-conversation-id="message:${CSS.escape(state.messageId)}"]`);
		const chunk = state.chunks[state.index];
		if (!host || !chunk) { clear(); return; }
		const nodes: Text[] = [];
		const walker = document.createTreeWalker(host, NodeFilter.SHOW_TEXT, { acceptNode: node => node.parentElement?.closest(ignored) ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT });
		for (let node = walker.nextNode(); node; node = walker.nextNode()) nodes.push(node as Text);
		const starts: number[] = [];
		let text = "";
		for (const node of nodes) { starts.push(text.length); text += node.data; }
		const range = (start: number, end: number) => {
			const locate = (position: number, isEnd: boolean) => { let index = starts.length - 1; while (index > 0 && (isEnd ? starts[index] >= position : starts[index] > position)) index--; return { node: nodes[index], offset: position - starts[index] }; };
			const from = locate(start, false), to = locate(end, true), value = document.createRange();
			value.setStart(from.node, from.offset); value.setEnd(to.node, to.offset);
			return value;
		};
		// Sentences are found in order, each after the one before, so repeated words land in the right place.
		if (place.current.messageId !== state.messageId || state.index < place.current.index) place.current = { messageId: state.messageId, index: -1, from: 0, word: 0 };
		const sentence = findSpoken(text, chunk.text, place.current.from);
		if (!sentence) { clear(); return; }
		if (place.current.index !== state.index) place.current = { messageId: state.messageId, index: state.index, from: sentence.start, word: sentence.start };
		highlights.set("read-aloud-sentence", new HighlightClass(range(sentence.start, sentence.end)));
		const word = state.word && state.word.start >= chunk.start ? findSpoken(text, state.text.slice(state.word.start, state.word.start + state.word.length), place.current.word, sentence.end, false) : undefined;
		// Words are reported in order, so each is looked for after the last one found.
		if (!state.word) place.current.word = sentence.start;
		if (word) { place.current.word = word.end; highlights.set("read-aloud-word", new HighlightClass(range(word.start, word.end))); } else highlights.delete("read-aloud-word");
	}, [state]);
	useEffect(() => () => { registry()?.delete("read-aloud-sentence"); registry()?.delete("read-aloud-word"); }, []);
}
