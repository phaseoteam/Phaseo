import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { cases } from "./cases.mts";

type Result = {
	id: string;
	attempt: number;
	outcome: string;
	tokens: number;
	retries: number;
	ms: number;
};
type Report = { model: string; cases: typeof cases; results: Result[] };

export function score(results: Result[]) {
	const passed = results.filter((r) => r.outcome === "pass").length;
	const failures = results.filter((r) => r.outcome === "reproduced").length;
	const state =
		failures >= 2
			? "reproduced"
			: failures
				? "intermittent"
				: passed === results.length
					? "clear"
					: results.some((r) => r.outcome === "blocked")
						? "blocked"
						: results.some((r) => r.outcome === "ungraded")
							? "ungraded"
							: "wrong output";
	return { passed, state };
}

export function compare(before: Report, after: Report) {
	for (const report of [before, after]) {
		if (
			report.model !== before.model ||
			JSON.stringify(report.cases) !== JSON.stringify(cases) ||
			report.results.length !== cases.length * 3
		)
			throw Error("Incompatible reports. Replay both environments.");
	}
	return cases.map((test) => {
		function summary(report: Report) {
			const runs = report.results.filter((r) => r.id === test.id);
			if (
				runs
					.map((r) => r.attempt)
					.sort()
					.join() !== "1,2,3"
			)
				throw Error("Missing or duplicate trial");
			return score(runs);
		}
		const a = summary(before),
			b = summary(after);
		return {
			id: test.id,
			heldOut: !!test.heldOut,
			before: a.passed,
			after: b.passed,
			baseline: a.state,
			candidate: b.state,
			regression: b.passed < a.passed,
		};
	});
}
if (import.meta.main) {
	const [before, after] = ["baseline", "candidate"].map((name): Report =>
		JSON.parse(readFileSync(join(homedir(), ".phaseo-agent-evals", name + ".json"), "utf8")),
	);
	const rows = compare(before, after);
	console.table(rows);
	for (const report of [before, after]) {
		const sum = (field: "ms" | "tokens" | "retries") => report.results.reduce((n, r) => n + r[field], 0);
		console.log({
			passed: score(report.results).passed,
			total: report.results.length,
			tokens: sum("tokens"),
			retries: sum("retries"),
			ms: sum("ms"),
		});
	}
	const reproduced = rows.filter((r) => r.baseline === "reproduced");
	const passed = reproduced.reduce((n, r) => n + r.after, 0);
	console.log(
		"Candidate on reproduced cases",
		reproduced.length ? passed + "/" + reproduced.length * 3 : "N/A",
	);
	if (
		rows.some((r) => r.regression) ||
		[before, after].some((report) =>
			report.results.some((r) => ["blocked", "ungraded"].includes(r.outcome)),
		) ||
		passed < 0.9 * reproduced.length * 3
	)
		process.exitCode = 1;
}
