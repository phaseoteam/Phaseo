import * as z from "zod";
import { lazySchema } from "./lazy-schema";

export type DecisionValue = string | boolean;
export type DecisionInputPart =
	| { type: "input_text"; text: string }
	| { type: "input_image"; image_url: string; detail?: "low" | "high" | "auto" | "original" | null }
	| { type: "input_audio"; input_audio: { data?: string; url?: string; format?: "wav" | "mp3" } }
	| { type: "input_video"; video_url: string | { url: string } }
	| { type: "input_file"; file_data?: string; file_url?: string };
export type DecisionInput = string | Array<{ role: "user"; type?: "message"; content: string | DecisionInputPart[] }>;
export type NativeDecisionQuestion =
	| { type: "predicate"; name?: string; instructions: string }
	| { type: "box"; name?: string; instructions: string }
	| { type: "locate"; name?: string; instructions: string }
	| { type: "choice"; name?: string; instructions: string; choices: Array<{ value: DecisionValue; description?: string }> }
	| { type: "score"; name?: string; instructions: string; levels: Array<{ label: string; description?: string }> };
export type NativeDecisionRequest = {
	model: string;
	input: DecisionInput;
	questions: NativeDecisionQuestion[];
	safety_identifier?: string | null;
	provider_options?: DecisionProviderOptions;
};

/**
 * Most questions any request may carry: the highest limit a provider documents
 * (Google's Gemini Decision takes 1,000). The request schema enforces only this
 * ceiling; each route's own limit is applied after routing.
 */
export const DECISION_QUESTION_CEILING = 1000;
/**
 * Limit for a route whose capability does not declare `params.max_questions`.
 * It is what every route allowed before the limit became per route.
 */
export const DEFAULT_ROUTE_QUESTION_LIMIT = 128;

/**
 * Typed answers beyond noul, choice and score that a route serves only when its
 * capability lists them in `params.question_types` (Liquid d1.2 documents them:
 * https://docs.liquid.ai/lfm/models/decision-models.md#typed-answers).
 * `multi_choice` is a choice question with `multiple: true`.
 */
export const TYPED_DECISION_FEATURES = ["text", "number", "date", "spans", "boxes", "multi_choice"] as const;
export type TypedDecisionFeature = typeof TYPED_DECISION_FEATURES[number];

/** The typed-answer features a question needs from its route. */
export function decisionQuestionFeature(question: { type: string; multiple?: unknown }): TypedDecisionFeature | null {
	if (question.type === "choice") return question.multiple === true ? "multi_choice" : null;
	return (TYPED_DECISION_FEATURES as readonly string[]).includes(question.type) ? question.type as TypedDecisionFeature : null;
}

/**
 * A ranking question orders its options, best first, and with `top_k` keeps only the
 * first k. Any route that returns choice probabilities answers it: the route is asked the
 * same question as a choice, and the options are ordered by the probability that each is
 * the best one.
 */
export type DecisionRankingQuestion = {
	type: "ranking";
	instructions: string | Record<string, unknown> | unknown[];
	criteria: Record<string, string | null>;
	// null (sent by generated SDKs for an unset field) means every option, like undefined.
	top_k?: number | null;
};

export function isRankingQuestion(question: { type: string }): question is DecisionRankingQuestion & { type: "ranking" } {
	return question.type === "ranking";
}

/** The choice question a route is asked in place of a ranking question. */
export function rankingQuestionAsChoice(question: DecisionRankingQuestion): { type: "choice"; instructions: DecisionRankingQuestion["instructions"]; criteria: Record<string, string | null> } {
	return { type: "choice", instructions: question.instructions, criteria: question.criteria };
}

/**
 * A ranking answer built from the route's choice answer: every option ordered by its
 * probability (ties keep the caller's option order), cut to `top_k` when given.
 * A refusal, or anything that is not a choice answer, is returned unchanged.
 */
export function rankingAnswerFromChoice(answer: unknown, question: DecisionRankingQuestion): unknown {
	if (answer === null || typeof answer !== "object" || Array.isArray(answer)) return answer;
	const choice = answer as Record<string, unknown>;
	if (choice.type !== "choice" || choice.probabilities === null || typeof choice.probabilities !== "object") return answer;
	const probabilities = choice.probabilities as Record<string, number>;
	const options = Object.keys(question.criteria);
	const ranking = options
		.map((option, index) => ({ option, index, probability: probabilities[option] ?? 0 }))
		.sort((a, b) => b.probability - a.probability || a.index - b.index)
		.map(entry => entry.option);
	return {
		type: "ranking",
		ranking: typeof question.top_k === "number" ? ranking.slice(0, question.top_k) : ranking,
		probabilities: Object.fromEntries(options.map(option => [option, probabilities[option] ?? 0])),
	};
}

