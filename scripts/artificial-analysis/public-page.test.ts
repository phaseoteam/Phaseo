import assert from "node:assert/strict";
import { test } from "node:test";
import { createCipheriv, createHash } from "node:crypto";
import { gzipSync } from "node:zlib";
import { decodePublicData, extractFullPublicModels, extractPublicModels, publicDataManifest } from "./public-page";

const source = "https://artificialanalysis.ai/models";
const model = { id: "source-1", name: "Model (high)", slug: "model-high", effort: "high", intelligenceIndex: 0, canonicalIntelligenceIndexTokenCount: { input: 10, output: 0, reasoning: null }, intelligenceIndexEvaluations: [{ slug: "omniscience", score: -3, outputTokensPerTask: 0 }] };
const html = (stream: string) => `<title>Intelligence Index v4.3.2</title><script>self.__next_f.push(${JSON.stringify([1, stream])})</script>`;

test("accepts mixed-case HTML script tags for models and manifests", () => {
	const manifest = { path: "/data/abc.txt", key: "a".repeat(64) };
	for (const ending of ["</ScRiPt>", "</ScRiPt \t>", "</ScRiPt\t\n bar>", "</ScRiPt/>"]) {
		const page = html(`a:${JSON.stringify([model])}\n`).replace(/script/g, "ScRiPt").replace("</ScRiPt>", ending);
		assert.equal(extractPublicModels(page, source, null).models.length, 1);
		assert.deepEqual(publicDataManifest(html(`a:${JSON.stringify({ initialModels: [], manifest })}\n`).replace(/script/g, "ScRiPt").replace("</ScRiPt>", ending)), manifest);
	}
});
test("rejects malformed and conflicting JSON records while allowing tagged and identical records", () => {
	const valid = `a:${JSON.stringify([model])}\n`;
	assert.throws(() => extractPublicModels(html(valid + 'b:[{"id":'), source, null));
	assert.throws(() => extractPublicModels(html(valid + `a:${JSON.stringify([{ ...model, intelligenceIndex: 2 }])}\n`), source, null), /Conflicting/);
	assert.equal(extractPublicModels(html(valid + valid + 'b:I["module"]\n'), source, null).models.length, 1);
});
test("rejects invalid candidate identities and cost shapes and preserves absent evaluations", () => {
	for (const bad of [{ ...model, slug: 123 }, { ...model, slug: null }, { ...model, intelligenceIndexCostPerTask: 123 }]) {
		assert.throws(() => extractPublicModels(html(`a:${JSON.stringify([model, bad])}\n`), source, null));
	}
	for (const evaluations of [undefined, null, []]) {
		const result = extractPublicModels(html(`a:${JSON.stringify([{ ...model, intelligenceIndexEvaluations: evaluations }])}\n`), source, null);
		assert.deepEqual(result.models[0].evaluations, evaluations ?? null);
	}
});

