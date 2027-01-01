import { connect, sensitiveHeaders } from "node:http2";
import { readProbeResponse } from "./gateway-probe-response.mjs";
import { once } from "node:events";
import { rotateBeforeStage } from "./gateway-probe-response.mjs";
import { setTimeout as sleep } from "node:timers/promises";

const key = process.env.GATEWAY_PROBE_KEY?.trim();
const model = process.env.GATEWAY_PROBE_MODEL?.trim();
const target = Number(process.env.GATEWAY_PROBE_RPS ?? 1);
if (!key || !model || !Number.isInteger(target) || target < 1 || target > 1000) {
	throw new Error("Set GATEWAY_PROBE_KEY, GATEWAY_PROBE_MODEL and optionally GATEWAY_PROBE_RPS (1-1000)");
}
// Fixed destination, no redirects, no inference payload and no retry.
const url = new URL("https://api.phaseo.app/internal/gateway-probe");
url.searchParams.set("model", model);

// Only rotate between drained stages. Never replay a stream after GOAWAY.
let session;
let sent = 0;
let disconnected;
let connection = 0;
async function prepareSession(count) {
	if (disconnected) throw new Error(disconnected);
	if (session && !rotateBeforeStage(sent, count)) return;
	session?.destroy();
	const start = performance.now();
	const current = connect(url.origin);
	session = current;
	const socket = current.socket;
	const setup = {};
	socket.once("lookup", () => { setup.dns = performance.now() - start; });
	socket.once("connect", () => { setup.tcp = performance.now() - start; });
	socket.once("secureConnect", () => { setup.tls = performance.now() - start; });
	sent = 0;
	connection++;
	current.on("error", err => {
		if (session === current) disconnected ??= err.code ?? "session error";
	});
	current.on("goaway", (code, lastStream) => {
		if (session === current) disconnected ??= "GOAWAY " + code + " last stream " + lastStream;
	});
	await once(current, "remoteSettings", { signal: AbortSignal.timeout(2000) });
	console.log({ connection, connectionMs: performance.now() - start, setupElapsedMs: setup });
}

async function request() {
	if (disconnected || session.closed || session.destroyed) throw new Error("session closed");
	sent++;
	const signal = AbortSignal.timeout(2000);
	const stream = session.request({
		":method": "POST", ":path": url.pathname + url.search,
		authorization: "Bearer " + key, [sensitiveHeaders]: ["authorization"],
	}, { endStream: true, signal });
	try {
		return await readProbeResponse(stream);
	} finally {
		// A completed stream closes naturally. Explicit close can send RST_STREAM.
		if (!stream.readableEnded && !stream.destroyed) stream.close();
	}
}

async function stage(rate) {
	const count = rate === 1 ? 1 : rate * 5;
	await prepareSession(count);
	const times = [];
	const handler = [];
	const outsideHandler = [];
	const cache = new Map();
	const active = new Set();
	let failure;
	let slowest;
	const started = performance.now();
	async function probe() {
		const start = performance.now();
		try {
			const { status, data } = await request();
			if (status !== 200) {
				failure ??= "HTTP " + status;
				return;
			}
			if (data.simulated !== true || typeof data.cache !== "string") {
				failure ??= "unexpected response";
				return;
			}
			cache.set(data.cache, (cache.get(data.cache) ?? 0) + 1);
			const elapsed = performance.now() - start;
			times.push(elapsed);
			if (Number.isFinite(data.timings_ms?.total)) {
				handler.push(data.timings_ms.total);
				outsideHandler.push(elapsed - data.timings_ms.total);
			}
			if (!slowest || elapsed > slowest.elapsedMs) {
				const phases = Object.entries(data.timings_ms ?? {}).filter(([, value]) => Number.isFinite(value));
				slowest = { elapsedMs: elapsed, cache: data.cache, contextMs: data.context_ms,
					timingsMs: Object.fromEntries(phases) };
			}
			if (elapsed > 1000) failure ??= "latency exceeded 1s";
		} catch (error) {
			failure ??= disconnected ?? error.code ?? error.name ?? "transport or decoding error";
		}
	}
	for (let i = 0; i < count && !failure; i++) {
		const due = started + i * 1000 / rate;
		while (!failure && performance.now() < due) await sleep(Math.max(1, due - performance.now()));
		if (failure) break;
		if (active.size >= 128 || performance.now() - due > 100) {
			failure = active.size >= 128 ? "128 in flight" : "scheduler lag over 100ms";
			break;
		}
		const task = probe().finally(() => active.delete(task));
		active.add(task);
	}
	await Promise.all(active);
	const seconds = (performance.now() - started) / 1000;
	times.sort((a, b) => a - b);
	const p95Of = samples => samples.sort((a, b) => a - b)[Math.ceil(samples.length * 0.95) - 1];
	const p95 = times[Math.ceil(times.length * 0.95) - 1];
	if (p95 > 500) failure ??= "p95 exceeded 500ms";
	console.log({ rate, connection, sent, disconnected, handlerP95Ms: p95Of(handler), outsideHandlerP95Ms: p95Of(outsideHandler), p50Ms: times[Math.ceil(times.length * 0.5) - 1],
		p99Ms: times[Math.ceil(times.length * 0.99) - 1], successes: times.length, completedPerSecond: times.length / seconds,
		p95Ms: p95, slowest, cache: Object.fromEntries(cache), failure });
	if (failure) throw new Error("Probe stopped: " + failure);
}

try {
	for (const rate of [1, 10, 50, 100, 250, 500, 750, 1000]) {
		await stage(Math.min(rate, target));
		if (rate >= target) break;
		await sleep(2000);
	}
} finally {
	session?.destroy();
}
