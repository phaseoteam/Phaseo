import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type PointerEvent as ReactPointerEvent, type ReactNode } from "react";
import { Check, LoaderCircle, MoveUpRight, Pencil, Redo2, Square, Trash2, Type, Undo2, X } from "lucide-react";
import { cn } from "../lib/utils";
import { isMac } from "../lib/shortcuts";
import { addMark, annotatedName, annotatedType, annotationColors, annotationWidths, clearMarks, emptyHistory, fitSize, naturalPerScreen, paintMarks, redoMarks, textSizeFor, toNatural, undoMarks, type AnnotationTool, type Mark, type Point, type Size } from "../lib/imageAnnotation";

const tools: { value: AnnotationTool; label: string; icon: ReactNode }[] = [
	{ value: "pen", label: "Pen", icon: <Pencil /> },
	{ value: "arrow", label: "Arrow", icon: <MoveUpRight /> },
	{ value: "rect", label: "Rectangle", icon: <Square /> },
	{ value: "text", label: "Text", icon: <Type /> },
];

/** Renders the marks onto the image at its natural size; JPEG and WebP keep their format, the rest become PNG. */
export async function renderAnnotatedImage(image: HTMLImageElement, marks: readonly Mark[], name: string, mimeType: string): Promise<File | undefined> {
	const canvas = document.createElement("canvas");
	canvas.width = image.naturalWidth; canvas.height = image.naturalHeight;
	const context = canvas.getContext("2d");
	if (!context) return;
	context.drawImage(image, 0, 0);
	paintMarks(context, marks);
	const type = annotatedType(mimeType);
	const blob = await new Promise<Blob | null>(resolve => canvas.toBlob(resolve, type, 0.92));
	return blob ? new File([blob], annotatedName(name, mimeType), { type, lastModified: Date.now() }) : undefined;
}

/**
 * Draws on an image before it is sent, over the whole window: pen, arrow, rectangle and text, in a few colours and widths.
 * Marks are kept in the image's natural pixels, so Done paints them onto the full-size image and hands back the file;
 * `onDone` resolves false when it could not be attached, and the drawing stays open.
 */
