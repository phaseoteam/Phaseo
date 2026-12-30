import { connect, sensitiveHeaders } from "node:http2";
import { once } from "node:events";
import { setTimeout as sleep } from "node:timers/promises";

const key = process.env.GATEWAY_PROBE_KEY?.trim();
const model = process.env.GATEWAY_PROBE_MODEL?.trim();
const target = Number(process.env.GATEWAY_PROBE_RPS ?? 1);
if (!key || !model || !Number.isInteger(target) || target < 1 || target > 1000) {
	throw new Error("Set GATEWAY_PROBE_KEY, GATEWAY_PROBE_MODEL and optionally GATEWAY_PROBE_RPS (1?1000)");
}
// Fixed destination, no redirects, no inference payload and no retry.
const url = new URL("https://api.phaseo.app/internal/gateway-probe");
url.searchParams.set("model", model);

// Keep one TLS connection across stages. A closed session stops the run.
const session = connect(url.origin);
let disconnected = false;
session.on("error", () => { disconnected = true; });
session.on("goaway", () => { disconnected = true; });

async function request() {
	if (disconnected || session.closed || session.destroyed) throw new Error("session closed");
	const signal = AbortSignal.timeout(2000);
	const stream = session.request({
		":method": "POST", ":path": url.pathname + url.search,
		authorization: "Bearer " + key, [sensitiveHeaders]: ["authorization"],
	}, { endStream: true, signal });
	try {
		const [headers] = await once(stream, "response", { signal });
		const status = headers[":status"];
		if (status !== 200) return { status };
		let body = "";
		stream.setEncoding("utf8");
		for await (const chunk of stream) {
			body += chunk;
			if (body.length > 8192) throw new Error("oversized response");
		}
		return { status, data: JSON.parse(body) };
	} finally {
		stream.close();
	}
}

async function stage(rate) {
	const count = rate === 1 ? 1 : rate * 5;
	const times = [];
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
			if (!slowest || elapsed > slowest.elapsedMs) {
				const phases = Object.entries(data.timings_ms ?? {}).filter(([, value]) => Number.isFinite(value));
				slowest = { elapsedMs: elapsed, cache: data.cache, contextMs: data.context_ms,
					timingsMs: Object.fromEntries(phases) };
			}
			if (elapsed > 1000) failure ??= "latency exceeded 1s";
		} catch {
			failure ??= "transport or decoding error";
		}
	}
	for (let i = 0; i < count && !failure; i++) {
		const due = started + i * 1000 / rate;
		while (!failure && performance.now() < due) await sleep(Math.max(1, due - performance.now()));
		if (failure) break;
		if (active.size >= 128 || performance.now() - due > 100) {
			failure = "concurrency or scheduling limit";
			break;
		}
		const task = probe().finally(() => active.delete(task));
		active.add(task);
	}
	await Promise.all(active);
	const seconds = (performance.now() - started) / 1000;
	times.sort((a, b) => a - b);
	const p95 = times[Math.ceil(times.length * 0.95) - 1];
	if (p95 > 500) failure ??= "p95 exceeded 500ms";
	console.log({ rate, successes: times.length, completedPerSecond: times.length / seconds,
		p95Ms: p95, slowest, cache: Object.fromEntries(cache), failure });
	if (failure) throw new Error("Probe stopped: " + failure);
}

try {
	const start = performance.now();
	await once(session, "remoteSettings", { signal: AbortSignal.timeout(2000) });
	console.log({ connectionMs: performance.now() - start });
	for (const rate of [1, 10, 50, 100, 250, 500, 750, 1000]) {
		await stage(Math.min(rate, target));
		if (rate >= target) break;
		await sleep(2000);
	}
} finally {
	session.destroy();
}
