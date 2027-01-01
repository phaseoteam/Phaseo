import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { test } from "node:test";
import { readProbeResponse, rotateBeforeStage } from "./gateway-probe-response.mjs";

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

test("rotates the full probe between stages without replaying any stream", () => {
	const sessions = [6]; // include the optional six-request warmup
	for (const count of [1, 50, 250, 500, 1250, 2500, 3750, 5000]) {
		if (rotateBeforeStage(sessions.at(-1), count)) sessions.push(0);
		sessions[sessions.length - 1] += count;
	}
	assert.deepEqual(sessions, [8307, 5000]);
	assert.equal(rotateBeforeStage(4000, 5000), false);
});
