import assert from "node:assert/strict";
import test from "node:test";
import { normalizeBounds } from "./snapshot.mjs";

test("only the two overflowing YAML bounds are converted to decimal notation", () => {
	const input = "  minimum: -9223372036854776000\r\n  maximum: 9223372036854776000\n  minimum: -1\n  example: 9223372036854776000";
	const expected = "  minimum: -9223372036854776000.0\r\n  maximum: 9223372036854776000.0\n  minimum: -1\n  example: 9223372036854776000";
	assert.equal(normalizeBounds(input), expected);
	assert.equal(normalizeBounds(expected), expected);
});
