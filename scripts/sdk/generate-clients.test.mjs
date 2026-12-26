import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const script = fileURLToPath(new URL("./generate-clients.mjs", import.meta.url));

for (const failure of ["generator", "constants", "publish", "none"]) {
	test(`SDK generation with failure at ${failure}`, (t) => {
		const cwd = mkdtempSync(path.join(os.tmpdir(), "sdk-test-"));
		t.after(() => rmSync(cwd, { recursive: true, force: true }));
		function write(file, text) {
			const target = path.join(cwd, file);
			mkdirSync(path.dirname(target), { recursive: true });
			writeFileSync(target, text);
		}
		const target = "packages/sdk/sdk-cpp/src/gen";
		write(target + "/old", "previous");
		write("packages/openapi/oapi-cli/dist/cli.js", `
			const fs = require("node:fs");
			const dirs = process.argv[2] === "gen" ? ["cpp", "d","e","f","g","h","i","j","k"] : ["cpp"];
			for (const lang of dirs) {
				const dir = "packages/sdk/sdk-" + lang + "/src/gen";
				fs.mkdirSync(dir, { recursive: true });
				fs.writeFileSync(dir + "/.gen-manifest.json", "{}");
			}
			if (${failure === "generator"}) process.exit(1);
		`);
		write("scripts/sdk/generate-model-id-constants.mjs", `
			import fs from "node:fs";
			if (${failure === "constants"}) process.exit(1);
			fs.writeFileSync(process.argv[4] + "/${target}/model_ids.hpp", "new");
		`);
		if (failure === "publish") write("packages/sdk/sdk-k", "blocked");
		const result = spawnSync(process.execPath, failure === "publish" ? [script] : [script, "cpp"], { cwd });
		if (failure === "none") {
			assert.equal(result.status, 0, result.stderr.toString());
			assert.equal(readFileSync(path.join(cwd, target, "model_ids.hpp"), "utf8"), "new");
			assert.ok(!existsSync(path.join(cwd, target, "old")));
		} else {
			assert.equal(result.status, 1);
			assert.equal(readFileSync(path.join(cwd, target, "old"), "utf8"), "previous");
			assert.ok(!existsSync(path.join(cwd, target, ".gen-manifest.json")));
		}
		assert.deepEqual(readdirSync(cwd).sort(), ["packages", "scripts"]);
	});
}
