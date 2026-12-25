import { execFileSync } from "node:child_process";
import { createRequire } from "node:module";
import { rawConfigSchema } from "shadcn/schema";
import { expect, test } from "vitest";
import config from "../components.json";

test("ShadCN can load the web app's component configuration", () => {
	const parsed = rawConfigSchema.parse(config);
	expect(parsed.aliases.ui).toBe(config.aliases.ui);
});

test("ShadCN starts with its MCP dependencies loaded", () => {
	const cli = createRequire(import.meta.url).resolve("shadcn");
	const help = execFileSync(process.execPath, [cli, "--help"], { encoding: "utf8", timeout: 20_000 });
	expect(help).toContain("Usage: shadcn");
}, 25_000);
