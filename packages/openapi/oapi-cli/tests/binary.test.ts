import assert from "node:assert/strict";
import { test } from "node:test";
import { buildIR } from "@phaseo/oapi-core";
import { backendJava } from "@phaseo/oapi-backend-java";
import { backendCsharp } from "@phaseo/oapi-backend-csharp";
import { backendPhp } from "@phaseo/oapi-backend-php";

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