/** A clip given as a `data:` URL (native `input_audio.url`) is inline, not remote. */
export function isInlineAudioUrl(clip: { source: string; data: string }): boolean {
	return clip.source === "url" && /^data:audio\//i.test(clip.data);
}

export type DecisionProviderOptions = { typesafe?: { long_context?: boolean } };
export const DecisionProviderOptionsSchema = lazySchema(() => z.object({
	typesafe: z.object({ long_context: z.boolean().optional() }).strict().optional(),
}).passthrough());

const instructions = lazySchema(() => z.string().max(1048576));
// A function: calling .optional() at module load would build `instructions` eagerly.
const commonQuestion = () => ({ name: instructions.optional(), instructions });
const value = lazySchema(() => z.union([z.string(), z.boolean()]));
const pdfDataUrl = lazySchema(() => z.string().max(70 * 1024 * 1024).regex(
	/^data:application\/pdf;base64,[A-Za-z0-9+/]+={0,2}$/i,
	"PDF data must be an application/pdf base64 data URL.",
));
const pdfUrl = lazySchema(() => z.string().max(4096).url().refine(value => {
	try { return new URL(value).protocol === "https:"; } catch { return false; }
}, "PDF URLs must use HTTPS."));
const mediaUrl = (kind: "audio" | "video" | "image", maxLength = 24 * 1024 * 1024) => z.string().max(maxLength).refine(value => {
	if (new RegExp(`^data:${kind}/[a-zA-Z0-9.+-]+;base64,[A-Za-z0-9+/]+={0,2}$`, "i").test(value)) return true;
	try { return new URL(value).protocol === "https:"; } catch { return false; }
}, "Use an inline base64 data URL or a public HTTPS URL.");
export const NativeDecisionQuestionSchema = lazySchema(() => z.discriminatedUnion("type", [
	z.object({ ...commonQuestion(), type: z.literal("predicate") }).strict(),
	z.object({ ...commonQuestion(), type: z.literal("box") }).strict(),
	z.object({ ...commonQuestion(), type: z.literal("locate") }).strict(),
	z.object({
		...commonQuestion(), type: z.literal("choice"),
		choices: z.array(z.object({ value, description: instructions.optional() }).strict()).min(1),
	}).strict(),
	z.object({
		...commonQuestion(), type: z.literal("score"),
		levels: z.array(z.object({ label: instructions, description: instructions.optional() }).strict()).min(1),
	}).strict(),
]));
const inputPart = lazySchema(() => z.discriminatedUnion("type", [
	z.object({
		type: z.literal("input_audio"),
		input_audio: z.object({
			data: z.string().max(12 * 1024 * 1024).regex(/^[A-Za-z0-9+/]+={0,2}$/).optional(),
			url: mediaUrl("audio").optional(),
			format: z.enum(["wav", "mp3"]).optional(),
		}).strict().refine(audio => (audio.data !== undefined) !== (audio.url !== undefined),
			"Supply exactly one of data or url.").refine(audio => audio.data === undefined || audio.format !== undefined,
			"Inline audio data requires a format."),
	}).strict(),
	z.object({ type: z.literal("input_video"), video_url: z.union([
		mediaUrl("video"), z.object({ url: mediaUrl("video") }).strict(),
	]) }).strict(),
	z.object({ type: z.literal("input_text"), text: z.string().max(10485760) }).strict(),
	z.object({
		type: z.literal("input_image"),
		// Hosted URLs route only to providers that fetch them (capability param image_urls).
		image_url: mediaUrl("image", 1073741824),
		detail: z.enum(["low", "high", "auto", "original"]).nullable().optional(),
	}).strict(),
	z.object({
		type: z.literal("input_file"),
		file_data: pdfDataUrl.optional(),
		file_url: pdfUrl.optional(),
	}).strict().refine(file => (file.file_data !== undefined) !== (file.file_url !== undefined),
		"Supply exactly one of file_data or file_url."),
]));
export const NativeDecisionsBodySchema = lazySchema(() => z.object({
	model: z.string().min(1).max(1048576),
	input: z.union([
		z.string().max(10485760),
		z.array(z.object({
			role: z.literal("user"), type: z.literal("message").optional(),
			content: z.union([z.string().max(10485760), z.array(inputPart)]),
		}).strict()),
	]),
	questions: z.array(NativeDecisionQuestionSchema).min(1).max(DECISION_QUESTION_CEILING).superRefine((questions, ctx) => {
		questions.forEach((question, index) => {
			if (question.type !== "choice") return;
			const values = question.choices.map(choice => JSON.stringify(choice.value));
			if (new Set(values).size !== values.length) {
				ctx.addIssue({ code: "custom", path: [index, "choices"], message: "Choice values must be distinct." });
			}
		});
	}),
	safety_identifier: z.string().max(128).nullable().optional(),
	provider_options: DecisionProviderOptionsSchema.optional(),
}).superRefine((body, ctx) => {
	const images = typeof body.input === "string" ? 0 : body.input.reduce((total, message) =>
		total + (typeof message.content === "string" ? 0 : message.content.filter(part => part.type === "input_image").length), 0);
	if (images > 128) ctx.addIssue({ code: "custom", path: ["input"], message: "At most 128 images are supported." });
	const files = typeof body.input === "string" ? [] : body.input.flatMap(message =>
		typeof message.content === "string" ? [] : message.content.filter(part => part.type === "input_file"));
	const inlinePdfBytes = files.reduce((total, file) => {
		if (!file.file_data) return total;
		const encoded = file.file_data.slice(file.file_data.indexOf(",") + 1);
		const padding = encoded.endsWith("==") ? 2 : encoded.endsWith("=") ? 1 : 0;
		return total + Math.floor(encoded.length * 3 / 4) - padding;
	}, 0);
	if (inlinePdfBytes > 50 * 1024 * 1024) {
		ctx.addIssue({ code: "custom", path: ["input"], message: "Inline PDF data must not exceed 50 MiB per request." });
	}
	if (typeof body.input !== "string" && body.questions.some(question => question.type === "locate")) {
		ctx.addIssue({ code: "custom", path: ["input"], message: LOCATE_REQUIRES_TEXT_STATE });
	}
}));

