// Purpose: Pipeline registry for endpoint -> surface routing.
// Why: Avoids a growing if/else block in the pipeline entrypoint.
// How: Maps endpoints to per-surface pipeline runners.

import type { Endpoint } from "@core/types";
import type { PipelineRunnerArgs } from "./surfaces/types";
import { runTextGeneratePipeline } from "./surfaces/text-generate";
import { runEmbeddingsPipeline } from "./surfaces/embeddings";
import { runModerationsPipeline } from "./surfaces/moderations";
import { runRerankPipeline } from "./surfaces/rerank";
import { runDecisionsPipeline } from "./surfaces/decisions";
import { runExtractionsPipeline } from "./surfaces/extractions";
import { runVideoGeneratePipeline } from "./surfaces/video-generate";
import { runNotImplementedPipeline } from "./surfaces/not-implemented";
import { runNonTextPipeline } from "./surfaces/non-text";

export type PipelineRunner = (args: PipelineRunnerArgs) => Promise<Response>;

const PIPELINES: Record<Endpoint, PipelineRunner> = {
	embeddings: runEmbeddingsPipeline,
	moderations: runModerationsPipeline,
	rerank: runRerankPipeline,
	decisions: runDecisionsPipeline,
	extractions: runExtractionsPipeline,
	"chat.completions": runTextGeneratePipeline,
	completions: runTextGeneratePipeline,
	responses: runTextGeneratePipeline,
	messages: runTextGeneratePipeline,
	"images.generations": runNonTextPipeline,
	"images.edits": runNonTextPipeline,
	"audio.speech": runNonTextPipeline,
	"audio.transcription": runNonTextPipeline,
	"audio.translations": runNonTextPipeline,
	"audio.realtime": runNotImplementedPipeline,
	"video.generation": runVideoGeneratePipeline,
	ocr: runNonTextPipeline,
	parse: runNonTextPipeline,
	"3d.generate": runNonTextPipeline,
	"music.generate": runNonTextPipeline,
	batch: runNotImplementedPipeline,
	"files.upload": runNotImplementedPipeline,
	"files.list": runNotImplementedPipeline,
	"files.retrieve": runNotImplementedPipeline,
};

export function resolvePipeline(endpoint: Endpoint): PipelineRunner {
	return PIPELINES[endpoint];
}
