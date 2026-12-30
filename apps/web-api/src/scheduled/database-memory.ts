import { emitLogs, telemetryConfig, telemetryEndpoint } from "../../../../packages/shared/observability/index.mjs";
import type { Env } from "@/env";

const fields = new Map([
	["node_memory_MemAvailable_bytes", "ram_available_bytes"],
	["node_memory_MemTotal_bytes", "ram_total_bytes"],
	["node_memory_Committed_AS_bytes", "committed_bytes"],
	["node_memory_SwapFree_bytes", "swap_free_bytes"],
	["node_memory_SwapTotal_bytes", "swap_total_bytes"],
	["node_vmstat_pswpin", "swap_in_pages"],
	["node_vmstat_pswpout", "swap_out_pages"],
	["node_vmstat_oom_kill", "oom_kills"],
	["node_boot_time_seconds", "boot_seconds"],
]);

export function memorySample(body: string) {
	const sample: Record<string, number> = {};
	for (const line of body.split("\n")) {
		const match = /^(node_\w+)(?:\{.*\})?\s+(\S+)/.exec(line);
		if (!match) continue;
		const field = fields.get(match[1]);
		const value = Number(match[2]);
		if (field && Number.isFinite(value) && value >= 0) sample[field] = value;
	}
	return sample;
}

/** Independent of Postgres so the time series survives a database restart. */
export async function sampleDatabaseMemory(env: Env) {
	const config = telemetryConfig(env, "phaseo-web-api");
	if (!telemetryEndpoint(config, "logs") || !env.SUPABASE_SERVICE_ROLE_KEY) return;
	const origin = env.SUPABASE_URL?.trim();
	if (!origin || !/^https:\/\/[a-z]{20}\.supabase\.co\/?$/.test(origin)) return;
	const event_name = "database.memory";
	try {
		const response = await fetch(new URL("/customer/v1/privileged/metrics", origin), {
			headers: { Authorization: "Basic " + btoa("service_role:" + env.SUPABASE_SERVICE_ROLE_KEY) },
			redirect: "error", signal: AbortSignal.timeout(5000),
		});
		if (!response.ok) {
			await response.body?.cancel();
			throw new Error("metrics unavailable");
		}
		const sample = memorySample(await response.text());
		if (sample.ram_available_bytes == null) throw new Error("missing memory sample");
		await emitLogs(config, [{ event_name, outcome: "success", ...sample }]);
	} catch {
		await emitLogs(config, [{ event_name, outcome: "error" }]);
	}
}