test("extracts public scores and token counts without conflating null and zero", () => {
	const result = extractPublicModels(html(`a:${JSON.stringify([model])}\n`), source, "2026-10-18T00:00:00Z");
	assert.equal(result.models.length, 1);
	assert.deepEqual(result.models[0].totalTokens, { input: 10, output: 0, reasoning: null });
	assert.equal(result.models[0].intelligenceIndex, 0);
	assert.deepEqual(result.methodologyVersions, ["4.3.2"]);
	assert.equal(result.coverage, "page_selection_only");
	assert.equal(result.sha256.length, 64);
});
test("reassembles split chunks and resolves referenced JSON records", () => {
	const stream = `a:${JSON.stringify([{ ...model, canonicalIntelligenceIndexTokenCount: "$b" }])}\nb:{"output":123}\n`;
	const page = html(stream.slice(0, 45)) + html(stream.slice(45));
	assert.deepEqual(extractPublicModels(page, source, "now").models[0].totalTokens, { output: 123 });
});
test("rejects changed pages, invalid counts, conflicting identities and missing references", () => {
	assert.throws(() => extractPublicModels("<html>Blocked</html>", source, "now"), /No model data/);
	for (const bad of [{ ...model, canonicalIntelligenceIndexTokenCount: { output: -1 } }, { ...model, canonicalIntelligenceIndexTokenCount: "$f" }]) {
		assert.throws(() => extractPublicModels(html(`a:${JSON.stringify([bad])}\n`), source, "now"));
	}
	assert.throws(() => extractPublicModels(html(`a:${JSON.stringify([model, { ...model, intelligenceIndex: 2 }])}\n`), source, "now"), /Conflicting/);
});
test("does not execute downloaded JavaScript", () => {
	assert.throws(() => extractPublicModels('<script>self.__next_f.push([1, globalThis.process.exit(0)])</script>', source, "now"));
});
test("ignores lightweight navigation entries and retains missing metrics as null", () => {
	const navigation = { slug: "model-high", name: "Model", intelligenceIndex: 50 };
	const result = extractPublicModels(html(`a:${JSON.stringify([navigation, { ...model, canonicalIntelligenceIndexTokenCount: null }])}\n`), source, null);
	assert.equal(result.models.length, 1);
	assert.equal(result.models[0].totalTokens, null);
	assert.equal(result.fetchedAt, null);
});
test("normalizes frontend effort objects while preserving their raw metadata", () => {
	const row = { ...model, effort: { slug: "high", label: "High", level: 40 } };
	const result = extractPublicModels(html(`a:${JSON.stringify([row])}\n`), source, null).models[0];
	assert.equal(result.effort, "high");
	assert.deepEqual((result.sourceData as Record<string, unknown>).effort, row.effort);
});

const key = Buffer.alloc(32, 7);
const manifest = { path: "/data/abc123.txt", key: key.toString("hex") };
const encrypt = (data: unknown) => {
	const cipher = createCipheriv("aes-256-gcm", key, createHash("sha256").update(key).digest().subarray(0, 12));
	return Buffer.concat([cipher.update(gzipSync(JSON.stringify(data))), cipher.final(), cipher.getAuthTag()]);
};
test("discovers the model manifest rather than another page dataset", () => {
	const page = html(`a:${JSON.stringify([{ manifest: { path: "/data/other.txt", key: "other" }, promptType: "long" }, { initialModels: [model], manifest }])}\n`);
	assert.deepEqual(publicDataManifest(page), manifest);
	assert.throws(() => publicDataManifest(html(`a:${JSON.stringify({ initialModels: [], manifest: { ...manifest, path: "https://other.example/data.txt" } })}\n`)), /Invalid/);
});
test("extracts all frontend models, including ones absent from the default page selection", () => {
	const page = html(`a:${JSON.stringify({ initialModels: [model], manifest })}\n`);
	const models = [model, { ...model, id: "source-2", name: "Other model", slug: "other-model", canonicalIntelligenceIndexTokenCount: null, gpqa: 0.87 }];
	const result = extractFullPublicModels(page, encrypt({ models }), source, "now");
	assert.equal(result.models.length, 2);
	assert.equal(result.coverage, "full_frontend_dataset");
	assert.equal((result.models[1].benchmarkScores as Record<string, number>).gpqa, 0.87);
	assert.equal(result.dataUrl, "https://artificialanalysis.ai/data/abc123.txt");
	assert.throws(() => extractFullPublicModels(page, encrypt({ models: [model, model] }), source, "now"), /duplicate/);
});
test("keeps full-dataset rows that omit evaluation and token fields", () => {
	const page = html(`a:${JSON.stringify({ initialModels: [model], manifest })}\n`);
	const unscored = { id: "source-3", name: "Unscored model", slug: "unscored-model", intelligenceIndex: null, deprecated: false };
	const result = extractFullPublicModels(page, encrypt({ models: [model, unscored] }), source, "now");
	assert.equal(result.models.length, 2);
	assert.equal(result.models[1].intelligenceIndex, null);
	assert.equal(result.models[1].evaluations, null);
	assert.equal(result.models[1].totalTokens, null);
	// The page-selection path still ignores rows without those fields.
	assert.equal(extractPublicModels(html(`a:${JSON.stringify([model, unscored])}\n`), source, null).models.length, 1);
});
test("ignores past versions in raw and escaped release summaries but requires independent version evidence", () => {
	const release = { summary: "Intelligence Index v5.0.2 \u2192 v5.1: FrontierPhysics replaces CritPt" };
	const page = html("a:" + JSON.stringify([model]) + "\nb:" + JSON.stringify(release) + "\n").replace("v4.3.2", "v5.1");
	assert.deepEqual(extractPublicModels(page + JSON.stringify(release), source, null).methodologyVersions, ["5.1"]);
	assert.deepEqual(extractPublicModels(page.replace("<title>Intelligence Index v5.1</title>", ""), source, null).methodologyVersions, []);
});

