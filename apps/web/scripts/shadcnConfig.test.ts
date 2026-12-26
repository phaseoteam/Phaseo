import { execFile } from "node:child_process";
import { createRequire } from "node:module";
import { promisify } from "node:util";
import { rawConfigSchema } from "shadcn/schema";
import { expect, test } from "vitest";
import config from "../components.json";

test("ShadCN can load the web app's component configuration", () => {
	const parsed = rawConfigSchema.parse(config);
	expect(parsed.aliases.ui).toBe(config.aliases.ui);
});

test("ShadCN starts with its MCP dependencies loaded", async ({ signal }) => {
	const cli = createRequire(import.meta.url).resolve("shadcn");
	const { stdout } = await promisify(execFile)(process.execPath, [cli, "--help"], { signal });
	expect(stdout).toContain("Usage: shadcn");
});
