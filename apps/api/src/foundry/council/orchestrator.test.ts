import { describe, expect, it, vi } from "vitest";
import { runCouncilOrchestration } from "./orchestrator";
import { buildTaskSpec } from "./prompts";
import { CouncilRunConfigSchema } from "./schema";
import type { CouncilRunRecord } from "./types";

const { respond, read, write } = vi.hoisted(() => ({
	respond: vi.fn<(request: Request) => Promise<Response>>(),
	read: vi.fn<() => CouncilRunRecord>(),
	write: vi.fn<(key: string, run: CouncilRunRecord) => void>(),
}));
vi.mock("@/core/kv", () => ({ getJson: read, putJson: write }));
vi.mock("@/core/schemas", () => ({ ResponsesSchema: {} }));
vi.mock("@/routes/v1/data/customer-quota", () => ({ admitCustomerRequest: () => null }));
vi.mock("@/pipeline", () => ({ makeEndpointHandler: () => respond }));
vi.mock("@/runtime/env", () => ({ ensureRuntimeForBackground: () => () => {} }));

const analysis = JSON.stringify({
	agreement: [], key_differences: [], partial_coverage: [], unique_insights: [], blind_spots: [],
});

async function runCouncil(costs: (number | null)[], budget = 1, repair = false) {
	const config = CouncilRunConfigSchema.parse({
		source_models: ["one", "two", "three"], analyser_model: "analysis", fuser_model: "fusion",
		max_budget_usd: budget,
	});
	let run: CouncilRunRecord = {
		id: "test", feature: "council", workspace_id: "workspace", user_id: null, status: "queued",
		conversation_id: null, original_prompt: "Test", task_spec_json: buildTaskSpec("Test"),
		grounding_enabled: false, source_model_ids: config.source_models,
		analyser_model_id: config.analyser_model, fuser_model_id: config.fuser_model, config,
		source_results: [], analysis_json: null, final_answer_markdown: null, steps: [], events: [],
		total_cost_usd: null, total_input_tokens: 0, total_output_tokens: 0, error: null,
		created_at: "", updated_at: "", completed_at: null,
	};
	read.mockImplementation(() => run);
	write.mockImplementation((_key, next) => { run = next; });
	const models: string[] = [];
	respond.mockImplementation(async (request) => {
		const { model } = await request.json() as { model: string };
		const index = models.push(model) - 1;
		const cost = costs[index];
		return Response.json({
			output_text: model === "analysis" && !(repair && index === 3) ? analysis : "answer",
			usage: cost == null ? {} : { cost_usd: cost },
		});
	});
	await runCouncilOrchestration({ runId: run.id, authorizationHeader: "Bearer offline" });
	return { run, models };
}

describe("Council spending cap", () => {
	it.each([null, 0])("stops after sources when the third cost is %s", async (third) => {
		const { run, models } = await runCouncil([0.7, 0.6, third]);
		expect(models).toEqual(["one", "two", "three"]);
		expect(run).toMatchObject({ status: "failed", error: "budget_exceeded" });
		expect(run.events.at(-1)?.data?.reason).toBe("budget_exceeded_after_sources");
		if (third === null) expect(run.total_cost_usd).toBeNull();
		else expect(run.total_cost_usd).toBeCloseTo(1.3);
	});

	it.each([0.3, 0.31])("allows fusion at or below a $%s cap with incomplete costs", async (budget) => {
		const { run, models } = await runCouncil([0.1, 0.2, null, 0, 0], budget);
		expect(models).toEqual(["one", "two", "three", "analysis", "fusion"]);
		expect(run).toMatchObject({ status: "completed", total_cost_usd: null, final_answer_markdown: "answer" });
	});

	it("stops before fusion when analysis puts known costs one nano over budget", async () => {
		const { run, models } = await runCouncil([0.4, 0.6, null, 1e-9]);
		expect(models).toEqual(["one", "two", "three", "analysis"]);
		expect(run).toMatchObject({ status: "partial", error: "budget_exceeded", total_cost_usd: null });
		expect(run.events.at(-1)?.data?.reason).toBe("budget_exceeded_before_fusion");
	});

	it("skips repair when the first analysis attempt already exceeds the cap", async () => {
		const { run, models } = await runCouncil([0.4, 0.5, null, 0.2], 1, true);
		expect(models).toEqual(["one", "two", "three", "analysis"]);
		expect(run).toMatchObject({ status: "partial", error: "budget_exceeded", total_cost_usd: null });
	});

	it("counts the repair even if the original attempt has unknown cost", async () => {
		const { run, models } = await runCouncil([0.4, 0.5, null, null, 0.2], 1, true);
		expect(models).toEqual(["one", "two", "three", "analysis", "analysis"]);
		expect(run).toMatchObject({ status: "partial", error: "budget_exceeded", total_cost_usd: null });
		expect(run.steps.at(-1)?.cost_usd).toBeNull();
	});

	it("allows a successful repair at the cap and reports both attempts once", async () => {
		const { run, models } = await runCouncil([0.25, 0.25, 0, 0.25, 0.25, 0], 1, true);
		expect(models).toEqual(["one", "two", "three", "analysis", "analysis", "fusion"]);
		expect(run).toMatchObject({ status: "completed", total_cost_usd: 1 });
		expect(run.steps[3].cost_usd).toBe(0.5);
	});
});
