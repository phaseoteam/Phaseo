import { test } from "node:test";
import assert from "node:assert/strict";
import type { OpenAPIV3 } from "openapi-types";
import { buildIR } from "../src/builder.js";

test("operation parameters replace the whole inherited definition only for that operation", () => {
	const { ir, diagnostics } = buildIR({
		openapi: "3.0.3",
		info: { title: "Items", version: "1" },
		components: { parameters: {
			Shared: { name: "id", in: "query", required: true, description: "Shared", schema: { type: "string" } },
			Alias: { $ref: "#/components/parameters/Shared" }
		} },
		paths: { "/items": {
			parameters: [{ $ref: "#/components/parameters/Alias" }],
			get: {
				operationId: "getItems",
				parameters: [{ name: "id", in: "query", schema: { type: "boolean" } }],
				responses: {}
			},
			post: { operationId: "postItems", responses: {} }
		} }
	});
	assert.deepEqual(diagnostics, []);
	assert.deepEqual(ir.operations.map(op => op.params), [
		[{ name: "id", in: "query", required: false, doc: undefined, schema: { kind: "primitive", type: "boolean" } }],
		[{ name: "id", in: "query", required: true, doc: "Shared", schema: { kind: "primitive", type: "string" } }]
	]);
});

test("missing and cyclic parameter references produce errors", () => {
	const { diagnostics } = buildIR({
		openapi: "3.0.3",
		info: { title: "Items", version: "1" },
		components: { parameters: { Loop: { $ref: "#/components/parameters/Loop" } } },
		paths: { "/items": { get: {
			parameters: [{ $ref: "#/components/parameters/Missing" }, { $ref: "#/components/parameters/Loop" }],
			responses: {}
		} } }
	});
	assert.equal(diagnostics.length, 2);
	assert.ok(diagnostics.every(d => d.level === "error" && d.code === "parameter.ref.unresolved"));
});

test("classifies JSONL downloads as text rather than a single JSON value", () => {
	const { ir } = buildIR({
		openapi: "3.0.3",
		info: { title: "Results", version: "1" },
		paths: { "/results": { get: { operationId: "results", responses: {
			"200": { description: "JSONL", content: { "application/x-ndjson": { schema: { type: "string" } } } }
		} } } },
	});
	assert.equal(ir.operations[0]?.responses[0]?.kind, "text");
	assert.deepEqual(ir.operations[0]?.responses[0]?.schema, { kind: "primitive", type: "string" });
});

test("buildIR sorts models and operations deterministically", () => {
	const doc: OpenAPIV3.Document = {
		openapi: "3.0.3",
		info: { title: "Sort API", version: "1.0.0" },
		paths: {
			"/b": {
				get: {
					operationId: "getB",
					responses: { "200": { description: "ok" } }
				}
			},
			"/a": {
				get: {
					operationId: "getA",
					responses: { "200": { description: "ok" } }
				}
			}
		},
		components: {
			schemas: {
				Zeta: { type: "string" },
				Alpha: { type: "string" }
			}
		}
	};

	const { ir } = buildIR(doc);
	assert.equal(ir.models[0]?.name, "Alpha");
	assert.equal(ir.models[1]?.name, "Zeta");
	assert.equal(ir.operations[0]?.operationId, "getA");
	assert.equal(ir.operations[1]?.operationId, "getB");
});

test("buildIR resolves name collisions with numeric suffix", () => {
	const doc: OpenAPIV3.Document = {
		openapi: "3.0.3",
		info: { title: "Collision API", version: "1.0.0" },
		paths: {},
		components: {
			schemas: {
				"Foo Bar": { type: "string" },
				"Foo-Bar": { type: "string" }
			}
		}
	};

	const { ir } = buildIR(doc);
	assert.equal(ir.models[0]?.name, "FooBar");
	assert.equal(ir.models[1]?.name, "FooBar2");
});

test("buildIR excludes internal paths and operations", () => {
	const doc: OpenAPIV3.Document = {
		openapi: "3.0.3",
		info: { title: "Public API", version: "1.0.0" },
		paths: {
			"/public": {
				get: {
					operationId: "getPublic",
					responses: { "200": { description: "ok" } }
				},
				post: {
					"x-internal": true,
					operationId: "createInternal",
					responses: { "200": { description: "ok" } }
				} as OpenAPIV3.OperationObject
			},
			"/websocket": {
				get: {
					operationId: "openWebSocket",
					responses: { "101": { description: "switching protocols" } }
				}
			},
			"/internal": {
				"x-internal": true,
				get: {
					operationId: "getInternal",
					responses: { "200": { description: "ok" } }
				}
			} as OpenAPIV3.PathItemObject
		},
		components: { schemas: {} }
	};

	const { ir } = buildIR(doc);
	assert.deepEqual(ir.operations.map((operation) => operation.operationId), ["getPublic"]);
});

test("buildIR reports diagnostics for unsupported schemas", () => {
	const doc: OpenAPIV3.Document = {
		openapi: "3.0.3",
		info: { title: "Diag API", version: "1.0.0" },
		paths: {},
		components: {
			schemas: {
				Weird: { not: { type: "string" } }
			}
		}
	};

	const { diagnostics } = buildIR(doc);
	assert.ok(diagnostics.some((diag) => diag.code === "schema.unsupported"));
});
