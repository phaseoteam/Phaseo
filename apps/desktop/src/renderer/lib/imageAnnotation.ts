/**
 * Drawing on an image before it is sent: the marks, their geometry, the undo stack and how they paint. Marks are kept in
 * the image's natural pixels, so the same paint runs on the screen (scaled to the fitted size and the device pixel ratio)
 * and on the full-size image that is sent.
 */

export type Point = { x: number; y: number };
export type Size = { width: number; height: number };
export type AnnotationTool = "pen" | "arrow" | "rect" | "text";

export type Mark =
	| { kind: "pen"; color: string; width: number; points: Point[] }
	| { kind: "arrow"; color: string; width: number; from: Point; to: Point }
	| { kind: "rect"; color: string; width: number; from: Point; to: Point }
	| { kind: "text"; color: string; size: number; at: Point; text: string };

export const annotationColors = [
	{ value: "#ef4444", label: "Red" },
	{ value: "#f59e0b", label: "Orange" },
	{ value: "#22c55e", label: "Green" },
	{ value: "#3b82f6", label: "Blue" },
	{ value: "#ffffff", label: "White" },
	{ value: "#000000", label: "Black" },
] as const;
/** Stroke widths in screen pixels; text is sized from the same choice. */
export const annotationWidths = [{ value: 2, label: "Thin" }, { value: 4, label: "Medium" }, { value: 8, label: "Thick" }] as const;
export const textSizeFor = (width: number) => 12 + width * 3;

/** The largest size with the image's shape that fits the space, never larger than the image itself. */
export function fitSize(natural: Size, space: Size): Size {
	if (natural.width <= 0 || natural.height <= 0 || space.width <= 0 || space.height <= 0) return { width: 0, height: 0 };
	const scale = Math.min(1, space.width / natural.width, space.height / natural.height);
	return { width: natural.width * scale, height: natural.height * scale };
}

/** A pointer position on the shown image, in the image's natural pixels, kept inside the image. */
export function toNatural(client: Point, box: { left: number; top: number; width: number; height: number }, natural: Size): Point {
	const x = ((client.x - box.left) / box.width) * natural.width, y = ((client.y - box.top) / box.height) * natural.height;
	return { x: Math.min(natural.width, Math.max(0, x)), y: Math.min(natural.height, Math.max(0, y)) };
}

/** Natural pixels per screen pixel: a 4 px pen on a half-size preview is 8 px on the sent image. */
export const naturalPerScreen = (displayWidth: number, naturalWidth: number) => displayWidth > 0 ? naturalWidth / displayWidth : 1;

/** The two ends of an arrow's head, or nothing when the arrow is shorter than its line is wide. */
export function arrowHead(from: Point, to: Point, width: number): [Point, Point] | undefined {
	const dx = to.x - from.x, dy = to.y - from.y, length = Math.hypot(dx, dy);
	if (length < Math.max(width, 1)) return;
	const angle = Math.atan2(dy, dx), head = Math.min(width * 4 + 6, length * 0.6), spread = Math.PI / 7;
	const end = (turn: number): Point => ({ x: to.x - head * Math.cos(angle + turn), y: to.y - head * Math.sin(angle + turn) });
	return [end(-spread), end(spread)];
}

/** The rectangle two corners span, whichever way it was dragged. */
export function rectBetween(from: Point, to: Point) {
	return { x: Math.min(from.x, to.x), y: Math.min(from.y, to.y), width: Math.abs(to.x - from.x), height: Math.abs(to.y - from.y) };
}

/** Whether a mark has anything to show: a pen needs to move, an arrow or box needs some size, text needs characters. */
export function isVisibleMark(mark: Mark): boolean {
	if (mark.kind === "text") return mark.text.trim() !== "";
	if (mark.kind === "pen") return mark.points.length > 1;
	if (mark.kind === "arrow") return Boolean(arrowHead(mark.from, mark.to, mark.width));
	const rect = rectBetween(mark.from, mark.to);
	return rect.width >= 1 && rect.height >= 1;
}

/** The part of a 2D canvas context the paint uses, so tests can record it. */
export type PaintContext = Pick<CanvasRenderingContext2D, "beginPath" | "moveTo" | "lineTo" | "quadraticCurveTo" | "stroke" | "strokeRect" | "strokeText" | "fillText"> & {
	strokeStyle: CanvasRenderingContext2D["strokeStyle"]; fillStyle: CanvasRenderingContext2D["fillStyle"]; lineWidth: number; lineCap: CanvasLineCap; lineJoin: CanvasLineJoin; font: string; textBaseline: CanvasTextBaseline;
};

