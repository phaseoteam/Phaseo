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

async function stage(rate) {
	const count = rate === 1 ? 1 : rate * 5;
	const times = [];
	const cache = new Map();
	const active = new Set();
	let failure;
	const started = performance.now();
	async function probe() {
		const start = performance.now();
		try {
			const res = await fetch(url, {
				method: "POST", headers: { authorization: "Bearer " + key },
				redirect: "error", signal: AbortSignal.timeout(2000),
			});
			if (res.status !== 200) {
				failure ??= "HTTP " + res.status;
				await res.body?.cancel();
				return;
			}
			const data = await res.json();
			if (data.simulated !== true || typeof data.cache !== "string") {
				failure ??= "unexpected response";
				return;
			}
			cache.set(data.cache, (cache.get(data.cache) ?? 0) + 1);
			const elapsed = performance.now() - start;
			times.push(elapsed);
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
		p95Ms: p95, cache: Object.fromEntries(cache), failure });
	if (failure) throw new Error("Probe stopped: " + failure);
}

for (const rate of [1, 10, 50, 100, 250, 500, 750, 1000]) {
	await stage(Math.min(rate, target));
	if (rate >= target) break;
	await sleep(2000);
}
