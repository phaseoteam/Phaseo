import { describe, expect, it } from "vitest";
import { groupFamilies } from "./directoryFamilies";
import type { BenchmarkCategory } from "./boardResults";

const entry = (id: string, name: string, models: number, extra: { publisher?: string; sourceId?: string; categoryKey?: BenchmarkCategory } = {}) => ({
	id,
	name,
	models,
	publisher: extra.publisher,
	sourceId: extra.sourceId,
	categoryKey: extra.categoryKey ?? ("general" as BenchmarkCategory),
});

describe("groupFamilies", () => {
	it("folds a source's variants under its board, most models first", () => {
		const families = groupFamilies([
			entry("lmarena-text-english", "LMArena Text: English", 223, { publisher: "Arena" }),
			entry("lmarena-text", "LMArena Text", 263, { publisher: "Arena" }),
			entry("lmarena-text-factuality", "LMArena Text (factuality)", 200, { publisher: "Arena" }),
			entry("lmarena-text-factuality-german", "LMArena Text (factuality): German", 150, { publisher: "Arena" }),
		]);
		expect(families).toHaveLength(1);
		expect(families[0]).toMatchObject({ key: "lmarena-text", label: "LMArena Text", models: 263 });
		expect(families[0].members.map((member) => member.id)).toEqual(["lmarena-text-english", "lmarena-text-factuality", "lmarena-text-factuality-german"]);
	});

	it("groups sibling variants under their shared name when no board carries it", () => {
		const families = groupFamilies([
			entry("aa-personalitybench-warmth", "AA-PersonalityBench: Warmth", 40, { publisher: "Artificial Analysis", categoryKey: "communication" }),
			entry("aa-personalitybench-slop", "AA-PersonalityBench: Slop", 42, { publisher: "Artificial Analysis", categoryKey: "communication" }),
		]);
		expect(families).toHaveLength(1);
		expect(families[0]).toMatchObject({ head: null, label: "AA-PersonalityBench", models: 42 });
		expect(families[0].members).toHaveLength(2);
	});

	it("keeps different sources, categories, curated rows and look-alike names apart", () => {
		const families = groupFamilies([
			entry("aa-intelligence-index-v5", "Artificial Analysis Intelligence Index", 397, { publisher: "Artificial Analysis" }),
			entry("aa-intelligence-index-cost-per-task-v5", "Artificial Analysis Intelligence Index cost per task", 60, { publisher: "Artificial Analysis", categoryKey: "cost" }),
			entry("gpqa", "GPQA", 229),
			entry("gpqa-diamond", "GPQA Diamond", 120),
			entry("arc-agi", "ARC-AGI", 30, { sourceId: "arc" }),
			entry("arc-agi-2", "ARC-AGI-2", 30, { sourceId: "arc" }),
			entry("healthbench", "HealthBench", 50, { sourceId: "openai-evals" }),
			entry("healthbench-hard", "HealthBench Hard", 40, { sourceId: "other-source" }),
		]);
		expect(families).toHaveLength(8);
		expect(families.every((family) => family.members.length === 0)).toBe(true);
	});
});