export function ImageAnnotator({ src, name, mimeType, onDone, onCancel }: { src: string; name: string; mimeType: string; onDone: (file: File) => Promise<boolean>; onCancel: () => void }) {
	const dialog = useRef<HTMLDialogElement>(null), stage = useRef<HTMLDivElement>(null), canvas = useRef<HTMLCanvasElement>(null), textInput = useRef<HTMLInputElement>(null);
	const [image, setImage] = useState<HTMLImageElement | null>();
	const [space, setSpace] = useState<Size>({ width: 0, height: 0 });
	const [tool, setTool] = useState<AnnotationTool>("pen");
	const [color, setColor] = useState<string>(annotationColors[0].value);
	const [width, setWidth] = useState<number>(annotationWidths[1].value);
	const [history, setHistory] = useState(emptyHistory);
	const [text, setText] = useState<{ at: Point; value: string }>();
	const [saving, setSaving] = useState(false);
	const [failed, setFailed] = useState(false);
	const live = useRef<{ pointerId: number; mark: Mark }>(undefined);
	const frame = useRef(0);

	useEffect(() => {
		const element = dialog.current, trigger = document.activeElement instanceof HTMLElement ? document.activeElement : undefined;
		element?.showModal();
		return () => { element?.close(); if (trigger?.isConnected) trigger.focus({ preventScroll: true }); };
	}, []);
	useEffect(() => {
		let active = true; const element = new Image();
		element.src = src;
		element.decode().then(() => { if (active) setImage(element); }, () => { if (active) setImage(null); });
		return () => { active = false; };
	}, [src]);
	useLayoutEffect(() => {
		const element = stage.current;
		if (!element) return;
		const observer = new ResizeObserver(([entry]) => setSpace({ width: entry.contentRect.width, height: entry.contentRect.height }));
		observer.observe(element);
		return () => observer.disconnect();
	}, []);

	const natural: Size = image ? { width: image.naturalWidth, height: image.naturalHeight } : { width: 0, height: 0 };
	const display = fitSize(natural, space);
	const scale = naturalPerScreen(display.width, natural.width);

	/** Paints the image and every mark at the shown size, in device pixels so lines stay sharp on high-density screens. */
	const paint = () => {
		const element = canvas.current, context = element?.getContext("2d");
		if (!element || !context || !image || !display.width) return;
		const ratio = window.devicePixelRatio || 1, pixelWidth = Math.round(display.width * ratio), pixelHeight = Math.round(display.height * ratio);
		if (element.width !== pixelWidth || element.height !== pixelHeight) { element.width = pixelWidth; element.height = pixelHeight; }
		context.setTransform(1, 0, 0, 1, 0, 0);
		context.clearRect(0, 0, pixelWidth, pixelHeight);
		context.setTransform(pixelWidth / natural.width, 0, 0, pixelHeight / natural.height, 0, 0);
		context.drawImage(image, 0, 0);
		paintMarks(context, live.current ? [...history.present, live.current.mark] : history.present);
	};
	useLayoutEffect(paint);
	// Pointer moves paint on the next frame with the latest marks, so a stroke never re-renders React.
	const latestPaint = useRef(paint);
	latestPaint.current = paint;
	useEffect(() => () => cancelAnimationFrame(frame.current), []);
	const repaint = () => { cancelAnimationFrame(frame.current); frame.current = requestAnimationFrame(() => latestPaint.current()); };

	const pointAt = (event: { clientX: number; clientY: number }) => toNatural({ x: event.clientX, y: event.clientY }, canvas.current!.getBoundingClientRect(), natural);
	/** The text being typed, as a mark, so Done and a click elsewhere keep it. */
	const textMark = (draft = text): Mark | undefined => draft && { kind: "text", color, size: textSizeFor(width) * scale, at: draft.at, text: draft.value.trim() };
	const commitText = (current = history) => {
		const mark = textMark();
		setText(undefined);
		const next = mark ? addMark(current, mark) : current;
		if (next !== current) setHistory(next);
		return next;
	};

	const onPointerDown = (event: ReactPointerEvent<HTMLCanvasElement>) => {
		if (event.button !== 0 || saving || live.current || !image) return;
		event.preventDefault();
		const point = pointAt(event);
		if (tool === "text") {
			commitText();
			setText({ at: point, value: "" });
			requestAnimationFrame(() => textInput.current?.focus({ preventScroll: true }));
			return;
		}
		const current = commitText();
		if (current !== history) return;
		event.currentTarget.setPointerCapture(event.pointerId);
		const strokeWidth = width * scale;
		live.current = { pointerId: event.pointerId, mark: tool === "pen" ? { kind: "pen", color, width: strokeWidth, points: [point] } : { kind: tool, color, width: strokeWidth, from: point, to: point } };
		repaint();
	};
	const onPointerMove = (event: ReactPointerEvent<HTMLCanvasElement>) => {
		const active = live.current;
		if (!active || active.pointerId !== event.pointerId) return;
		const { mark } = active;
		// A pen or stylus reports more samples than frames; the coalesced ones keep a fast stroke smooth.
		if (mark.kind === "pen") for (const sample of event.nativeEvent.getCoalescedEvents?.() ?? [event.nativeEvent]) mark.points.push(pointAt(sample));
		else if (mark.kind === "arrow" || mark.kind === "rect") mark.to = pointAt(event);
		repaint();
	};
	const finish = (event: ReactPointerEvent<HTMLCanvasElement>, keep: boolean) => {
		const active = live.current;
		if (!active || active.pointerId !== event.pointerId) return;
		live.current = undefined;
		if (keep) setHistory(current => addMark(current, active.mark));
		repaint();
	};

	const dirty = history.present.length > 0 || Boolean(text?.value.trim());
	const cancel = () => { if (saving) return; if (!dirty || window.confirm("Discard your drawing?")) onCancel(); };
	const undo = () => { if (text) { setText(undefined); return; } setHistory(undoMarks); };
	const redo = () => setHistory(redoMarks);
	const done = async () => {
		if (saving || !image) return;
		const marks = commitText().present;
		if (!marks.length) { onCancel(); return; }
		setSaving(true); setFailed(false);
		const file = await renderAnnotatedImage(image, marks, name, mimeType).catch(() => undefined);
		if (file && await onDone(file).catch(() => false)) return;
		setSaving(false); setFailed(true);
	};

	const keys = (event: ReactKeyboardEvent) => {
		if (event.nativeEvent.isComposing) return;
		if (event.target === textInput.current) {
			if (event.key === "Enter") { event.preventDefault(); commitText(); dialog.current?.focus(); }
			else if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); setText(undefined); dialog.current?.focus(); }
			return;
		}
		const mod = isMac() ? event.metaKey : event.ctrlKey;
		if (mod && event.key.toLowerCase() === "z") { event.preventDefault(); if (event.shiftKey) redo(); else undo(); }
		else if (mod && event.key.toLowerCase() === "y") { event.preventDefault(); redo(); }
	};

	const screenAt = (point: Point) => ({ left: (point.x / (natural.width || 1)) * display.width, top: (point.y / (natural.height || 1)) * display.height });
	return <dialog ref={dialog} tabIndex={-1} aria-label={`Annotate ${name}`} onKeyDown={keys} onCancel={event => { event.preventDefault(); if (text) setText(undefined); else cancel(); }}
		className="m-0 flex h-screen max-h-none w-screen max-w-none flex-col gap-3 bg-background/95 p-4 text-foreground outline-none backdrop:bg-black/70">
		<div role="toolbar" aria-label="Drawing tools" className="mx-auto flex max-w-full shrink-0 flex-wrap items-center justify-center gap-1 rounded-md border border-border bg-popover p-1 text-popover-foreground shadow-sm">
			{tools.map(entry => <ToolButton key={entry.value} label={entry.label} pressed={tool === entry.value} onClick={() => { commitText(); setTool(entry.value); }}>{entry.icon}</ToolButton>)}
			<Divider />
			<div role="radiogroup" aria-label="Colour" className="flex items-center">
				{annotationColors.map(swatch => <button key={swatch.value} type="button" role="radio" aria-checked={color === swatch.value} aria-label={swatch.label} title={swatch.label} onClick={() => setColor(swatch.value)}
					className={cn("grid size-7 place-items-center rounded-md hover:bg-muted", color === swatch.value && "bg-muted ring-1 ring-ring/60 ring-inset")}>
					<span className="size-4 rounded-[4px] ring-1 ring-foreground/25 ring-inset" style={{ background: swatch.value }} />
				</button>)}
			</div>
			<Divider />
			<div role="radiogroup" aria-label="Line width" className="flex items-center">
				{annotationWidths.map(option => <button key={option.value} type="button" role="radio" aria-checked={width === option.value} aria-label={option.label} title={option.label} onClick={() => setWidth(option.value)}
					className={cn("grid size-7 place-items-center rounded-md hover:bg-muted", width === option.value && "bg-muted ring-1 ring-ring/60 ring-inset")}>
					<span className="w-4 rounded-[1px] bg-foreground" style={{ height: Math.max(1, option.value / 2) }} />
				</button>)}
			</div>
			<Divider />
			<ToolButton label={`Undo (${isMac() ? "⌘Z" : "Ctrl+Z"})`} disabled={saving || (!text && !history.past.length)} onClick={undo}><Undo2 /></ToolButton>
			<ToolButton label={`Redo (${isMac() ? "⇧⌘Z" : "Ctrl+Shift+Z"})`} disabled={saving || !history.future.length} onClick={redo}><Redo2 /></ToolButton>
			<ToolButton label="Clear" disabled={saving || !history.present.length} onClick={() => { setText(undefined); setHistory(clearMarks); }}><Trash2 /></ToolButton>
			<Divider />
			<button type="button" onClick={cancel} disabled={saving} className="flex h-7 items-center gap-1.5 rounded-md px-2 text-[13px] text-muted-foreground hover:bg-muted hover:text-foreground disabled:opacity-40"><X className="size-4" />Cancel</button>
			<button type="button" onClick={() => void done()} disabled={saving || !image} className="flex h-7 items-center gap-1.5 rounded-md bg-primary px-2.5 text-[13px] font-medium text-primary-foreground hover:bg-primary/90 disabled:opacity-50">
				{saving ? <LoaderCircle className="size-4 animate-spin" /> : <Check className="size-4" />}Done
			</button>
		</div>
		{failed && <p role="alert" className="shrink-0 text-center text-xs text-destructive">The drawing could not be attached. Try again or cancel.</p>}
		<div ref={stage} className="relative grid min-h-0 flex-1 place-items-center">
			{image === null ? <p role="alert" className="text-sm text-muted-foreground">This image could not be loaded.</p>
				: !image ? <LoaderCircle aria-label="Loading image" className="size-5 animate-spin text-muted-foreground" />
				: <div className="relative" style={{ width: display.width, height: display.height }}>
					<canvas ref={canvas} role="img" aria-label={`Drawing on ${name}`} style={{ width: display.width, height: display.height }}
						className={cn("block touch-none rounded-md shadow-lg", tool === "text" ? "cursor-text" : "cursor-crosshair")}
						onPointerDown={onPointerDown} onPointerMove={onPointerMove} onPointerUp={event => finish(event, true)} onPointerCancel={event => finish(event, false)}
						onLostPointerCapture={event => finish(event, true)} />
					{text && <input ref={textInput} value={text.value} aria-label="Text" placeholder="Type, then Enter" onChange={event => setText({ ...text, value: event.target.value })}
						className="absolute h-auto min-w-32 rounded-md border border-ring/60 bg-background/80 px-1 py-0 font-semibold outline-none"
						style={{ ...screenAt(text.at), color, fontSize: textSizeFor(width), lineHeight: 1.2 }} />}
				</div>}
		</div>
	</dialog>;
}

function ToolButton({ label, pressed, disabled, onClick, children }: { label: string; pressed?: boolean; disabled?: boolean; onClick: () => void; children: ReactNode }) {
	return <button type="button" aria-label={label} title={label} aria-pressed={pressed} disabled={disabled} onClick={onClick}
		className={cn("grid size-7 place-items-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground disabled:opacity-40 [&_svg]:size-4", pressed && "bg-muted text-foreground")}>{children}</button>;
}

const Divider = () => <span aria-hidden className="mx-0.5 h-5 w-px bg-border" />;
