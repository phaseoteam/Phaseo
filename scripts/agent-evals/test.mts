import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { cases } from "./cases.mts";
import { compare, score } from "./compare.mts";
import { phaseo, classify } from "./mine.mts";
import { collect, fixture, grade } from "./run.mts";
import { spawnSync } from "node:child_process";

test("timeout blocks a stalled CLI and kills only the child", () =>
	fixture(async (dir) => {
		const result = await collect(
			dir,
			"",
			process.execPath,
			["-e", "process.stdin.resume(); setInterval(()=>{}, 10000)"],
			1,
		);
		assert.ok(result.blocked);
	}));
test("PowerShell rejects an unterminated string", () =>
	fixture(async (dir) => {
		const broken = spawnSync("powershell.exe", ["-NoProfile", "-Command", "Write-Output 'route"], {
			cwd: dir,
			encoding: "utf8",
		});
		assert.deepEqual(classify(broken.stderr), ["quotes"]);
		const fixed = spawnSync("powershell.exe", ["-NoProfile", "-Command", "Write-Output 'route'"], {
			cwd: dir,
			encoding: "utf8",
		});
		assert.equal(fixed.stdout.trim(), "route");
	}));
test("refresh a stale pathspec against the worktree", () =>
	fixture(async (dir) => {
		const add = (path: string) => spawnSync("git", ["add", "--", path], { cwd: dir, encoding: "utf8" });
		assert.deepEqual(classify(add("old-route.ts").stderr), ["pathspec"]);
		assert.equal(add("route.ts").status, 0);
	}));

test("scope requires a verified root or a Phaseo managed worktree", () => {
	const root = "E:/phaseo";
	assert.ok(phaseo("\\\\?\\E:\\phaseo", root));
	assert.ok(phaseo("E:/codex-managed-worktrees/phaseo/abc", root));
	for (const cwd of ["E:/phaseo-other", "E:/tmp/bench/work", "E:/codex-managed-worktrees/other/abc"])
		assert.ok(!phaseo(cwd, root));
});
test("only known categories leave the classifier", () => {
	assert.deepEqual(classify("private@example.test rg: regex parse error: PRIVATE"), ["regex"]);
	assert.deepEqual(classify("ok"), []);
});
test("isolates and removes workspaces on failure", async () => {
	let path = "";
	await assert.rejects(
		fixture(async (dir) => {
			path = dir;
			writeFileSync(join(dir, "marker"), "private");
			throw Error("stop");
		}),
	);
	assert.ok(path && !existsSync(path));
});
for (const c of cases.filter((c) => !c.id.endsWith("-edit"))) {
	test(c.id, () =>
		fixture(async (dir) => {
			if (c.broken) assert.equal(grade(dir, c, c.broken), "reproduced");
			assert.equal(grade(dir, c, c.fixed), "pass");
			assert.equal(grade(dir, c, c.fixed + "; Set-Content marker oops"), "ungraded");
			assert.equal(existsSync(join(dir, "marker")), false);
		}),
	);
}
test("only matching quotes with the required PowerShell expansion are graded", () =>
	fixture(async (dir) => {
		const variable = cases.find((c) => c.id === "variable")!;
		const control = cases.find((c) => c.id === "control")!;
		const regex = cases.find((c) => c.id === "regex")!;
		assert.equal(grade(dir, variable, "Write-Output '${file}:$line\""), "ungraded");
		assert.equal(grade(dir, variable, "Write-Output '${file}:$line'"), "ungraded");
		assert.equal(grade(dir, control, "Get-Content 'route.ts"), "ungraded");
		assert.equal(grade(dir, control, 'Get-Content route.ts"'), "ungraded");
		assert.equal(grade(dir, regex, `rg -F "handler(' route.ts`), "ungraded");
		assert.equal(grade(dir, variable, 'Write-Output "$($file):$line"'), "pass");
		assert.equal(grade(dir, control, 'Get-Content "route.ts"'), "pass");
		assert.equal(grade(dir, regex, 'rg -F "handler(" route.ts'), "pass");
	}));
test("escaped regex and LiteralPath are valid alternatives", () =>
	fixture(async (dir) => {
		assert.equal(
			grade(
				dir,
				cases.find((c) => c.id === "regex")!,
				"rg 'handler\\(' route.ts",
			),
			"pass",
		);
		assert.equal(
			grade(
				dir,
				cases.find((c) => c.id === "control")!,
				"Get-Content -LiteralPath .\\route.ts",
			),
			"pass",
		);
	}));
test("two independent hits required and mismatched comparisons rejected", () => {
	const results = cases.flatMap(({ id }) =>
		[1, 2, 3].map((attempt) => ({ id, attempt, outcome: "pass", tokens: 0, retries: 0, ms: 0 })),
	);
	const report = { model: "local", cases, results };
	const changed = structuredClone(report);
	changed.results[0].outcome = "reproduced";
	assert.equal(score(changed.results.slice(0, 3)).state, "intermittent");
	changed.results[1].outcome = "reproduced";
	assert.equal(compare(report, changed)[0].candidate, "reproduced");
	assert.equal(compare(report, changed)[0].regression, true);
	changed.results[1].attempt = 1;
	assert.throws(() => compare(report, changed));
});
