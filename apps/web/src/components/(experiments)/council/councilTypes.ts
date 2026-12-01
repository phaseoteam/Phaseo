// Types shared by the Council (fusion) screen.
import type { ExperimentsCouncilRunRecord } from "@/lib/indexeddb/experimentsCouncil";
import type { Dispatch, SetStateAction } from "react";

export type CouncilPresetOption = {
	id?: number;
	key: string;
	name: string;
	description: string;
	sourceModels: string[];
	synthesisModelSlug: string | null;
	isSystem: boolean;
	createdAt: string;
	updatedAt: string;
	sourceStore: "presets" | "custom_presets";
};

export type CouncilAnalysis = {
	agreement: Array<{ point: string; supporting_models: string[]; confidence: "low" | "medium" | "high" | null }>;
	key_differences: Array<{ topic: string; stances: Array<{ model: string; stance: string }>; material: boolean }>;
	partial_coverage: Array<{ models: string[]; point: string }>;
	unique_insights: Array<{ model: string; insight: string }>;
	blind_spots: string[];
};

export type CouncilRunStatus =
	| "local_pending"
	| "queued"
	| "running_sources"
	| "awaiting_synthesis"
	| "running_analysis"
	| "running_fusion"
	| "completed"
	| "partial"
	| "failed";

export type AnalysisCategoryKey =
	| "agreement"
	| "key_differences"
	| "partial_coverage"
	| "unique_insights"
	| "blind_spots";

export type CouncilRun = {
	id: string;
	status: CouncilRunStatus;
	original_prompt: string;
	source_model_ids: string[];
	analyser_model_id: string;
	fuser_model_id: string;
	source_results: ExperimentsCouncilRunRecord["sourceResults"];
	analysis_json: CouncilAnalysis | null;
	final_answer_markdown: string | null;
	error: string | null;
	total_input_tokens: number;
	total_output_tokens: number;
	updated_at: string;
};

export type SetState<T> = Dispatch<SetStateAction<T>>;