const textFont = (size: number) => `600 ${size}px system-ui, sans-serif`;
/** Dark text gets a light outline and light text a dark one, so a label reads on any picture. */
const outlineFor = (color: string) => color === "#000000" ? "rgba(255,255,255,0.85)" : "rgba(0,0,0,0.6)";

/** Paints marks in natural pixels; the caller sets any scale on the context first. */
export function paintMarks(context: PaintContext, marks: readonly Mark[]) {
	context.lineCap = "round"; context.lineJoin = "round";
	for (const mark of marks) {
		if (mark.kind === "text") {
			context.font = textFont(mark.size); context.textBaseline = "top";
			context.lineWidth = mark.size / 7; context.strokeStyle = outlineFor(mark.color); context.fillStyle = mark.color;
			context.strokeText(mark.text, mark.at.x, mark.at.y); context.fillText(mark.text, mark.at.x, mark.at.y);
			continue;
		}
		context.strokeStyle = mark.color; context.lineWidth = mark.width;
		if (mark.kind === "rect") { const rect = rectBetween(mark.from, mark.to); context.strokeRect(rect.x, rect.y, rect.width, rect.height); continue; }
		context.beginPath();
		if (mark.kind === "arrow") {
			const head = arrowHead(mark.from, mark.to, mark.width);
			if (!head) continue;
			context.moveTo(mark.from.x, mark.from.y); context.lineTo(mark.to.x, mark.to.y);
			context.moveTo(head[0].x, head[0].y); context.lineTo(mark.to.x, mark.to.y); context.lineTo(head[1].x, head[1].y);
		} else {
			// A smooth line through the midpoints, each sample a control point, so a fast stroke has no corners.
			const [first, ...rest] = mark.points;
			if (!first) continue;
			context.moveTo(first.x, first.y);
			rest.forEach((point, index) => {
				const next = rest[index + 1];
				if (next) context.quadraticCurveTo(point.x, point.y, (point.x + next.x) / 2, (point.y + next.y) / 2); else context.lineTo(point.x, point.y);
			});
		}
		context.stroke();
	}
}

/** Undo history: each step is the whole list of marks, so clear is one undoable step too. */
export type AnnotationHistory = { past: Mark[][]; present: Mark[]; future: Mark[][] };
export const emptyHistory = (): AnnotationHistory => ({ past: [], present: [], future: [] });
export function commitMarks(history: AnnotationHistory, present: Mark[]): AnnotationHistory {
	return { past: [...history.past, history.present], present, future: [] };
}
export const addMark = (history: AnnotationHistory, mark: Mark) => isVisibleMark(mark) ? commitMarks(history, [...history.present, mark]) : history;
export const clearMarks = (history: AnnotationHistory) => history.present.length ? commitMarks(history, []) : history;
export function undoMarks(history: AnnotationHistory): AnnotationHistory {
	const previous = history.past.at(-1);
	return previous ? { past: history.past.slice(0, -1), present: previous, future: [history.present, ...history.future] } : history;
}
export function redoMarks(history: AnnotationHistory): AnnotationHistory {
	const [next, ...future] = history.future;
	return next ? { past: [...history.past, history.present], present: next, future } : history;
}

/** JPEG and WebP keep their format; anything else (PNG, GIF, BMP, AVIF) is sent as a PNG. */
export const annotatedType = (mimeType: string) => mimeType === "image/jpeg" || mimeType === "image/webp" ? mimeType : "image/png";
export function annotatedName(name: string, mimeType: string) {
	const type = annotatedType(mimeType), dot = name.lastIndexOf("."), stem = dot > 0 ? name.slice(0, dot) : name || "image";
	const extension = type === "image/jpeg" ? (/\.jpe?g$/i.exec(name)?.[0] ?? ".jpg") : type === "image/webp" ? ".webp" : ".png";
	return `${stem}${extension}`;
}
/** The type an image file name implies, for stored attachments whose bytes arrive as a data URL. */
export function imageTypeOf(name: string, dataUrl?: string) {
	const declared = dataUrl && /^data:(image\/[a-z0-9.+-]+)[;,]/i.exec(dataUrl)?.[1];
	if (declared) return declared.toLowerCase();
	const extension = /\.([a-z0-9]+)$/i.exec(name)?.[1]?.toLowerCase();
	return extension === "jpg" || extension === "jpeg" ? "image/jpeg" : extension ? `image/${extension}` : "image/png";
}
