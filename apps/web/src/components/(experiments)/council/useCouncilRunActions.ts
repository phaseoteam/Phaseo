// Hook that starts Council runs, retries failed sources, synthesises answers and manages stored runs.
import { useState } from "react";
import { useRouter } from "@/lib/navigation";
import { useTranslations } from "@/i18n/react";
import {
	createExperimentsCouncilRun,
	deleteExperimentsCouncilRun,
	saveExperimentsCouncilRun,
	type ExperimentsCouncilRunRecord,
} from "@/lib/indexeddb/experimentsCouncil";
import type { CouncilPresetOption, CouncilRunStatus, CouncilRun, SetState } from "./councilTypes";
import { clampModels } from "./councilHelpers";
import { callResponsesText, callResponsesStream, runAnalysisWithRepair } from "./councilRequests";

type UseCouncilRunActionsOptions = {
	runs: ExperimentsCouncilRunRecord[];
	setRuns: SetState<ExperimentsCouncilRunRecord[]>;
	selectedPreset: CouncilPresetOption | null;
	prompt: string;
	setPrompt: SetState<string>;
	setErrorMessage: SetState<string | null>;
	selectedRunId: number | null;
	setSelectedRunId: SetState<number | null>;
	setSelectedSourceModelId: SetState<string | null>;
	selectedRunIds: Set<number>;
	setSelectedRunIds: SetState<Set<number>>;
	setRunEditMode: SetState<boolean>;
	modelOptions: string[];
	routeBasePath: string;
};

