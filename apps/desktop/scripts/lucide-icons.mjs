// Writes src/renderer/components/lucideIcons.json: every Lucide icon's drawing (its SVG elements) and search words, from
// lucide-static's icon-nodes.json and tags.json at the installed lucide-react version. The icon picker loads this one file
// to draw any icon at once and to find "wallet" when you type "money".
// Usage: node scripts/lucide-icons.mjs (needs the npm registry). Run it after updating lucide-react.
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";

const root = path.join(import.meta.dirname, "..");
const require = createRequire(path.join(root, "package.json"));
const { version } = JSON.parse(readFileSync(path.join(path.dirname(require.resolve("lucide-react/package.json")), "package.json"), "utf8"));
const work = mkdtempSync(path.join(tmpdir(), "lucide-icons-"));
try {
	const shell = process.platform === "win32";
	const tarball = execFileSync("npm", ["pack", `lucide-static@${version}`, "--silent"], { cwd: work, encoding: "utf8", shell }).trim().split("\n").pop();
	execFileSync("tar", ["-xzf", tarball, "package/tags.json", "package/icon-nodes.json"], { cwd: work, shell });
	const tags = JSON.parse(readFileSync(path.join(work, "package", "tags.json"), "utf8"));
	const nodes = JSON.parse(readFileSync(path.join(work, "package", "icon-nodes.json"), "utf8"));
	// name → [search words, SVG elements]
	const compact = Object.fromEntries(Object.keys(nodes).sort().map(name => [name, [[...new Set((tags[name] ?? []).map(word => word.toLowerCase()))].join(" "), nodes[name]]]));
	writeFileSync(path.join(root, "src", "renderer", "components", "lucideIcons.json"), `${JSON.stringify(compact)}\n`);
	console.log(`lucide-static ${version}: ${Object.keys(compact).length} icons`);
} finally { rmSync(work, { recursive: true, force: true }); }