const probability = lazySchema(() => z.number().finite().min(0).max(1));
const answerName = lazySchema(() => z.string().nullable());
/**
 * One verbatim match from a `locate` question. `start` and `end` count Unicode
 * code points of the string state (`end` exclusive), as Perplexity documents:
 * https://docs.perplexity.ai/docs/decisions/quickstart#locate-find-text-in-the-content
 * `score` is unbounded; higher means more certain.
 */
export const LocateSpanSchema = lazySchema(() => z.object({
	start: z.number().int().min(0), end: z.number().int().min(0), text: z.string(), score: z.number().finite(),
}).passthrough().refine(span => span.start <= span.end, "Span start must not be after its end."));

/**
 * Locate questions return offsets into a plain-text state, so they need a
 * string state (or string `input`) and no images, audio or video.
 */
export const LOCATE_REQUIRES_TEXT_STATE = "Locate questions require a plain string state (or string input) with no images, audio or video.";
export const NativeDecisionAnswerSchema = lazySchema(() => z.discriminatedUnion("type", [
	z.object({
		// Null when the model gives no confidence for the box.
		type: z.literal("box"), name: answerName, confidence: probability.nullable(),
		box: z.object({ top: probability, bottom: probability, left: probability, right: probability })
			.refine(box => box.top < box.bottom && box.left < box.right, "Box edges must be ordered."),
	}).passthrough(),
	z.object({ type: z.literal("locate"), name: answerName, spans: z.array(LocateSpanSchema) }).passthrough(),
	z.object({ type: z.literal("predicate"), name: answerName, probability }).passthrough(),
	z.object({
		type: z.literal("choice"), name: answerName, choice: value, confidence: probability,
		probabilities: z.array(z.object({ value, probability }).passthrough()),
	}).passthrough(),
	z.object({
		type: z.literal("score"), name: answerName, score: z.number().finite().min(0), confidence: probability,
		probabilities: z.array(z.object({ value: z.number().int().min(0), label: z.string(), probability }).passthrough()),
	}).passthrough(),
	z.object({ type: z.literal("refusal"), name: answerName }).passthrough(),
]));
