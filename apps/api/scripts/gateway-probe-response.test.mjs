import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { test } from "node:test";
import { readProbeResponse } from "./gateway-probe-response.mjs";

function fixture() {
	const stream = new EventEmitter();
	stream.setEncoding = () => {};
	return { stream, result: readProbeResponse(stream) };
}

test("accepts headers, body and close in the same turn", async () => {
	const { stream, result } = fixture();
	stream.emit("response", { ":status": 200 });
	stream.emit("data", '{"simulated":true}');
	stream.emit("end");
	stream.emit("close");
	assert.deepEqual(await result, { status: 200, data: { simulated: true } });
});

test("reports a timeout before headers and handles cleanup errors", async () => {
	const { stream, result } = fixture();
	stream.emit("error", new Error("timeout"));
	await assert.rejects(result, /timeout/);
	stream.emit("error", new Error("late abort"));
});

test("returns failures without waiting for the body", async () => {
	const { stream, result } = fixture();
	stream.emit("response", { ":status": 429 });
	assert.deepEqual(await result, { status: 429 });
});

test("rejects truncated and oversized responses", async () => {
	for (const oversized of [false, true]) {
		const { stream, result } = fixture();
		stream.emit("response", { ":status": 200 });
		stream.emit("data", oversized ? "x".repeat(8193) : "{}");
		stream.emit("close");
		await assert.rejects(result, oversized ? /oversized/ : /premature/);
	}
});