export function useCouncilRunActions({
	runs,
	setRuns,
	selectedPreset,
	prompt,
	setPrompt,
	setErrorMessage,
	selectedRunId,
	setSelectedRunId,
	setSelectedSourceModelId,
	selectedRunIds,
	setSelectedRunIds,
	setRunEditMode,
	modelOptions,
	routeBasePath,
}: UseCouncilRunActionsOptions) {
	const router = useRouter();
	const t = useTranslations("Product.experimentsCouncil");
	const [creatingRun, setCreatingRun] = useState(false);
	const [synthesisingRunId, setSynthesisingRunId] = useState<number | null>(null);
	const [retryingRunId, setRetryingRunId] = useState<number | null>(null);
	const [streamedSynthesisByRunId, setStreamedSynthesisByRunId] = useState<Record<number, string>>({});
	const [pendingSynthesisModelByRunId, setPendingSynthesisModelByRunId] = useState<Record<number, string>>({});

	const updateRunSynthesisModel = async (
		run: ExperimentsCouncilRunRecord,
		modelId: string,
	) => {
		if (!run.id) return;
		setPendingSynthesisModelByRunId((current) => ({
			...current,
			[run.id as number]: modelId,
		}));
		const updated = await saveExperimentsCouncilRun({
			...run,
			synthesisedModelSlug: modelId,
			updatedAt: new Date().toISOString(),
		});
		setRuns((current) => current.map((row) => (row.id === updated.id ? updated : row)));
	};

	const openRunById = (runId: number | null) => {
		setSelectedRunId(runId);
		setSelectedSourceModelId(null);
		setErrorMessage(null);
		if (runId == null) {
			router.push(routeBasePath);
			return;
		}
		router.push(`${routeBasePath}/${runId}`);
	};

	const toggleRunSelection = (runId: number) => {
		setSelectedRunIds((current) => {
			const next = new Set(current);
			if (next.has(runId)) next.delete(runId);
			else next.add(runId);
			return next;
		});
	};

	const deleteSelectedRuns = async () => {
		const ids = [...selectedRunIds];
		await Promise.all(ids.map((id) => deleteExperimentsCouncilRun(id)));
		setRuns((current) => current.filter((run) => run.id == null || !selectedRunIds.has(run.id)));
		if (selectedRunId != null && selectedRunIds.has(selectedRunId)) openRunById(null);
		setSelectedRunIds(new Set());
		setRunEditMode(false);
	};

	const openInChat = (modelId: string, text: string) => {
		window.location.assign(
			`/chat?model=${encodeURIComponent(modelId)}&prompt=${encodeURIComponent(text)}`,
		);
	};

	const createRun = async () => {
		if (!selectedPreset) return;
		const sourceModels = clampModels(selectedPreset.sourceModels);
		if (prompt.trim().length === 0 || sourceModels.length === 0) return;
		setCreatingRun(true);
		setErrorMessage(null);

		const preferredSynthesisModel = selectedPreset.synthesisModelSlug ?? sourceModels[0] ?? null;

		const localDraft: Omit<ExperimentsCouncilRunRecord, "id"> = {
			createdAt: new Date().toISOString(),
			updatedAt: new Date().toISOString(),
			remoteRunId: null,
			isComplete: false,
			isSynthesised: false,
			modelSlugs: sourceModels,
			presetId: selectedPreset.sourceStore === "presets" ? (selectedPreset.id ?? null) : null,
			originalPrompt: prompt.trim(),
			responsesByModel: {},
			analysisFindings: null,
			synthesisedContent: null,
			synthesisedModelSlug: preferredSynthesisModel,
			sourceResults: [],
			status: "local_pending",
			error: null,
			runSnapshot: null,
		};

		let working = await createExperimentsCouncilRun(localDraft);
		setRuns((current) => [working, ...current]);
		openRunById(working.id ?? null);
		setSelectedSourceModelId(null);

		const persist = async (patch: Partial<ExperimentsCouncilRunRecord>) => {
			working = await saveExperimentsCouncilRun({ ...working, ...patch, updatedAt: new Date().toISOString() });
			setRuns((current) => current.map((row) => (row.id === working.id ? working : row)));
		};

		try {
			await persist({ status: "running_sources" });
			const sourceResultBuffer: Array<
				ExperimentsCouncilRunRecord["sourceResults"][number] | undefined
			> = new Array(sourceModels.length);
			let sourcePersistQueue = Promise.resolve();

			const sourceResults = await Promise.all(
				sourceModels.map(async (model_id, child_index) => {
					const started = performance.now();
					const result = await callResponsesText(model_id, prompt.trim());
					const latency_ms = Math.max(1, Math.round(performance.now() - started));
					const row = !result.ok
						? {
								child_index,
								model_id,
								status: "failed" as const,
								output_text: null,
								output_tokens: null,
								latency_ms,
								error: result.error,
							}
						: {
								child_index,
								model_id,
								status: "completed" as const,
								output_text: result.text || null,
								output_tokens: result.outputTokens,
								latency_ms,
								error: null,
							};
					sourceResultBuffer[child_index] = row;

					const snapshot = sourceResultBuffer.filter(
						(entry): entry is ExperimentsCouncilRunRecord["sourceResults"][number] =>
							Boolean(entry),
					);
					sourcePersistQueue = sourcePersistQueue.then(async () => {
						await persist({
							status: "running_sources",
							sourceResults: snapshot,
							responsesByModel: Object.fromEntries(
								snapshot
									.filter((entry) => entry.status === "completed" && Boolean(entry.output_text))
									.map((entry) => [entry.model_id, entry.output_text as string]),
							),
							error: snapshot.some((entry) => entry.status === "failed")
								? "One or more source models failed."
								: null,
						});
					});
					await sourcePersistQueue;
					return row;
				}),
			);
			await sourcePersistQueue;

			const successful = sourceResults.filter((row) => row.status === "completed" && row.output_text);
			if (successful.length < 2) {
				await persist({ status: "failed", isComplete: true, sourceResults, error: "Insufficient source quorum." });
				setErrorMessage("Insufficient source quorum.");
				return;
			}

			await persist({
				status: "awaiting_synthesis",
				isComplete: false,
				isSynthesised: false,
				sourceResults,
				responsesByModel: Object.fromEntries(
					successful.map((row) => [row.model_id, row.output_text as string]),
				),
				analysisFindings: null,
				synthesisedContent: null,
				error: sourceResults.some((row) => row.status === "failed")
					? "One or more source models failed."
					: null,
			});
			const defaultSynthesisModel =
				preferredSynthesisModel ?? successful[0]?.model_id ?? sourceModels[0] ?? null;
			if (working.id && defaultSynthesisModel) {
				setPendingSynthesisModelByRunId((current) => ({
					...current,
					[working.id as number]: defaultSynthesisModel,
				}));
			}
			setSelectedSourceModelId(null);
			setPrompt("");
		} catch {
			await persist({ status: "failed", isComplete: true, error: t("createRunFailed") });
			setErrorMessage(t("createRunFailed"));
		} finally {
			setCreatingRun(false);
		}
	};

	const retryFailedSources = async (runId: number) => {
		const run = runs.find((row) => row.id === runId);
		if (!run) return;

		const failedModelIds = run.sourceResults
			.filter((row) => row.status === "failed")
			.map((row) => row.model_id);
		if (failedModelIds.length === 0) return;

		setErrorMessage(null);
		setRetryingRunId(runId);

		let working = run;
		const persist = async (patch: Partial<ExperimentsCouncilRunRecord>) => {
			working = await saveExperimentsCouncilRun({
				...working,
				...patch,
				updatedAt: new Date().toISOString(),
			});
			setRuns((current) =>
				current.map((row) => (row.id === working.id ? working : row)),
			);
		};

		try {
			await persist({
				status: "running_sources",
				isComplete: false,
				error: null,
			});

			const retryEntries = await Promise.all(
				failedModelIds.map(async (model_id) => {
					const started = performance.now();
					const result = await callResponsesText(model_id, run.originalPrompt);
					const latency_ms = Math.max(1, Math.round(performance.now() - started));
					if (!result.ok) {
						return {
							model_id,
							status: "failed" as const,
							output_text: null,
							output_tokens: null,
							latency_ms,
							error: result.error,
						};
					}
					return {
						model_id,
						status: "completed" as const,
						output_text: result.text || null,
						output_tokens: result.outputTokens,
						latency_ms,
						error: null,
					};
				}),
			);

			const retryByModel = new Map(
				retryEntries.map((entry) => [entry.model_id, entry]),
			);
			const nextSourceResults = run.modelSlugs.map((model_id, child_index) => {
				const retried = retryByModel.get(model_id);
				if (retried) {
					return { ...retried, child_index };
				}
				const existing = run.sourceResults.find((row) => row.model_id === model_id);
				if (existing) {
					return { ...existing, child_index };
				}
				return {
					child_index,
					model_id,
					status: "failed" as const,
					output_text: null,
					output_tokens: null,
					latency_ms: 0,
					error: t("noResponse"),
				};
			});

			const successful = nextSourceResults.filter(
				(row) => row.status === "completed" && Boolean(row.output_text),
			);
			const hasFailures = nextSourceResults.some((row) => row.status === "failed");
			const nextStatus: CouncilRunStatus =
				successful.length >= 2 ? "awaiting_synthesis" : "failed";

			await persist({
				status: nextStatus,
				isComplete: nextStatus === "failed",
				isSynthesised: false,
				sourceResults: nextSourceResults,
				responsesByModel: Object.fromEntries(
					successful.map((row) => [row.model_id, row.output_text as string]),
				),
				analysisFindings: null,
				synthesisedContent: null,
				runSnapshot: null,
				error:
					nextStatus === "failed"
						? "Insufficient source quorum."
						: hasFailures
							? "One or more source models failed."
							: null,
			});
		} catch {
			setErrorMessage(t("retrySourcesFailed"));
		} finally {
			setRetryingRunId((current) => (current === runId ? null : current));
		}
	};

	const synthesizeRun = async (runId: number) => {
		const run = runs.find((row) => row.id === runId);
		if (!run) return;
		const sourceResults = run.sourceResults ?? [];
		const successful = sourceResults.filter((row) => row.status === "completed" && row.output_text);
		if (successful.length < 2) {
			setErrorMessage("Insufficient source quorum.");
			return;
		}
		const synthesisModel =
			(pendingSynthesisModelByRunId[runId] ??
				run.synthesisedModelSlug ??
				run.modelSlugs[0] ??
				modelOptions[0] ??
				"").trim();
		if (!synthesisModel) {
			setErrorMessage(t("selectSynthesisFirst"));
			return;
		}

		setErrorMessage(null);
		setSynthesisingRunId(runId);
		setStreamedSynthesisByRunId((current) => ({ ...current, [runId]: "" }));

		let working = run;
		const persist = async (patch: Partial<ExperimentsCouncilRunRecord>) => {
			working = await saveExperimentsCouncilRun({ ...working, ...patch, updatedAt: new Date().toISOString() });
			setRuns((current) => current.map((row) => (row.id === working.id ? working : row)));
		};

		try {
			await persist({
				status: "running_analysis",
				isComplete: false,
				isSynthesised: false,
				synthesisedModelSlug: synthesisModel,
				synthesisedContent: null,
				error: null,
			});
			const analysisPrompt = `## Original Question\n${run.originalPrompt}\n\n## Individual Model Responses\n${successful.map((row, index) => `### source_${index + 1} (${row.model_id})\n${row.output_text ?? "[no output]"}`).join("\n\n")}\n\n## Instructions\nReturn strict JSON only (no markdown) with top-level keys:\n- agreement: [{ point, supporting_models, confidence }]\n- key_differences: [{ topic, stances, material }]\n- partial_coverage: [{ models, point }]\n- unique_insights: [{ model, insight }]\n- blind_spots: [string]\n\nDo not omit keys.`;
			const analysisResult = await runAnalysisWithRepair(
				synthesisModel,
				analysisPrompt,
				t("analysisInvalid"),
			);
			if (!analysisResult.ok) {
				await persist({ status: "failed", isComplete: true, error: analysisResult.error });
				setErrorMessage(analysisResult.error);
				return;
			}
			const analysis = analysisResult.analysis;

			await persist({
				status: "running_fusion",
				analysisFindings: analysis as unknown as Record<string, unknown>,
			});
			const fusionPrompt = `## Original Question\n${run.originalPrompt}\n\n## Individual Model Responses\n${successful.map((row, index) => `### source_${index + 1} (${row.model_id})\n${row.output_text ?? "[no output]"}`).join("\n\n")}\n\n## Pre-Synthesis Analysis\n${JSON.stringify(analysis, null, 2)}\n\n## Instructions\nWrite one coherent final answer in Markdown.`;
			const fusionResult = await callResponsesStream(
				synthesisModel,
				fusionPrompt,
				(delta) => {
					setStreamedSynthesisByRunId((current) => ({
						...current,
						[runId]: `${current[runId] ?? ""}${delta}`,
					}));
				},
			);
			if (!fusionResult.ok) {
				await persist({ status: "failed", isComplete: true, error: fusionResult.error });
				setErrorMessage(fusionResult.error);
				return;
			}
			const finalStatus: CouncilRunStatus = sourceResults.some((row) => row.status === "failed") ? "partial" : "completed";
			const sourceOutputTokens = sourceResults.reduce((sum, row) => {
				return sum + (typeof row.output_tokens === "number" ? row.output_tokens : 0);
			}, 0);
			const runSnapshot: CouncilRun = {
				id: `local-${run.id ?? Date.now()}`,
				status: finalStatus,
				original_prompt: run.originalPrompt,
				source_model_ids: run.modelSlugs,
				analyser_model_id: synthesisModel,
				fuser_model_id: synthesisModel,
				source_results: sourceResults,
				analysis_json: analysis,
				final_answer_markdown: fusionResult.text,
				error: null,
				total_input_tokens: 0,
				total_output_tokens: sourceOutputTokens,
				updated_at: new Date().toISOString(),
			};
			await persist({
				status: finalStatus,
				isComplete: true,
				isSynthesised: true,
				analysisFindings: analysis as unknown as Record<string, unknown>,
				synthesisedContent: fusionResult.text,
				synthesisedModelSlug: synthesisModel,
				runSnapshot: runSnapshot as unknown as Record<string, unknown>,
				error: null,
			});
		} catch {
			await persist({ status: "failed", isComplete: true, error: t("synthesiseFailed") });
			setErrorMessage(t("synthesiseFailed"));
		} finally {
			setSynthesisingRunId((current) => (current === runId ? null : current));
			setStreamedSynthesisByRunId((current) => {
				const next = { ...current };
				delete next[runId];
				return next;
			});
		}
	};
	return {
		creatingRun,
		synthesisingRunId,
		retryingRunId,
		streamedSynthesisByRunId,
		pendingSynthesisModelByRunId,
		updateRunSynthesisModel,
		openRunById,
		toggleRunSelection,
		deleteSelectedRuns,
		openInChat,
		createRun,
		retryFailedSources,
		synthesizeRun,
	};
}

export type CouncilRunActions = ReturnType<typeof useCouncilRunActions>;
