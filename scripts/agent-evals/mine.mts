import { createZstdDecompress } from "node:zlib";
import { DatabaseSync } from "node:sqlite";
import { createReadStream, existsSync, globSync, mkdirSync, writeFileSync } from "node:fs";
import { createInterface } from "node:readline";
import { homedir } from "node:os";
import { join, resolve } from "node:path";

export const signatures = {
	separator: /token ['"]&&['"] is not a valid statement separator/i,
	wildcard: /Get-Content : An object at the specified path .*\[.*\].* does not exist/i,
	variable: /Variable reference is not valid.*':'/i,
	readonly: /Cannot overwrite variable \w+ because it is read-only/i,
	quotes: /The string is missing the terminator:/i,
	regex: /rg: regex parse error/i,
	dependencies: /Local package\.json exists, but node_modules missing/i,
	pathspec: /(?:error|fatal): pathspec .* did not match any file/i,
	patch: /apply_patch verification failed|Failed to find expected lines in/i,
	timeout: /command timed out after \d+ milliseconds/i,
};
export function phaseo(cwd: string, root: string) {
	const normalize = (s: string) =>
		s
			.replace(/^\\\\\?\\/, "")
			.replaceAll("\\", "/")
			.toLowerCase();
	const path = normalize(cwd);
	return path === normalize(root) || /^.:\/codex-managed-worktrees\/phaseo\/[^/]+$/.test(path);
}
export function classify(output: string) {
	return Object.entries(signatures)
		.filter(([, pattern]) => pattern.test(output))
		.map(([name]) => name);
}
export const feedback = {
	correction:
		/\b(that's not what I (asked|meant)|you (missed|ignored|forgot)|I (already|explicitly) (asked|said|told))\b/i,
	permission:
		/\b(stop asking|don't ask (me )?(again|for (confirmation|permission))|why (are you|do you keep) asking)\b/i,
	incomplete:
		/\b(why (did you|have you) stop(ped)?|you (haven't|didn't) (finish|complete)|still (broken|not working))\b/i,
};
const excluded = /agent[- ](?:history[- ])?eval|synthetic benchmark|theo[- ]05/i;

async function mine() {
	const home = process.env.CODEX_HOME ?? join(homedir(), ".codex");
	const root = resolve(process.argv[2] ?? process.cwd());
	const seen = new Set<string>();
	const evidence: Record<string, Record<string, number>> = {};
	const counts = { codex: 0, archived: 0, claude: 0, t3: 0, missing: 0, malformed: 0 };
	function record(id: string, output: string, user = false) {
		if (typeof output !== "string") return;
		const keys = user
			? Object.entries(feedback)
					.filter(([, re]) => re.test(output.slice(0, 500)))
					.map(([k]) => k)
			: classify(output);
		for (const key of keys) {
			const hits = (evidence[key] ??= {});
			hits[id] = (hits[id] ?? 0) + 1;
		}
	}
	async function scan(file: string, id = "", claude = false) {
		if (!existsSync(file)) file = join(home, file.slice(file.search(/(?:archived_)?sessions[\\/]/)));
		if (!existsSync(file)) file += ".zst";
		if (!existsSync(file)) {
			counts.missing++;
			return;
		}
		const lines = createInterface({
			input: file.endsWith(".zst")
				? createReadStream(file).pipe(createZstdDecompress())
				: createReadStream(file),
			crlfDelay: Infinity,
		});

		for await (const line of lines) {
			if (
				!line.includes(claude ? '"user"' : '"user_message"') &&
				!line.includes(claude ? '"tool_result"' : '"function_call_output"') &&
				!line.includes('"custom_tool_call_output"')
			)
				continue;
			try {
				const row = JSON.parse(line);
				if (claude) {
					if (!id) {
						if (!row.sessionId || seen.has(row.sessionId) || !phaseo(row.cwd ?? "", root)) return;
						id = row.sessionId;
						seen.add(id);
						counts.claude++;
					}
					if (row.type !== "user") continue;
					if (typeof row.message?.content === "string") {
						record(id, row.message.content, true);
						continue;
					}
					for (const part of row.message?.content ?? []) {
						if (part.type === "text") record(id, part.text, true);
						if (part.type === "tool_result" && part.is_error && typeof part.content === "string")
							record(id, part.content);
					}
				} else if (row.type === "event_msg" && row.payload.type === "user_message") {
					record(id, row.payload.message, true);
				} else if (
					row.type === "response_item" &&
					["function_call_output", "custom_tool_call_output"].includes(row.payload.type)
				) {
					const raw = row.payload.output;
					const output = Array.isArray(raw) ? raw.map((part) => part?.text).join(" ") : raw;
					if (
						typeof output === "string" &&
						!/^(?:Exit code: 0\b|.{0,150}Process exited with code 0\b)/is.test(output)
					)
						record(id, output);
				}
			} catch {
				counts.malformed++;
			}
		}
	}
	const db = new DatabaseSync(join(home, "state_5.sqlite"), { readOnly: true });
	const rows = db
		.prepare(
			"SELECT id,cwd,git_origin_url,git_branch,rollout_path,archived,title,attached_thread_parent_id FROM threads ORDER BY created_at",
		)
		.all();
	db.close();
	for (const row of rows) {
		if (
			!phaseo(String(row.cwd), root) &&
			!/github.com[/:]phaseoteam\/phaseo(?:\.git)?$/i.test(String(row.git_origin_url))
		)
			continue;
		seen.add(String(row.id));
		if (
			excluded.test(String(row.title)) ||
			excluded.test(String(row.git_branch)) ||
			row.attached_thread_parent_id
		)
			continue;
		counts.codex++;
		counts.archived += Number(row.archived);
		await scan(String(row.rollout_path), String(row.id));
	}
	const projects = join(homedir(), ".claude/projects");
	if (existsSync(projects))
		for (const project of globSync("*phaseo*", { cwd: projects }))
			for (const file of globSync("*.jsonl", { cwd: join(projects, project) })) {
				await scan(join(projects, project, file), "", true);
			}
	const state = join(homedir(), ".t3/userdata/statev2.sqlite");
	if (existsSync(state)) {
		const t3 = new DatabaseSync(state, { readOnly: true });
		const sessions = t3
			.prepare(
				"SELECT provider_thread_id,provider_session_id,thread_id,orchestration_v2_projection_threads.title,workspace_root FROM orchestration_v2_projection_provider_threads JOIN orchestration_v2_projection_threads USING(thread_id) JOIN projection_projects USING(project_id)",
			)
			.all();
		const commands = t3.prepare(
			"SELECT payload_json FROM orchestration_v2_projection_turn_items WHERE thread_id=? AND provider_thread_id=? AND type='command_execution' AND status='failed'",
		);
		const messages = t3.prepare(
			"SELECT substr(search_text,1,500) AS snippet FROM orchestration_v2_projection_messages WHERE thread_id=? AND role='user'",
		);
		const scanned = new Set();
		for (const row of sessions) {
			const id = String(row.provider_session_id ?? row.thread_id);
			if (!phaseo(String(row.workspace_root), root) || seen.has(id) || excluded.test(String(row.title)))
				continue;
			seen.add(id);
			counts.t3++;
			if (!scanned.has(row.thread_id)) {
				scanned.add(row.thread_id);
				for (const message of messages.iterate(row.thread_id)) record(id, String(message.snippet), true);
			}
			for (const item of commands.iterate(row.thread_id, row.provider_thread_id)) {
				record(id, JSON.parse(String(item.payload_json)).output ?? "");
			}
		}
		t3.close();
	}
	const dir = join(homedir(), ".phaseo-agent-evals");
	mkdirSync(dir, { recursive: true, mode: 0o700 });
	writeFileSync(join(dir, "evidence.json"), JSON.stringify({ counts, evidence }), { mode: 0o600 });
	console.log(counts);
	console.table(
		Object.entries(evidence)
			.map(([key, hits]) => ({
				key,
				sessions: Object.keys(hits).length,
				events: Object.values(hits).reduce((a, b) => a + b, 0),
			}))
			.sort((a, b) => b.sessions - a.sessions),
	);
}
if (import.meta.main) await mine();
