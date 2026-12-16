import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

const definition = JSON.parse(readFileSync(new URL("./projection.json", import.meta.url)));

// The YAML reader requires integers to fit in 64 bits. Keep the same decimal
// value for Phaseo's rounded seed limits without touching the checked-in spec.
export function normalizeBounds(yaml) {
	return yaml.replace(/^( +(?:minimum|maximum): -?9223372036854776000)$/gm, "$1.0");
}

export function snapshot(cli, sha, directory) {
	const root = mkdtempSync(join(directory, "openapi-"));
	try {
		const file = definition.inputs.document;
		const yaml = execFileSync("git", ["show", sha + ":" + file], { encoding: "utf8", maxBuffer: 32 << 20 });
		mkdirSync(dirname(join(root, file)), { recursive: true });
		writeFileSync(join(root, file), normalizeBounds(yaml));
		// Only the spec is present, so references cannot load other files from the PR.
		return execFileSync(cli, ["__extract", "openapi-spec"], {
			maxBuffer: 64 << 20,
			input: JSON.stringify({
				protocolVersion: 0,
				projection: { id: definition.id, definition },
				repository: {
					mode: "materialized", root, checkout: root,
					revision: { kind: "commit", ref: sha, commit: sha, dirty: false },
				},
				capabilities: { trusted: false, network: false },
			}),
		});
	} finally {
		rmSync(root, { recursive: true, force: true });
	}
}
