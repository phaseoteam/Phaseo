// Purpose: Route selection for image jobs (POST /v1/images/jobs, Beta).
// Why: A job is passed through to a provider that runs image generation as its own job,
//      so only routes with a native image job executor can serve it.
// How: Keeps those routes, or answers 400 when the model has none.

import { resolveImageJobExecutor } from "../../executors";
import type { PipelineContext, ProviderCandidate } from "../before/types";
import { err } from "./http";

export function filterImageJobCandidates(
	ctx: Pick<PipelineContext, "model" | "requestId">,
	candidates: ProviderCandidate[],
): ProviderCandidate[] | Response {
	const routes = candidates.filter((candidate) =>
		resolveImageJobExecutor(candidate.providerId, candidate.providerModelSlug ?? null) != null);
	if (routes.length) return routes;
	const message = `Image jobs are in Beta and are available only for listed models. ${ctx.model} has no provider that runs image generation as a job. Use POST /v1/images/generations instead.`;
	return err("unsupported_model_or_endpoint", {
		reason: "image_jobs_model_unsupported",
		message,
		description: message,
		model: ctx.model,
		endpoint: "images.jobs",
		request_id: ctx.requestId,
	});
}
