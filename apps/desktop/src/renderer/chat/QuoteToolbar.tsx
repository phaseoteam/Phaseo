import { useEffect, useState, type RefObject } from "react";
import { createPortal } from "react-dom";
import { MessagesSquare, Quote } from "lucide-react";
import { showToast } from "../components/ui/toast";
import { quoteInComposer, quoteLimit } from "./quote";

/**
 * The selection toolbar: selecting text in a reply offers Quote, which puts the passage in the message box as a
 * Markdown quote to reply under, and Ask in side chat (`onAskInSideChat`), which opens a side chat with the passage
 * quoted in its message box. Only replies (elements marked data-quote) offer it.
 */
export function QuoteToolbar({ root, onAskInSideChat }: { root: RefObject<HTMLElement | null>; onAskInSideChat?: (passage: string) => void }) {
	const [selection, setSelection] = useState<{ top: number; left: number; text: string }>();
	useEffect(() => {
		const update = () => {
			const current = document.getSelection(), range = current && current.rangeCount && !current.isCollapsed ? current.getRangeAt(0) : undefined;
			const reply = (node?: Node) => (node instanceof Element ? node : node?.parentElement)?.closest("[data-quote]");
			const start = reply(range?.startContainer), end = reply(range?.endContainer), text = current?.toString().trim();
			if (!range || !start || !end || !text || !root.current?.contains(start) || !root.current.contains(end)) { setSelection(undefined); return; }
			const bounds = range.getBoundingClientRect();
			setSelection({ top: bounds.top, left: bounds.left + bounds.width / 2, text });
		};
		document.addEventListener("selectionchange", update);
		// The toolbar follows the passage as the conversation scrolls.
		document.addEventListener("scroll", update, true);
		return () => { document.removeEventListener("selectionchange", update); document.removeEventListener("scroll", update, true); };
	}, [root]);
	if (!selection) return null;
	const tooLong = () => {
		if (selection.text.length <= quoteLimit) return false;
		showToast("info", "That passage is too long to quote", `Select up to ${quoteLimit.toLocaleString("en-GB")} characters.`);
		return true;
	};
	const quote = () => { if (!tooLong() && quoteInComposer(selection.text)) document.getSelection()?.removeAllRanges(); };
	const ask = () => { if (tooLong() || !onAskInSideChat) return; onAskInSideChat(selection.text); document.getSelection()?.removeAllRanges(); };
	const button = "flex h-7 items-center gap-1.5 rounded-md px-2 text-xs font-medium hover:bg-muted [&_svg]:size-3.5";
	return createPortal(<div role="toolbar" aria-label="Selected text" style={{ top: Math.max(8, selection.top - 40), left: selection.left }}
		className="fixed z-50 flex -translate-x-1/2 items-center gap-0.5 rounded-md border border-border bg-popover p-0.5 text-popover-foreground shadow-md">
		{/* Keeps the selection: the buttons take no focus on press. */}
		<button type="button" onMouseDown={event => event.preventDefault()} onClick={quote} className={button}><Quote />Quote</button>
		{onAskInSideChat && <button type="button" onMouseDown={event => event.preventDefault()} onClick={ask} className={button}><MessagesSquare />Ask in side chat</button>}
	</div>, document.body);
}
