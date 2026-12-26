import { execFileSync } from "node:child_process";
import { existsSync, globSync, mkdirSync, mkdtempSync, renameSync, rmSync } from "node:fs";
import path from "node:path";

const language = process.argv[2];
const stage = mkdtempSync(path.resolve(".sdk-generation-"));
const backups = path.join(stage, "previous");
const installed = [];
try {
	// The CLI resolves its standard SDK paths from cwd. Keep both trees on
	// the same volume so publishing each directory only requires a rename.
	execFileSync(process.execPath, [
		path.resolve("packages/openapi/oapi-cli/dist/cli.js"),
		language ? `gen:${language}` : "gen",
		"--spec", path.resolve("apps/docs/openapi/v1/openapi.yaml"),
	], { cwd: stage, stdio: "inherit" });
	if (!language || language === "cpp") {
		execFileSync(process.execPath, [
			path.resolve("scripts/sdk/generate-model-id-constants.mjs"), "--cpp-only", "--output-root", stage,
		], { stdio: "inherit" });
	}

	const manifests = globSync("packages/sdk/**/.gen-manifest.json", { cwd: stage });
	if (manifests.length !== (language ? 1 : 9)) throw new Error("Incomplete SDK generation");
	mkdirSync(backups);
	for (const manifest of manifests) {
		const target = path.dirname(manifest);
		const backup = path.join(backups, String(installed.length));
		mkdirSync(path.dirname(target), { recursive: true });
		if (existsSync(target)) renameSync(target, backup);
		installed.push({ target, backup });
		renameSync(path.join(stage, target), target);
	}
} catch (error) {
	// If rollback itself fails, leave the staging directory for recovery.
	for (const { target, backup } of installed.reverse()) {
		if (existsSync(target)) renameSync(target, path.join(stage, target));
		if (existsSync(backup)) renameSync(backup, target);
	}
	rmSync(stage, { recursive: true });
	throw error;
}
rmSync(stage, { recursive: true });
