import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { backendTs } from "@phaseo/oapi-backend-ts";
import { buildIR, loadOpenApi } from "@phaseo/oapi-core";

test("a referenced override emits one query property and keeps the same-name header", async (t) => {
	const dir = await mkdtemp(path.join(tmpdir(), "oapi-params-"));
	t.after(() => rm(dir, { recursive: true, force: true }));
	const spec = path.join(dir, "spec.json");
	await writeFile(spec, JSON.stringify({
		openapi: "3.0.3",
		info: { title: "Items", version: "1" },
		components: { parameters: {
			Page: { in: "query", name: "page", required: true, schema: { type: "integer" } }
		} },
		paths: { "/items": {
			parameters: [
				{ in: "query", name: "page", schema: { type: "string" } },
				{ in: "header", name: "page", schema: { type: "boolean" } }
			],
			get: {
				operationId: "listItems",
				parameters: [{ $ref: "#/components/parameters/Page" }],
				responses: { "200": { description: "ok" } }
			}
		} }
	}));
	const { ir } = buildIR(await loadOpenApi(spec));
	const files = await backendTs.generate(ir, { outDir: dir });
	const client = files.find(file => file.path === "client/default.ts");
	assert.ok(client);
	assert.deepEqual(client.contents.match(/\bpage\??: \w+;/g), ["page: number;", "page?: boolean;"]);
});
