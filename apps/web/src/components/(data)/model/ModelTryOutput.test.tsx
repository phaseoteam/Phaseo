import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";
import { TryOutput } from "./ModelTryOutput";
import type { FormMode } from "./modelTryInputs";

vi.mock("@/components/(chat)/chatMessageMetadata", () => ({ buildChatRequestLogHref: () => "/" }));

function render(mode: FormMode, raw: Record<string, unknown>, request = {}) {
	const html = renderToStaticMarkup(<TryOutput mode={mode} result={{ raw, media: [], requestId: null }} request={request} />);
	expect(html).toContain("Raw response");
	expect(html).not.toContain("<pre");
	return html;
}

it("shows the selected label and preserves ranking order", () => {
	const request = { questions: { result: { criteria: { option_1: "Chair", option_2: "Apple" } } } };
	const choice = render("decisions.make", { answers: { result: { choice: "option_2" } } }, request);
	expect(choice).toContain("Apple");
	expect(choice).not.toContain("option_2");
	const ranked = render("decisions.make", { answers: { result: { ranking: ["option_2", "option_1"] } } }, request);
	expect(ranked).toMatch(/Apple.*Chair/);
});

it("distinguishes absent fields from zero", () => {
	const html = render("extraction.extract", { answers: { total: { value: 0 }, name: { value: null, guess: "Ada" } } });
	expect(html).toContain(">0<");
	expect(html).toContain("Not found");
	expect(html).not.toContain("Ada");
});

it("separates batch replies and errors", () => {
	const rows = [{ response: { body: { choices: [{ message: { content: "Hello" } }] } } }, { error: { message: "Invalid input" } }];
	expect(render("batch", { results: { text: rows.map(row => JSON.stringify(row)).join("\n") } })).toMatch(/Hello.*Invalid input/);
});

it("reads a saved Responses batch even when text contains formatting settings", () => {
	const body = { text: { format: { type: "text" } }, output: [{ content: [{ type: "output_text", text: "OK." }] }] };
	expect(render("batch", { results: { response: { body } } })).toContain("OK.");
});

it("uses readable moderation labels while keeping raw data collapsed", () => {
	const html = render("text.moderate", { results: [{ flagged: false, category_scores: { "self-harm/intent": 0.125 } }] });
	expect(html).toContain("Self Harm / Intent");
	expect(html).toContain("12.50%");
});

it("labels signed similarities with the submitted texts", () => {
	const html = render("text.embed", { data: [{ embedding: [1] }, { embedding: [-1] }] }, { input: ["Hot", "Cold"] });
	expect(html).toMatch(/Reference.*Hot.*Cold.*-1\.0000/);
});

it("shows similarity without expanding vector data", () => {
	expect(render("text.embed", { data: [{ embedding: [1, 0] }, { embedding: [0, 1] }] })).toContain("0.0000");
});
