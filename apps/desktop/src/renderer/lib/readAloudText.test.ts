import { describe, expect, it } from "vitest";
import { findSpoken, readAloudText, speechChunks } from "./readAloudText";

describe("readAloudText", () => {
	it("reads Markdown as plain prose", () => {
		expect(readAloudText("## Plan\n\nThis is **bold**, _italic_ and ~~gone~~ text.\n\n- one\n- two\n1. three")).toBe("Plan.\n\nThis is bold, italic and gone text.\n\none.\ntwo.\nthree.");
	});

	it("says a code block is there instead of reading it", () => {
		expect(readAloudText("Run this:\n\n```ts\nconst a = 1;\n```\n\nThen go.")).toBe("Run this:\n\nCode block.\n\nThen go.");
		expect(readAloudText("~~~\nraw\n~~~")).toBe("Code block.");
	});

	it("keeps an unfinished code block out too", () => {
		expect(readAloudText("Look:\n```\nnever closed")).toBe("Look:\n\nCode block.");
	});

	it("reads inline code as its text", () => {
		expect(readAloudText("Set `key_id` to null.")).toBe("Set key_id to null.");
	});

	it("reads links as their text and bare addresses as a link", () => {
		expect(readAloudText("See [the docs](https://docs.phaseo.app/x) or https://phaseo.app/settings now.")).toBe("See the docs or a link now.");
		expect(readAloudText("![A chart](chart.png)")).toBe("Image: A chart.");
		expect(readAloudText("<https://phaseo.app>")).toBe("a link");
	});

	it("reads tables row by row", () => {
		expect(readAloudText("| Model | Price |\n|---|---|\n| GPT-6 | $1 |")).toBe("Model, Price.\nGPT-6, $1.");
	});

	it("drops quotes, rules, HTML tags and maths markers", () => {
		expect(readAloudText("> Quoted line\n\n---\n\n<details><summary>More</summary>Hidden</details>")).toBe("Quoted line\n\nMore Hidden");
		expect(readAloudText("> [!NOTE]\n> Careful here.")).toBe("Note.\nCareful here.");
	});
});

describe("speechChunks", () => {
	it("splits text into sentences with where each starts", () => {
		const text = "First one. Second? Third!\n\nFourth";
		expect(speechChunks(text)).toEqual([
			{ text: "First one.", start: 0 },
			{ text: "Second?", start: 11 },
			{ text: "Third!", start: 19 },
			{ text: "Fourth", start: 27 },
		]);
	});

	it("does not split on decimals, versions or common abbreviations", () => {
		expect(speechChunks("Opus 5.5 costs $0.050, e.g. per call. Done.").map(chunk => chunk.text)).toEqual(["Opus 5.5 costs $0.050, e.g. per call.", "Done."]);
	});

	it("splits a very long sentence at commas or spaces", () => {
		const long = Array.from({ length: 60 }, (_, index) => `word${index}`).join(", ") + ".";
		const chunks = speechChunks(long);
		expect(chunks.length).toBeGreaterThan(1);
		for (const chunk of chunks) { expect(chunk.text.length).toBeLessThanOrEqual(240); expect(long.slice(chunk.start, chunk.start + chunk.text.length)).toBe(chunk.text); }
	});

	it("gives nothing for empty text", () => {
		expect(speechChunks("  \n ")).toEqual([]);
	});

	it("ends Chinese and Japanese sentences at full-width marks with no space after them", () => {
		const text = "今天天气很好。我们去公园吧！你来吗？好的．";
		expect(speechChunks(text)).toEqual([
			{ text: "今天天气很好。", start: 0 },
			{ text: "我们去公园吧！", start: 7 },
			{ text: "你来吗？", start: 14 },
			{ text: "好的．", start: 18 },
		]);
		expect(speechChunks("「はい。」と言った。次です。").map(chunk => chunk.text)).toEqual(["「はい。」", "と言った。", "次です。"]);
	});
});

describe("findSpoken", () => {
	const page = "On Phaseo list prices:\n  GPT-6 is about 46% cheaper.  Opus 5.5 tends to need fewer retries.";
	it("finds a sentence in the page's text, ignoring spacing and case", () => {
		const span = findSpoken(page, "gpt-6 is about 46% cheaper.");
		expect(span && page.slice(span.start, span.end)).toBe("GPT-6 is about 46% cheaper.");
	});
	it("finds a line whose added full stop the page does not have", () => {
		const span = findSpoken(page, "On Phaseo list prices:.");
		expect(span && page.slice(span.start, span.end)).toBe("On Phaseo list prices:");
		const heading = findSpoken("Plan\nThen", "Plan.");
		expect(heading).toEqual({ start: 0, end: 4 });
	});
	it("finds a table row read as a list of cells", () => {
		expect(findSpoken("ModelInputOutput", "Model, Input, Output.")).toEqual({ start: 0, end: 16 });
	});
	it("looks from a position on, and within a limit", () => {
		const text = "the cat and the dog";
		expect(findSpoken(text, "the", 1)).toEqual({ start: 12, end: 15 });
		expect(findSpoken(text, "dog", 0, 10)).toBeUndefined();
	});
	it("gives nothing for text that is not on the page", () => {
		expect(findSpoken(page, "Code block.")).toBeUndefined();
		expect(findSpoken(page, "")).toBeUndefined();
	});
});
