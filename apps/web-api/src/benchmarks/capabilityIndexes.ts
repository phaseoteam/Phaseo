/** AA exposes no capability version in the model-list API. Never infer one from intelligence_index_version. */
export const capabilityIndexes = [
	["finance_and_accounting", "Finance & Accounting"],
	["strategy_and_ops", "Strategy & Ops"],
	["legal", "Legal"],
	["healthcare_and_medical", "Healthcare & Medical"],
	["engineering", "Engineering"],
	["economics", "Economics"],
].map(([key, label]) => ({
	id: "aa-capability-" + key.replaceAll("_", "-") + "-index",
	field: "artificial_analysis_" + key + "_index",
	name: "Artificial Analysis " + label + " Index",
}));
