import assert from "node:assert/strict";
import { test } from "node:test";
import { buildIR } from "@phaseo/oapi-core";
import { backendJava } from "@phaseo/oapi-backend-java";
import { backendCsharp } from "@phaseo/oapi-backend-csharp";
import { backendPhp } from "@phaseo/oapi-backend-php";
import { backendGo } from "@phaseo/oapi-backend-go";

for (const status of ["201", "2XX", "4XX"]) {
	test(`Go octet-stream downloads with a JSON ${status} response`, async () => {
		const { ir } = buildIR({
			openapi: "3.0.3",
			info: { title: "Download", version: "1" },
			paths: {
				"/download": {
					get: {
						operationId: "download",
						responses: {
							"200": { description: "File", content: { "application/octet-stream": { schema: { type: "string", format: "binary" } } } },
							[status]: { description: "Metadata", content: { "application/json": { schema: { type: "object" } } } }
						}
					}
				}
			}
		});
		const files = await backendGo.generate(ir, { outDir: "." });
		const operations = files.find(file => file.path === "operations.go");
		assert.ok(operations);
		assert.equal(operations.contents.includes("response.isJSON()"), status !== "4XX");
	});
}

test("PHP preserves NDJSON on a later successful response", async () => {
	const { ir } = buildIR({
		openapi: "3.0.3",
		info: { title: "Download", version: "1" },
		paths: {
			"/download": {
				get: {
					operationId: "download",
					responses: {
						"200": { description: "Text", content: { "text/plain": {} } },
						"206": { description: "Records", content: { "application/x-ndjson": {} } }
					}
				}
			}
		}
	});
	const files = await backendPhp.generate(ir, { outDir: "." });
	assert.ok(files.find(file => file.path === "Operations.php")?.contents.includes("$client->requestRaw("));
});

for (const contentType of ["audio/mpeg", "application/octet-stream", "application/json"]) {
	test(`selects the transport from the successful ${contentType} response`, async () => {
		const binary = contentType !== "application/json";
		const { ir } = buildIR({
			openapi: "3.0.3",
			info: { title: "Download", version: "1" },
			paths: {
				"/download": {
					post: {
						operationId: "download",
						responses: {
							"201": { description: "Result", content: { [contentType]: {} } },
							"400": { description: "Error", content: { "application/json": {} } }
						}
					}
				}
			}
		});
		for (const [backend, sender] of [
			[backendJava, binary ? "client.requestBytes(" : "client.request("],
			[backendCsharp, binary ? "client.SendBytesAsync(" : "client.SendAsync<"],
			[backendPhp, binary ? "$client->requestRaw(" : "$client->request("]
		] as const) {
			const files = await backend.generate(ir, { outDir: "." });
			const operations = files.find(file => file.path.startsWith("Operations."));
			assert.ok(operations?.contents.includes(sender), backend.id);
		}
	});
}
