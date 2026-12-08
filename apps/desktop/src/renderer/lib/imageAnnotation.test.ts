import { describe, expect, it } from "vitest";
import { addMark, annotatedName, annotatedType, arrowHead, clearMarks, emptyHistory, fitSize, imageTypeOf, isVisibleMark, naturalPerScreen, paintMarks, rectBetween, redoMarks, toNatural, undoMarks, type Mark, type PaintContext } from "./imageAnnotation";

const pen = (x: number): Mark => ({ kind: "pen", color: "#ef4444", width: 4, points: [{ x, y: 0 }, { x: x + 10, y: 10 }] });

describe("arrow heads", () => {
	it("points both ends back along the line, symmetric about it", () => {
		const [left, right] = arrowHead({ x: 0, y: 0 }, { x: 100, y: 0 }, 4)!;
		expect(left.x).toBeCloseTo(right.x);
		expect(left.x).toBeLessThan(100);
		expect(left.y).toBeCloseTo(-right.y);
		// The head is 4 × width + 6 long, opened by π/7 either side.
		expect(Math.hypot(100 - left.x, left.y)).toBeCloseTo(22);
		expect(Math.abs(Math.atan2(left.y, 100 - left.x))).toBeCloseTo(Math.PI / 7);
	});
	it("shrinks on a short arrow and is left out when shorter than the line is wide", () => {
		const [left] = arrowHead({ x: 0, y: 0 }, { x: 0, y: 10 }, 4)!;
		expect(Math.hypot(left.x, 10 - left.y)).toBeCloseTo(6);
		expect(arrowHead({ x: 0, y: 0 }, { x: 2, y: 0 }, 4)).toBeUndefined();
	});
});

describe("display to natural size", () => {
	it("fits without enlarging and maps the pointer into natural pixels", () => {
		expect(fitSize({ width: 4000, height: 2000 }, { width: 1000, height: 1000 })).toEqual({ width: 1000, height: 500 });
		expect(fitSize({ width: 200, height: 100 }, { width: 1000, height: 1000 })).toEqual({ width: 200, height: 100 });
		const box = { left: 10, top: 20, width: 1000, height: 500 };
		expect(toNatural({ x: 510, y: 270 }, box, { width: 4000, height: 2000 })).toEqual({ x: 2000, y: 1000 });
		// Outside the image clamps to its edge.
		expect(toNatural({ x: -50, y: 900 }, box, { width: 4000, height: 2000 })).toEqual({ x: 0, y: 2000 });
		expect(naturalPerScreen(1000, 4000)).toBe(4);
	});
	it("normalises a rectangle dragged in any direction", () => {
		expect(rectBetween({ x: 50, y: 40 }, { x: 10, y: 60 })).toEqual({ x: 10, y: 40, width: 40, height: 20 });
	});
});

describe("undo stack", () => {
	it("undoes and redoes, and a new mark drops the redo branch", () => {
		let history = addMark(addMark(emptyHistory(), pen(0)), pen(1));
		expect(history.present).toHaveLength(2);
		history = undoMarks(history);
		expect(history.present).toEqual([pen(0)]);
		history = redoMarks(history);
		expect(history.present).toHaveLength(2);
		history = addMark(undoMarks(history), pen(2));
		expect(history.present).toEqual([pen(0), pen(2)]);
		expect(redoMarks(history)).toBe(history);
	});
	it("clears as one undoable step and ignores empty marks", () => {
		let history = addMark(emptyHistory(), pen(0));
		history = clearMarks(history);
		expect(history.present).toEqual([]);
		expect(undoMarks(history).present).toEqual([pen(0)]);
		expect(clearMarks(emptyHistory())).toEqual(emptyHistory());
		expect(addMark(history, { kind: "text", color: "#000000", size: 20, at: { x: 0, y: 0 }, text: "  " })).toBe(history);
		expect(isVisibleMark({ kind: "pen", color: "#000000", width: 4, points: [{ x: 0, y: 0 }] })).toBe(false);
		expect(undoMarks(emptyHistory())).toEqual(emptyHistory());
	});
});

describe("paint", () => {
	it("draws each kind of mark", () => {
		const calls: string[] = [];
		const record = (name: string) => (...args: unknown[]) => { calls.push(`${name}(${args.map(value => typeof value === "number" ? Math.round(value) : value).join(",")})`); };
		const context = { beginPath: record("beginPath"), moveTo: record("moveTo"), lineTo: record("lineTo"), quadraticCurveTo: record("quadraticCurveTo"), stroke: record("stroke"), strokeRect: record("strokeRect"), strokeText: record("strokeText"), fillText: record("fillText"), strokeStyle: "", fillStyle: "", lineWidth: 0, lineCap: "butt", lineJoin: "miter", font: "", textBaseline: "alphabetic" } as PaintContext;
		paintMarks(context, [
			{ kind: "pen", color: "#ef4444", width: 4, points: [{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 20, y: 10 }] },
			{ kind: "rect", color: "#22c55e", width: 2, from: { x: 30, y: 30 }, to: { x: 10, y: 10 } },
			{ kind: "text", color: "#000000", size: 21, at: { x: 5, y: 6 }, text: "Here" },
		]);
		expect(calls).toEqual(["beginPath()", "moveTo(0,0)", "quadraticCurveTo(10,0,15,5)", "lineTo(20,10)", "stroke()", "strokeRect(10,10,20,20)", "strokeText(Here,5,6)", "fillText(Here,5,6)"]);
		expect(context.font).toBe("600 21px system-ui, sans-serif");
		expect(context.lineWidth).toBe(3);
	});
});

describe("file type and name", () => {
	it("keeps JPEG and WebP, sends the rest as PNG", () => {
		expect(annotatedType("image/jpeg")).toBe("image/jpeg");
		expect(annotatedType("image/gif")).toBe("image/png");
		expect(annotatedName("shot.JPEG", "image/jpeg")).toBe("shot.JPEG");
		expect(annotatedName("anim.gif", "image/gif")).toBe("anim.png");
		expect(annotatedName("", "image/png")).toBe("image.png");
		expect(imageTypeOf("a.jpg")).toBe("image/jpeg");
		expect(imageTypeOf("a.png", "data:image/webp;base64,AAAA")).toBe("image/webp");
	});
});
