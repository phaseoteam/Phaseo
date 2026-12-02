// Writes src/renderer/components/lucideTags.json: the search words for each Lucide icon, from lucide-static's tags.json at
// the installed lucide-react version, so the icon picker finds "wallet" when you type "money".
// Usage: node scripts/lucide-tags.mjs (needs the npm registry). Run it after updating lucide-react.
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";

const root = path.join(import.meta.dirname, "..");
const require = createRequire(path.join(root, "package.json"));
const { version } = JSON.parse(readFileSync(path.join(path.dirname(require.resolve("lucide-react/package.json")), "package.json"), "utf8"));
const work = mkdtempSync(path.join(tmpdir(), "lucide-tags-"));
try {
	const shell = process.platform === "win32";
	const tarball = execFileSync("npm", ["pack", `lucide-static@${version}`, "--silent"], { cwd: work, encoding: "utf8", shell }).trim().split("\n").pop();
	execFileSync("tar", ["-xzf", tarball, "package/tags.json"], { cwd: work, shell });
	const tags = JSON.parse(readFileSync(path.join(work, "package", "tags.json"), "utf8"));
	const compact = Object.fromEntries(Object.entries(tags).sort(([a], [b]) => a.localeCompare(b)).map(([name, words]) => [name, [...new Set(words.map(word => word.toLowerCase()))].join(" ")]));
	writeFileSync(path.join(root, "src", "renderer", "components", "lucideTags.json"), `${JSON.stringify(compact)}\n`);
	console.log(`lucide-static ${version}: ${Object.keys(compact).length} icons`);
} finally { rmSync(work, { recursive: true, force: true }); }
