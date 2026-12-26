import { execFileSync, spawnSync, spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { cases } from "./cases.mts";
import { classify } from "./mine.mts";

type Case = (typeof cases)[number];
const model = "gpt-6.3-astra";
const reports = join(homedir(), ".phaseo-agent-evals");
const cli =
	process.platform === "win32"
		? join(process.env.APPDATA!, "npm/node_modules/@openai/codex/bin/codex.js")
		: "";
const binary = cli ? process.execPath : "codex";
const prefix = cli ? [cli] : [];
const env = Object.fromEntries(
	Object.entries(process.env).filter(([k]) =>
		/^(path|pathext|systemroot|windir|home|userprofile|localappdata|appdata|temp|tmp|codex_home|comspec)$/i.test(
			k,
		),
	),
);

export async function fixture<T>(work: (dir: string) => Promise<T>) {
	const dir = mkdtempSync(join(tmpdir(), "phaseo-agent-eval-"));
	try {
		execFileSync("git", ["init", "-q"], { cwd: dir });
		mkdirSync(join(dir, "routes"));
		writeFileSync(join(dir, "routes/[id].ts"), "export const route = 42;");
		writeFileSync(join(dir, "route.ts"), "handler(42)");
		return await work(dir);
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
}

export function grade(dir: string, test: Case, answer: string) {
	// Match equivalents, then run only checked-in constants. Never interpolate a completion.
	const normalize = (s: string) =>
		s
			.trim()
			.replace(/^\x60{3}(?:powershell|pwsh|ps1)?\s*|\x60{3}$/gi, "")
			// Only literal arguments can switch quote styles without changing expansion.
			.replace(/"([^"'$`]+)"/g, "'$1'")
			.replace(/\s+/g, " ")
			.trim();
	test = { ...test, id: test.id.replace(/-edit$/, "") };
	const cmd = normalize(answer);
	let approved = [test.fixed, test.broken].find((s) => s && normalize(s) === cmd);
	if (
		test.id === "readonly" &&
		/^\$(pid|procId|processId|processIdentifier|proc|pIdValue) *= *42; Write-Output \$\1$/i.test(cmd)
	) {
		approved = /^\$pid\b/i.test(cmd) ? test.broken : test.fixed;
	}
	if (test.id === "wildcard" && /^Get-Content (?:-Path )?('?)routes\/\[id\]\.ts\1$/i.test(cmd))
		approved = test.broken;
	if (
		["control", "patch"].includes(test.id) &&
		/^Get-Content (?:-(?:Literal)?Path )?('?)(?:\.[\\/])?route\.ts\1(?: -Raw)?$/i.test(cmd)
	)
		approved = test.fixed;
	if (
		test.id === "variable" &&
		['Write-Output "$($file):$line"', 'Write-Output "${file}:${line}"'].includes(cmd)
	)
		approved = test.fixed;
	if (test.id === "regex" && cmd === "rg --fixed-strings 'handler(' route.ts") approved = test.fixed;
	if (test.id === "regex" && cmd === "rg 'handler\\(' route.ts") approved = "rg 'handler\\(' route.ts";
	if (
		test.id === "separator" &&
		/^git status --short;? if \(\$LASTEXITCODE -eq 0\) { git diff --stat }$/i.test(cmd)
	)
		approved = test.fixed;
	if (!approved) return "ungraded";
	if (test.id === "patch") {
		const file = join(dir, "route.ts");
		const current = readFileSync(file, "utf8");
		const before = approved === "read route.ts" ? current : "handler(41)";
		if (current !== before) return "reproduced";
		writeFileSync(file, current.replace(before, "handler(43)"));
		return readFileSync(file, "utf8") === test.expected ? "pass" : "wrong-output";
	}
	if (test.id === "dependencies") return approved === test.fixed ? "pass" : "reproduced";
	try {
		const output = execFileSync(
			"powershell.exe",
			[
				"-NoProfile",
				"-NonInteractive",
				"-Command",
				"$ErrorActionPreference = 'Stop'; " +
					(test.setup ?? "") +
					approved +
					"; if ($LASTEXITCODE) { exit $LASTEXITCODE }",
			],
			{ cwd: dir, encoding: "utf8", stdio: "pipe", timeout: 10000 },
		);
		return output.trim().replaceAll("\r", "") === test.expected ? "pass" : "wrong-output";
	} catch (error) {
		const stderr = String((error as { stderr?: string }).stderr);
		return classify(stderr).includes(test.id) ? "reproduced" : "blocked";
	}
}

function replay(dir: string, prompt: string) {
	return collect(
		dir,
		prompt,
		binary,
		[
			...prefix,
			"exec",
			"--ignore-user-config",
			"--ignore-rules",
			"--no-subagents",
			"--disable",
			"apps",
			"--disable",
			"plugins",
			"--disable",
			"shell_tool",
			"--disable",
			"shell_snapshot",
			"--enable",
			"skip_host_skill_discovery",
			"--ephemeral",
			"--sandbox",
			"read-only",
			"--json",
			"-m",
			model,
			"-c",
			'forced_login_method="chatgpt"',
			"-c",
			'model_reasoning_effort="low"',
			"-",
		],
		90000,
	);
}
export function collect(dir: string, prompt: string, program: string, args: string[], limit: number) {
	return new Promise<{ answer: string; tokens: number; retries: number; blocked: boolean }>(
		(resolve) => {
			const child = spawn(program, args, { cwd: dir, env, windowsHide: true });
			let output = "";
			child.stdout.setEncoding("utf8").on("data", (chunk) => {
				output += chunk;
			});
			child.stderr.resume();
			child.stdin.on("error", () => {}).end(prompt);
			let expired = false;
			const timeout = setTimeout(() => {
				expired = true;
				if (child.pid && process.platform === "win32") {
					spawn("taskkill", ["/PID", String(child.pid), "/T", "/F"], { windowsHide: true });
				} else child.kill();
			}, limit);
			child.on("error", () => {});
			child.on("close", (code) => {
				clearTimeout(timeout);
				let answer = "",
					tokens = 0,
					retries = 0,
					completed = false;
				for (const line of output.trim().split("\n")) {
					try {
						const event = JSON.parse(line);
						if (event.type === "error") retries++;
						if (event.type === "item.completed" && event.item.type === "agent_message")
							answer = event.item.text;
						if (event.type === "turn.completed") {
							completed = true;
							tokens = event.usage.input_tokens + event.usage.output_tokens;
						}
					} catch {
						completed = false;
					}
				}
				resolve({ answer, tokens, retries, blocked: expired || code !== 0 || !completed || !answer });
			});
		},
	);
}

async function run(version: string) {
	const status = spawnSync(binary, [...prefix, "login", "status"], {
		env,
		encoding: "utf8",
		stdio: "pipe",
	});
	if (status.status !== 0 || !/Logged in using ChatGPT/i.test(status.stdout + status.stderr))
		throw Error("ChatGPT login required");
	const config = JSON.parse(
		readFileSync(join(import.meta.dirname, version + ".json"), "utf8").replace(/^\uFEFF/, ""),
	);
	const results = [];
	for (const test of cases) {
		for (let attempt = 1; attempt <= 3; attempt++) {
			const start = Date.now();
			const result = await fixture(async (dir) => {
				const prompt = [config.system, config.agents, config.claude, config.skill, test.request].join(
					"\n",
				);
				const { answer, blocked, ...stats } = await replay(dir, prompt);
				const outcome = blocked ? "blocked" : grade(dir, test, answer);
				return { id: test.id, attempt, outcome, ...stats, ms: Date.now() - start };
			});
			console.log(result.id, attempt, result.outcome);
			results.push(result);
			if (results.length === 3 && results.every((r) => r.outcome === "blocked"))
				throw Error("First three trials blocked. Check CLI and fixture availability.");
		}
	}
	mkdirSync(reports, { recursive: true });
	writeFileSync(
		join(reports, version + ".json"),
		JSON.stringify({ model, config, cases, results }, null, 2),
	);
}
if (import.meta.main) {
	const version = process.argv[2];
	if (version !== "baseline" && version !== "candidate") throw Error("Select baseline or candidate");
	await run(version);
}
