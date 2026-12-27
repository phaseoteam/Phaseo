import { expect, it, vi } from "vitest";
import { decodeOpenAIEmbeddingsResponse } from "@protocols/openai-embeddings/decode";
import { formatClientPayload } from "../after/payload";
import type { PipelineContext } from "../before/types";
import type { RequestResult } from "../execute";
import { Timer } from "../telemetry/timer";
import { runEmbeddingsPipeline } from "./embeddings";

const execute = vi.hoisted(() => vi.fn());
vi.mock("../execute", () => ({ doRequestWithIR: execute }));
vi.mock("../after", () => ({
	finalizeRequest: ({ pre, exec }: { pre: { ctx: PipelineContext }; exec: { result: RequestResult } }) =>
		Response.json(formatClientPayload({
			ctx: pre.ctx,
			result: exec.result,
			payload: exec.result.normalized,
			includeMeta: false,
		})),
}));

it("returns the embedding token count as the total when the provider omits it", async () => {
	const body = { model: "demo", input: "hello" };
	const ir = decodeOpenAIEmbeddingsResponse({
		model: body.model,
		data: [{ index: 0, embedding: [0.25] }],
		usage: { embedding_tokens: 12 },
	});
	const result = { kind: "completed", ir };
	execute.mockResolvedValue({ ok: true, result });
	const response = await runEmbeddingsPipeline({
		pre: { ok: true, ctx: { endpoint: "embeddings", body, rawBody: body } as PipelineContext },
		req: new Request("https://example.test/v1/embeddings", { method: "POST", body: JSON.stringify(body) }),
		endpoint: "embeddings",
		timing: { timer: new Timer(), internal: { adapterMarked: false } },
	});
	expect(await response.json()).toMatchObject({ usage: { input_tokens: 12, total_tokens: 12 } });
	expect(result).toMatchObject({ normalized: { usage: { prompt_tokens: 12, total_tokens: 12 } } });
});
