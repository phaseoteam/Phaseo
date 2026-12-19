import { execFileSync } from "node:child_process";
import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { snapshot as openapi } from "./api-contract/snapshot.mjs";

const { MERGE_BASE, HEAD_SHA, RUNNER_TEMP, GITHUB_OUTPUT, PROJECTIONS } = process.env;
const cli = join(RUNNER_TEMP, "projections");
const requested = JSON.parse(PROJECTIONS);
const states = {};
const reports = join(RUNNER_TEMP, "reports");
mkdirSync(reports, { recursive: true });

async function extract(id, directory) {
	if (id === "supabase-schema") {
		execFileSync(process.execPath, [".github/projections/supabase-schema/snapshot.mjs", MERGE_BASE, HEAD_SHA, directory]);
		return;
	}
	for (const [side, sha] of [["before", MERGE_BASE], ["after", HEAD_SHA]]) {
		const path = join(directory, side + ".json");
		if (id === "api-contract") {
			writeFileSync(path, openapi(cli, sha, directory));
		} else {
			const { extractGateway } = await import("./gateway-executors/registry.mjs");
			const data = extractGateway(file => execFileSync("git", ["show", sha + ":" + file], { encoding: "utf8" }));
			writeFileSync(path, JSON.stringify({ protocolVersion: 0, ...data }));
		}
	}
}

for (const id of ["api-contract", "gateway-executors", "supabase-schema"]) {
	if (!requested.includes(id)) {
		states[id] = "unchanged";
		continue;
	}
	try {
		const directory = join(RUNNER_TEMP, id);
		mkdirSync(directory, { recursive: true });
		await extract(id, directory);
		const html = join(directory, id + ".html");
		const diff = execFileSync(cli, [
			"compare", "-p", id, "--json",
			"--before-extraction", join(directory, "before.json"),
			"--after-extraction", join(directory, "after.json"),
			"--png", join(directory, "preview.png"), "--theme", "light,dark",
			"--pr-artifact", html,
		], { maxBuffer: 128 << 20 });
		if (JSON.parse(diff).comparison.changes.length === 0) {
			states[id] = "unchanged";
			continue;
		}
		// GitHub rewrites control characters, including Unicode escapes in bundled JS.
		const body = readFileSync(html, "utf8").replace(/\\u00([01][0-9a-f])/gi, "\\x$1").replaceAll("\x01", "\\x01");
		if (Buffer.byteLength(body) > 16 * 1024 * 1024) throw new Error("Report exceeds GitHub's 16 MiB limit");
		writeFileSync(join(reports, id + ".html"), body);
		states[id] = "publish";
	} catch (error) {
		console.error("::warning::Could not render " + id + ". Leaving its previous artifact intact.");
		console.error(JSON.stringify(error.message.slice(0, 1000)));
		states[id] = "failed";
	}
}
appendFileSync(GITHUB_OUTPUT, "states=" + JSON.stringify(states) + "\n");