test("ignores past index versions named in embedded article titles", () => {
	const articles = [{ slug: "artificial-analysis-intelligence-index-v4-3", title: "Announcing the Artificial Analysis Intelligence Index v4.3", created: "2026-09-07" }, { slug: "v4-1", title: "Artificial Analysis Intelligence Index v4.1: a shift toward agentic workloads" }];
	const page = html(`a:${JSON.stringify([model])}\nb:${JSON.stringify({ articles })}\n`).replace("v4.3.2", "v5.0.2") + `<p>Intelligence Index v5.0.2 incorporates 9 evaluations</p>`;
	assert.deepEqual(extractPublicModels(page, source, null).methodologyVersions, ["5.0.2"]);
	const versions = (extra: string) => extractPublicModels(html(`a:${JSON.stringify([model])}\n`).replace("v4.3.2", "v5.0.2") + extra, source, null).methodologyVersions;
	// Long titles and quoted words inside titles, both raw and escaped in the RSC stream.
	const longTitle = { title: `${"x".repeat(400)} "new" Intelligence Index v4.3` };
	assert.deepEqual(versions(`<script>${JSON.stringify(longTitle)}</script>`), ["5.0.2"]);
	assert.deepEqual(versions(`<script>self.__next_f.push(${JSON.stringify([1, `c:${JSON.stringify(longTitle)}\n`])})</script>`), ["5.0.2"]);
	// Other fields still count: subtitle is not title, and a match cannot start in a title and take the next field's version.
	assert.deepEqual(versions(`<script>${JSON.stringify({ subtitle: "Intelligence Index v4.3" })}</script>`), ["5.0.2", "4.3"]);
	assert.deepEqual(versions(`<script>${JSON.stringify({ title: "Intelligence Index", x: "Current version: v4.3" })}</script>`), ["5.0.2", "4.3"]);
});
test("rejects corrupt data and malformed full datasets", () => {
	const data = encrypt({ models: [model] });
	data[0] ^= 1;
	assert.throws(() => decodePublicData(data, manifest.key));
	assert.throws(() => decodePublicData(encrypt({ models: [] }), manifest.key), /empty/);
});

test("retains V5 provenance, new evaluation slugs and raw fields without guessing scales", () => {
	const row = { ...model, futureMetric: -2, intelligenceIndexEvaluations: [{ slug: "future-v5-evaluation", score: -3, outputTokensPerTask: 0 }] };
	const page = html(`a:${JSON.stringify({ initialModels: [row], manifest })}\n`).replace("v4.3.2", "v5.0");
	const result = extractFullPublicModels(page, encrypt({ models: [row] }), source, "2026-10-27T00:00:00Z");
	assert.deepEqual(result.methodologyVersions, ["5.0"]);
	assert.equal(result.models[0].evaluations?.[0].slug, "future-v5-evaluation");
	assert.equal(result.models[0].evaluations?.[0].score, -3);
	assert.equal((result.models[0].sourceData as Record<string, unknown>).futureMetric, -2);
	assert.equal((result.models[0].benchmarkScores as Record<string, unknown>).futureMetric, undefined);
});
