// Copies the repository's Phaseo skills (.agents/skills/phaseo-*) into the bundled Phaseo plugin, so the plugin ships the
// same instructions agents use in this repository without a second copy to keep in sync. The target is generated and
// gitignored; run by build:main (and so by dev and package).
import { cp, mkdir, rm } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import path from "node:path";

const desktop = fileURLToPath(new URL("..", import.meta.url));
const source = path.join(desktop, "..", "..", ".agents", "skills");
const target = path.join(desktop, "plugins", "phaseo", "skills");
/** Skills for people using Phaseo from a chat, not for working on this repository. Their `agents/` (Codex UI metadata) and `evals/` folders stay out. */
const skills = ["phaseo-model-selection", "phaseo-usage-monitoring", "phaseo-gateway", "phaseo-routing-presets", "phaseo-guardrails"];

await rm(target, { recursive: true, force: true });
await mkdir(target, { recursive: true });
for (const skill of skills) await cp(path.join(source, skill), path.join(target, skill), { recursive: true, filter: file => !/(^|[\\/])(?:agents|evals)([\\/]|$)/.test(path.relative(path.join(source, skill), file)) });
console.log(`Bundled ${skills.length} Phaseo skills into plugins/phaseo/skills.`);
